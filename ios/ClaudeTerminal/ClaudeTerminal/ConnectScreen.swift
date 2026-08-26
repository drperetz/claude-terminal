import SwiftUI
import AVFoundation

// MARK: - Connect Screen

struct ConnectScreen: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var showScanner = false
    @State private var showManualConnect = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            VStack(spacing: 0) {
                Spacer()

                // Logo
                VStack(spacing: 16) {
                    // Claude's avatar — terminal style
                    Text("╭─────────────────╮")
                        .foregroundColor(ClaudeTheme.claude)
                    Text("│  Claude Terminal │")
                        .foregroundColor(ClaudeTheme.claude)
                    Text("╰─────────────────╯")
                        .foregroundColor(ClaudeTheme.claude)
                }
                .font(.system(size: 18, weight: .bold, design: .monospaced))
                .padding(.bottom, 8)

                Text("Mirror your PC's Claude Code session")
                    .font(.system(size: 14, design: .monospaced))
                    .foregroundColor(ClaudeTheme.inactive)

                Spacer()

                // Main action
                VStack(spacing: 16) {
                    Button(action: { showScanner = true }) {
                        HStack(spacing: 12) {
                            Image(systemName: "qrcode.viewfinder")
                                .font(.system(size: 22))
                            Text("Scan QR to Connect")
                                .font(.system(size: 17, weight: .semibold))
                        }
                        .foregroundColor(.black)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(
                            RoundedRectangle(cornerRadius: 12)
                                .fill(ClaudeTheme.claude)
                        )
                    }

                    Button(action: { showManualConnect = true }) {
                        Text("Connect manually")
                            .font(.system(size: 15, weight: .medium, design: .monospaced))
                            .foregroundColor(ClaudeTheme.inactive)
                    }
                }
                .padding(.horizontal, 32)

                // Saved connections
                if !connectionManager.savedConnections.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Recent")
                            .font(.system(size: 12, weight: .medium, design: .monospaced))
                            .foregroundColor(ClaudeTheme.subtle)
                            .padding(.horizontal, 4)

                        ForEach(connectionManager.savedConnections) { conn in
                            SavedConnectionRow(connection: conn) {
                                connectionManager.connect(
                                    host: conn.host,
                                    port: conn.port,
                                    token: conn.token,
                                    useTLS: conn.useTLS,
                                    fingerprint: conn.certFingerprint ?? ""
                                )
                            } onDelete: {
                                connectionManager.deleteConnection(conn)
                            }
                        }
                    }
                    .padding(.horizontal, 32)
                    .padding(.top, 32)
                }

                Spacer()

                // Instructions
                VStack(spacing: 6) {
                    Text("On your PC, run:")
                        .foregroundColor(ClaudeTheme.subtle)
                    // Must match how the relay actually starts. There is no
                    // published npm package; the relay is built from the repo.
                    Text("start-relay.bat")
                        .foregroundColor(ClaudeTheme.permission)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                        .background(
                            RoundedRectangle(cornerRadius: 8)
                                .fill(Color(white: 0.08))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 8)
                                        .stroke(ClaudeTheme.subtle.opacity(0.3), lineWidth: 1)
                                )
                        )
                }
                .font(.system(size: 13, design: .monospaced))
                .padding(.bottom, 40)
            }
        }
        .sheet(isPresented: $showScanner) {
            QRScannerView { code in
                showScanner = false
                connectionManager.connectFromQR(code)
            }
        }
        .sheet(isPresented: $showManualConnect) {
            ManualConnectView()
                .environmentObject(connectionManager)
        }
        .overlay {
            // Connection status overlay
            if connectionManager.isConnecting {
                ConnectingOverlay()
            }
        }
        .alert("Connection Error",
               isPresented: .constant(connectionManager.connectionError != nil)) {
            Button("OK") { connectionManager.connectionError = nil }
        } message: {
            Text(connectionManager.connectionError ?? "")
        }
    }
}

// MARK: - Saved Connection Row

struct SavedConnectionRow: View {
    let connection: SavedConnection
    let onTap: () -> Void
    let onDelete: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack {
                Image(systemName: "desktopcomputer")
                    .foregroundColor(ClaudeTheme.claude)
                    .font(.system(size: 14))

                VStack(alignment: .leading, spacing: 2) {
                    Text(connection.name)
                        .font(.system(size: 14, weight: .medium, design: .monospaced))
                        .foregroundColor(.white)
                    Text("\(connection.host):\(connection.port)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundColor(ClaudeTheme.subtle)
                }

                Spacer()

                Text(connection.lastConnected, style: .relative)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundColor(ClaudeTheme.subtle)

                Image(systemName: "chevron.right")
                    .foregroundColor(ClaudeTheme.subtle)
                    .font(.system(size: 12))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(
                RoundedRectangle(cornerRadius: 10)
                    .fill(Color(white: 0.08))
            )
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive, action: onDelete) {
                Label("Delete", systemImage: "trash")
            }
        }
    }
}

