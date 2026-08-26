import SwiftUI
import SwiftTerm
import UIKit

// MARK: - Terminal Screen (Main View)

struct TerminalScreen: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    @State private var showDisconnectAlert = false
    @State private var keyboardVisible = false
    // Shared reference so status bar can dismiss keyboard on the actual TerminalView
    @State private var terminalViewController = TerminalHostController()

    var body: some View {
        VStack(spacing: 0) {
            // Status bar
            TerminalStatusBar(
                address: connectionManager.serverAddress,
                keyboardVisible: keyboardVisible,
                onDisconnect: { showDisconnectAlert = true },
                onToggleKeyboard: {
                    if keyboardVisible {
                        terminalViewController.dismissKeyboard()
                    } else {
                        terminalViewController.showKeyboard()
                    }
                }
            )

            // Terminal view — pure UIKit, no SwiftUI re-renders
            TerminalHostView(controller: terminalViewController, connectionManager: connectionManager)
                .ignoresSafeArea(.keyboard)

            // Keyboard toolbar
            if keyboardVisible {
                KeyboardToolbar(onDismiss: {
                    terminalViewController.dismissKeyboard()
                })
                .environmentObject(connectionManager)
            }
        }
        .background(SwiftUI.Color.black)
        .alert("Disconnect?", isPresented: $showDisconnectAlert) {
            Button("Disconnect", role: .destructive) {
                connectionManager.disconnect()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The Claude Code session will keep running on your PC.")
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            withAnimation(.easeOut(duration: 0.15)) { keyboardVisible = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            withAnimation(.easeOut(duration: 0.15)) { keyboardVisible = false }
        }
    }
}

// MARK: - UIKit Terminal Host (flicker-free)

/// UIKit controller that owns the TerminalView directly — never re-created by SwiftUI
class TerminalHostController: ObservableObject {
    var terminalView: TerminalView?

    func dismissKeyboard() {
        terminalView?.resignFirstResponder()
    }

    func showKeyboard() {
        terminalView?.becomeFirstResponder()
    }
}

/// Wraps TerminalHostController in a UIViewRepresentable that only creates once
struct TerminalHostView: UIViewRepresentable {
    let controller: TerminalHostController
    let connectionManager: ConnectionManager

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.backgroundColor = .black

        let terminal = TerminalView(frame: .zero)
        terminal.translatesAutoresizingMaskIntoConstraints = false

        // Appearance
        terminal.nativeBackgroundColor = .black
        terminal.nativeForegroundColor = .white
        let fontSize: CGFloat = UIDevice.current.userInterfaceIdiom == .pad ? 14 : 12
        terminal.font = UIFont.monospacedSystemFont(ofSize: fontSize, weight: .regular)

        // ANSI color palette
        let palette: [SwiftTerm.Color] = ClaudeTheme.ansiColors.map { uiColor in
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            uiColor.getRed(&r, green: &g, blue: &b, alpha: &a)
            return SwiftTerm.Color(red: UInt16(r * 65535), green: UInt16(g * 65535), blue: UInt16(b * 65535))
        }
        terminal.installColors(palette)

        // Cursor
        terminal.cursorStyleChanged(source: terminal.getTerminal(), newStyle: .blinkBlock)

        // Performance: async drawing
        terminal.layer.drawsAsynchronously = true

        // Add to container with autolayout
        container.addSubview(terminal)
        NSLayoutConstraint.activate([
            terminal.topAnchor.constraint(equalTo: container.topAnchor),
            terminal.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            terminal.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            terminal.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        ])

        // Store reference for keyboard control
        controller.terminalView = terminal

        // Set up coordinator
        let coordinator = context.coordinator
        coordinator.terminal = terminal
        coordinator.connectionManager = connectionManager
        coordinator.setupCallbacks()
        terminal.terminalDelegate = coordinator

        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        // Intentionally empty — all updates go through coordinator, not SwiftUI
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    class Coordinator: NSObject, TerminalViewDelegate {
        var terminal: TerminalView?
        var connectionManager: ConnectionManager?

        func setupCallbacks() {
            guard let connectionManager = connectionManager else { return }

            connectionManager.onOutput = { [weak self] data in
                guard let terminal = self?.terminal else { return }
                terminal.feed(byteArray: ArraySlice([UInt8](data)))
            }

            connectionManager.onExit = { [weak self] code in
                guard let terminal = self?.terminal else { return }
                let msg = "\r\n\u{001B}[33m[Session ended with code \(code)]\u{001B}[0m\r\n"
                terminal.feed(text: msg)
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.sendCurrentSize()
            }
        }

        private func sendCurrentSize() {
            guard let terminal = terminal else { return }
            connectionManager?.sendResize(cols: terminal.getTerminal().cols, rows: terminal.getTerminal().rows)
        }

        // MARK: - TerminalViewDelegate

        func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
            connectionManager?.sendResize(cols: newCols, rows: newRows)
        }

        func setTerminalTitle(source: TerminalView, title: String) {}

        func send(source: TerminalView, data: ArraySlice<UInt8>) {
            if let str = String(bytes: Array(data), encoding: .utf8) {
                connectionManager?.sendInput(str)
            }
        }

        func scrolled(source: TerminalView, position: Double) {}
        func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
        func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
            if let url = URL(string: link) {
                UIApplication.shared.open(url)
            }
        }
        func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
        func clipboardCopy(source: TerminalView, content: Data) {
            if let str = String(data: content, encoding: .utf8) {
                UIPasteboard.general.string = str
            }
        }
    }
}

