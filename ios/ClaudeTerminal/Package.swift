// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ClaudeTerminal",
    platforms: [
        .iOS(.v17)
    ],
    dependencies: [
        .package(url: "https://github.com/migueldeicaza/SwiftTerm.git", from: "1.2.0"),
    ],
    targets: [
        .executableTarget(
            name: "ClaudeTerminal",
            dependencies: ["SwiftTerm"],
            path: "ClaudeTerminal"
        ),
    ]
)