// MARK: - Connecting Overlay

struct ConnectingOverlay: View {
    @State private var dots = ""

    var body: some View {
        ZStack {
            Color.black.opacity(0.8)

            VStack(spacing: 16) {
                ProgressView()
                    .progressViewStyle(CircularProgressViewStyle(tint: ClaudeTheme.claude))
                    .scaleEffect(1.5)

                Text("Connecting\(dots)")
                    .font(.system(size: 16, weight: .medium, design: .monospaced))
                    .foregroundColor(ClaudeTheme.claude)
            }
        }
        .ignoresSafeArea()
        .onAppear {
            Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { timer in
                dots = dots.count >= 3 ? "" : dots + "."
            }
        }
    }
}

// MARK: - Manual Connect

struct ManualConnectView: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @Environment(\.dismiss) var dismiss

    @State private var host = ""
    @State private var port = "7681"
    @State private var token = ""
    @State private var useTLS = false
    @State private var fingerprint = ""

    var body: some View {
        NavigationView {
            Form {
                Section("Server") {
                    TextField("IP Address", text: $host)
                        .font(.system(.body, design: .monospaced))
                        .keyboardType(.decimalPad)
                        .autocorrectionDisabled()

                    TextField("Port", text: $port)
                        .font(.system(.body, design: .monospaced))
                        .keyboardType(.numberPad)
                }

                Section("Authentication") {
                    TextField("Pairing Token", text: $token)
                        .font(.system(.body, design: .monospaced))
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                }

                Section {
                    Toggle("Use TLS", isOn: $useTLS)
                }

                if useTLS {
                    Section("Certificate Fingerprint") {
                        TextField("sha256 hex", text: $fingerprint)
                            .font(.system(.caption, design: .monospaced))
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                        Text("The relay prints this on startup. It pins the "
                             + "self-signed certificate, so a TLS connection "
                             + "cannot be intercepted.")
                            .font(.caption2)
                            .foregroundColor(ClaudeTheme.subtle)
                    }
                }

                Section {
                    Button("Connect") {
                        let portNum = Int(port) ?? 7681
                        connectionManager.connect(
                            host: host,
                            port: portNum,
                            token: token,
                            useTLS: useTLS,
                            fingerprint: fingerprint.trimmingCharacters(
                                in: .whitespacesAndNewlines)
                        )
                        dismiss()
                    }
                    .disabled(host.isEmpty || token.isEmpty
                              || (useTLS && fingerprint.isEmpty))
                }
            }
            .navigationTitle("Manual Connect")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}

// MARK: - QR Scanner

struct QRScannerView: UIViewControllerRepresentable {
    let onScan: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let vc = QRScannerViewController()
        vc.onScan = onScan
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {}
}

class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onScan: ((String) -> Void)?
    private var captureSession: AVCaptureSession?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let session = AVCaptureSession()
        captureSession = session

        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device) else {
            showError("Camera not available")
            return
        }

        if session.canAddInput(input) {
            session.addInput(input)
        }

        let output = AVCaptureMetadataOutput()
        if session.canAddOutput(output) {
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]
        }

        let previewLayer = AVCaptureVideoPreviewLayer(session: session)
        previewLayer.frame = view.bounds
        previewLayer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(previewLayer)

        // Scan frame overlay
        let overlayView = UIView(frame: CGRect(x: 0, y: 0, width: 250, height: 250))
        overlayView.center = view.center
        overlayView.layer.borderColor = UIColor(ClaudeTheme.claude).cgColor
        overlayView.layer.borderWidth = 3
        overlayView.layer.cornerRadius = 12
        view.addSubview(overlayView)

        // Instructions label
        let label = UILabel()
        label.text = "Scan the QR code from your PC terminal"
        label.textColor = .white
        label.font = .systemFont(ofSize: 15, weight: .medium)
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.topAnchor.constraint(equalTo: overlayView.bottomAnchor, constant: 32),
            label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 32),
            label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -32),
        ])

        // Close button
        let closeButton = UIButton(type: .close)
        closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(closeButton)
        NSLayoutConstraint.activate([
            closeButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            closeButton.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
        ])

        DispatchQueue.global(qos: .background).async {
            session.startRunning()
        }
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput,
                        didOutput metadataObjects: [AVMetadataObject],
                        from connection: AVCaptureConnection) {
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let value = object.stringValue,
              value.starts(with: "claudeterminal://") else { return }

        // Haptic
        UIImpactFeedbackGenerator(style: .heavy).impactOccurred()

        captureSession?.stopRunning()
        dismiss(animated: true) {
            self.onScan?(value)
        }
    }

    private func showError(_ message: String) {
        let label = UILabel()
        label.text = message
        label.textColor = .white
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
    }
}