// MARK: - Status Bar

struct TerminalStatusBar: View {
    let address: String
    let keyboardVisible: Bool
    let onDisconnect: () -> Void
    let onToggleKeyboard: () -> Void

    var body: some View {
        HStack {
            Circle()
                .fill(SwiftUI.Color.green)
                .frame(width: 8, height: 8)

            Text(address)
                .font(.system(size: 13, weight: .medium, design: .monospaced))
                .foregroundColor(ClaudeTheme.inactive)

            Spacer()

            Text("Claude Code")
                .font(.system(size: 13, weight: .semibold, design: .monospaced))
                .foregroundColor(ClaudeTheme.claude)

            Spacer()

            Button(action: onToggleKeyboard) {
                Image(systemName: keyboardVisible ? "keyboard.chevron.compact.down" : "keyboard")
                    .foregroundColor(ClaudeTheme.subtle)
                    .font(.system(size: 16))
            }
            .padding(.trailing, 8)

            Button(action: onDisconnect) {
                Image(systemName: "xmark.circle.fill")
                    .foregroundColor(ClaudeTheme.subtle)
                    .font(.system(size: 18))
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(SwiftUI.Color(white: 0.08))
    }
}

// MARK: - Keyboard Toolbar

struct KeyboardToolbar: View {
    @EnvironmentObject var connectionManager: ConnectionManager
    let onDismiss: () -> Void

    private let buttons: [(label: String, input: String, color: SwiftUI.Color)] = [
        ("Tab", "\t", .gray),
        ("Esc", "\u{1B}", .gray),
        ("Ctrl+C", "\u{03}", ClaudeTheme.error),
        ("\u{2191}", "\u{1B}[A", .gray),
        ("\u{2193}", "\u{1B}[B", .gray),
        ("y", "y", ClaudeTheme.success),
        ("n", "n", ClaudeTheme.error),
        ("\u{23CE}", "\r", ClaudeTheme.claude),
    ]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(buttons, id: \.label) { button in
                    ToolbarButton(label: button.label, color: button.color) {
                        connectionManager.sendInput(button.input)
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                }

                Divider().frame(height: 24).background(ClaudeTheme.subtle)

                ToolbarButton(label: "Paste", color: .gray) {
                    if let text = UIPasteboard.general.string {
                        connectionManager.sendInput(text)
                    }
                }

                ToolbarButton(label: "\u{2B07} Hide", color: ClaudeTheme.subtle) {
                    onDismiss()
                }
            }
            .padding(.horizontal, 12)
        }
        .frame(height: 48)
        .background(SwiftUI.Color(white: 0.1))
    }
}

struct ToolbarButton: View {
    let label: String
    let color: SwiftUI.Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.system(size: 13, weight: .semibold, design: .monospaced))
                .foregroundColor(color)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 6)
                        .fill(SwiftUI.Color(white: 0.18))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(color.opacity(0.3), lineWidth: 1)
                )
        }
    }
}
