import SwiftUI

@main
struct ClaudeTerminalApp: App {
    @StateObject private var connectionManager = ConnectionManager()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(connectionManager)
                .preferredColorScheme(.dark)
        }
    }
}

// MARK: - Root Navigation

struct RootView: View {
    @EnvironmentObject var connectionManager: ConnectionManager

    var body: some View {
        Group {
            if connectionManager.isConnected {
                TerminalScreen()
            } else {
                ConnectScreen()
            }
        }
        .animation(.easeInOut(duration: 0.3), value: connectionManager.isConnected)
    }
}
