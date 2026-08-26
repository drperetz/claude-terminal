import Foundation
import Combine
import CryptoKit

/// Manages WebSocket connection to the relay server on Windows PC.
/// Handles pairing, reconnection, and message routing.
class ConnectionManager: ObservableObject {

    // MARK: - Published State

    @Published var isConnected = false
    @Published var isConnecting = false
    @Published var connectionError: String?
    @Published var serverAddress: String = ""
    @Published var savedConnections: [SavedConnection] = []

    // MARK: - Callbacks

    /// Called when terminal output arrives from the relay
    var onOutput: ((Data) -> Void)?

    /// Called when the PTY process exits
    var onExit: ((Int) -> Void)?

    // MARK: - Private

    private var webSocket: URLSessionWebSocketTask?
    private var session: URLSession?
    private var pairToken: String = ""

    /// SHA-256 of the relay's self-signed certificate, delivered out of band
    /// in the QR code. The delegate refuses any session that does not match.
    /// fileprivate so WebSocketDelegate (same file) can read it.
    fileprivate var pinnedFingerprint: String = ""

    /// The connection currently in use, so a dropped socket reconnects to the
    /// machine it dropped from rather than whichever one happens to be first.
    private var lastConnection: SavedConnection?

    private var reconnectTimer: Timer?
    private var pingTimer: Timer?
    private let defaults = UserDefaults.standard

    // MARK: - Init

    init() {
        loadSavedConnections()
    }

    // MARK: - Connection

    /// Connect using a scanned QR code URL
    /// Format: claudeterminal://192.168.1.x:7681?token=abc123&tls=1
    func connectFromQR(_ urlString: String) {
        guard let url = URL(string: urlString),
              let host = url.host,
              let port = url.port else {
            connectionError = "Invalid QR code"
            return
        }

        let params = URLComponents(string: urlString)?.queryItems
        let token = params?.first(where: { $0.name == "token" })?.value ?? ""
        let useTLS = params?.first(where: { $0.name == "tls" })?.value == "1"
        let fingerprint = params?.first(where: { $0.name == "fp" })?.value ?? ""

        connect(host: host, port: port, token: token, useTLS: useTLS,
                fingerprint: fingerprint)
    }

    /// Connect to a relay server
    func connect(host: String, port: Int, token: String, useTLS: Bool = false,
                 fingerprint: String = "", cols: Int = 120, rows: Int = 30) {
        disconnect()

        // A TLS relay whose QR carried no fingerprint cannot be verified. Older
        // relays predate pinning; refuse rather than fall back to trusting any
        // certificate, which is what this client used to do.
        if useTLS && fingerprint.isEmpty {
            connectionError = "This relay did not supply a certificate fingerprint. "
                + "Update the relay and scan a fresh QR code."
            isConnecting = false
            return
        }

        isConnecting = true
        connectionError = nil
        pairToken = token
        pinnedFingerprint = fingerprint

        let scheme = useTLS ? "wss" : "ws"
        let urlString = "\(scheme)://\(host):\(port)/?token=\(token)&device=iPhone&cols=\(cols)&rows=\(rows)"

        guard let url = URL(string: urlString) else {
            connectionError = "Invalid server address"
            isConnecting = false
            return
        }

        serverAddress = "\(host):\(port)"

        // Configure session (accept self-signed certs for development)
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 10

        print("[ClaudeTerminal] Connecting to: \(urlString)")

        let delegate = WebSocketDelegate(manager: self)
        session = URLSession(configuration: config, delegate: delegate, delegateQueue: .main)
        webSocket = session?.webSocketTask(with: url)
        webSocket?.resume()

        // Mark connected once the WebSocket opens
        // URLSessionWebSocketTask calls resume() and starts immediately;
        // we detect connection via first successful receive or send
        print("[ClaudeTerminal] WebSocket task resumed, waiting for messages...")

        // Start receiving messages
        receiveMessage()

        // Start ping timer
        pingTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            self?.webSocket?.sendPing { error in
                if let error = error {
                    print("Ping failed: \(error)")
                }
            }
        }

        // Save this connection
        saveConnection(host: host, port: port, token: token, useTLS: useTLS,
                       fingerprint: fingerprint)
    }

    /// Disconnect from relay
    func disconnect() {
        pingTimer?.invalidate()
        pingTimer = nil
        reconnectTimer?.invalidate()
        reconnectTimer = nil
        webSocket?.cancel(with: .normalClosure, reason: nil)
        webSocket = nil
        session?.invalidateAndCancel()
        session = nil

        DispatchQueue.main.async {
            self.isConnected = false
            self.isConnecting = false
        }
    }

    // MARK: - Send Messages

    /// Send keystrokes to the terminal
    func sendInput(_ text: String) {
        guard let data = text.data(using: .utf8) else { return }
        let msg: [String: Any] = [
            "type": "input",
            "data": data.base64EncodedString()
        ]
        sendJSON(msg)
    }

    /// Send a terminal resize event
    func sendResize(cols: Int, rows: Int) {
        let msg: [String: Any] = [
            "type": "resize",
            "cols": cols,
            "rows": rows
        ]
        sendJSON(msg)
    }

    // MARK: - Private

    private func sendJSON(_ dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let string = String(data: data, encoding: .utf8) else { return }

        webSocket?.send(.string(string)) { error in
            if let error = error {
                print("Send error: \(error)")
            }
        }
    }

    private func receiveMessage() {
        webSocket?.receive { [weak self] result in
            guard let self = self else { return }

            switch result {
            case .success(let message):
                self.handleMessage(message)
                // Continue receiving
                self.receiveMessage()

            case .failure(let error):
                let nsError = error as NSError
                print("[ClaudeTerminal] Receive error: \(error)")
                print("[ClaudeTerminal] Error domain: \(nsError.domain), code: \(nsError.code)")
                print("[ClaudeTerminal] Error details: \(nsError.userInfo)")
                DispatchQueue.main.async {
                    self.isConnected = false
                    self.isConnecting = false
                    self.connectionError = "Connection failed: \(nsError.localizedDescription)"
                }
                self.scheduleReconnect()
            }
        }
    }

    private func handleMessage(_ message: URLSessionWebSocketTask.Message) {
        switch message {
        case .string(let text):
            guard let data = text.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let type = json["type"] as? String else { return }

            switch type {
            case "output":
                if let b64 = json["data"] as? String,
                   let outputData = Data(base64Encoded: b64) {
                    DispatchQueue.main.async {
                        if !self.isConnected {
                            self.isConnected = true
                            self.isConnecting = false
                        }
                        self.onOutput?(outputData)
                    }
                }

            case "exit":
                let code = json["code"] as? Int ?? -1
                DispatchQueue.main.async {
                    self.onExit?(code)
                }

            case "ping":
                break // keep-alive, ignore

            default:
                break
            }

        case .data:
            break // not used

        @unknown default:
            break
        }
    }

    private func scheduleReconnect() {
        reconnectTimer?.invalidate()
        reconnectTimer = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { [weak self] _ in
            guard let self = self else { return }
            // Reconnect to the connection that dropped. Using
            // savedConnections.first reconnected to the wrong machine as soon
            // as more than one relay had been paired.
            guard let conn = self.lastConnection else { return }
            print("Attempting reconnection to \(conn.host):\(conn.port)...")
            self.connect(host: conn.host, port: conn.port, token: conn.token,
                         useTLS: conn.useTLS, fingerprint: conn.certFingerprint ?? "")
        }
    }

    // MARK: - Saved Connections

    private func loadSavedConnections() {
        if let data = defaults.data(forKey: "savedConnections"),
           let connections = try? JSONDecoder().decode([SavedConnection].self, from: data) {
            savedConnections = connections
        }
    }

    private func saveConnection(host: String, port: Int, token: String, useTLS: Bool,
                                fingerprint: String) {
        let conn = SavedConnection(
            id: UUID(),
            host: host,
            port: port,
            token: token,
            useTLS: useTLS,
            certFingerprint: fingerprint.isEmpty ? nil : fingerprint,
            name: host,
            lastConnected: Date()
        )
        lastConnection = conn

        // Replace existing or add new
        if let idx = savedConnections.firstIndex(where: { $0.host == host && $0.port == port }) {
            savedConnections[idx] = conn
        } else {
            savedConnections.insert(conn, at: 0)
        }

        // Keep max 10
        if savedConnections.count > 10 {
            savedConnections = Array(savedConnections.prefix(10))
        }

        if let data = try? JSONEncoder().encode(savedConnections) {
            defaults.set(data, forKey: "savedConnections")
        }
    }

    func deleteConnection(_ conn: SavedConnection) {
        savedConnections.removeAll { $0.id == conn.id }
        if let data = try? JSONEncoder().encode(savedConnections) {
            defaults.set(data, forKey: "savedConnections")
        }
    }
}

// MARK: - WebSocket Delegate (for self-signed certs)

private class WebSocketDelegate: NSObject, URLSessionDelegate, URLSessionWebSocketDelegate {
    weak var manager: ConnectionManager?

    init(manager: ConnectionManager) {
        self.manager = manager
    }

    /// Validate the relay's self-signed certificate against the fingerprint
    /// that arrived in the QR code.
    ///
    /// This used to call `completionHandler(.useCredential, ...)` for any
    /// server trust, which accepted every certificate and left the connection
    /// open to an active machine-in-the-middle on the same network. Since the
    /// pairing token travels in the connection URL, that also leaked the token.
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }

        let expected = (manager?.pinnedFingerprint ?? "").lowercased()
        guard !expected.isEmpty else {
            print("[ClaudeTerminal] No pinned fingerprint; refusing TLS session")
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }

        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }

        let der = SecCertificateCopyData(leaf) as Data
        let actual = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()

        guard actual == expected else {
            print("[ClaudeTerminal] Certificate pin mismatch")
            DispatchQueue.main.async {
                self.manager?.connectionError =
                    "Server certificate does not match the paired machine. "
                    + "Someone may be intercepting the connection."
            }
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }

        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    // WebSocket opened
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didOpenWithProtocol protocol: String?) {
        print("[ClaudeTerminal] WebSocket OPENED (protocol: \(`protocol` ?? "none"))")
        DispatchQueue.main.async {
            self.manager?.isConnected = true
            self.manager?.isConnecting = false
        }
    }

    // WebSocket closed
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        let reasonStr = reason.flatMap { String(data: $0, encoding: .utf8) } ?? "none"
        print("[ClaudeTerminal] WebSocket CLOSED (code: \(closeCode.rawValue), reason: \(reasonStr))")
        DispatchQueue.main.async {
            self.manager?.isConnected = false
            self.manager?.isConnecting = false
            if closeCode.rawValue == 4001 {
                self.manager?.connectionError = "Invalid pairing token. Re-scan the QR code."
            }
        }
    }

    // Task-level errors
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error = error {
            let nsError = error as NSError
            print("[ClaudeTerminal] Task failed: \(error)")
            print("[ClaudeTerminal] Domain: \(nsError.domain) Code: \(nsError.code)")
            DispatchQueue.main.async {
                self.manager?.isConnected = false
                self.manager?.isConnecting = false
                self.manager?.connectionError = error.localizedDescription
            }
        }
    }
}

// MARK: - Data Model

struct SavedConnection: Identifiable, Codable {
    let id: UUID
    let host: String
    let port: Int
    let token: String
    let useTLS: Bool
    /// SHA-256 of the relay certificate. Optional so connections saved by
    /// builds that predate pinning still decode.
    var certFingerprint: String?
    var name: String
    var lastConnected: Date
}
