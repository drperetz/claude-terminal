import SwiftUI
import UIKit

/// Claude Code's exact terminal color palette, extracted from the source.
/// These are the semantic colors used in Claude Code's dark theme.
enum ClaudeTheme {
    // Core identity
    static let claude         = color(215, 119, 87)   // Terracotta/coral — Claude's signature
    static let claudeShimmer  = color(235, 159, 127)

    // UI chrome
    static let background     = Color.black
    static let text           = Color.white
    static let subtle         = color(80, 80, 80)
    static let inactive       = color(153, 153, 153)
    static let promptBorder   = color(136, 136, 136)
    static let bashBorder     = color(253, 93, 177)    // Hot pink
    static let selection      = color(38, 58, 94)

    // Semantic
    static let permission     = color(177, 185, 249)   // Periwinkle
    static let error          = color(255, 107, 128)
    static let success        = color(78, 186, 101)
    static let warning        = color(255, 193, 7)
    static let suggestion     = color(177, 185, 249)

    // Modes
    static let planMode       = color(72, 150, 140)    // Teal
    static let fastMode       = color(255, 120, 20)    // Orange

    // Diff
    static let diffAdded      = color(34, 92, 43)
    static let diffRemoved    = color(122, 41, 54)
    static let diffAddedWord  = color(56, 166, 96)
    static let diffRemovedWord = color(179, 89, 107)

    // Message backgrounds
    static let userMessageBg  = color(55, 55, 55)
    static let bashMessageBg  = color(65, 60, 65)
    static let memoryBg       = color(55, 65, 70)

    // Terminal ANSI color palette (xterm-256color compatible)
    // These map to the 16 standard ANSI colors as Claude Code expects them
    static let ansiColors: [UIColor] = [
        // Normal (0-7)
        UIColor(red: 0.00, green: 0.00, blue: 0.00, alpha: 1), // 0: Black
        UIColor(red: 0.80, green: 0.15, blue: 0.15, alpha: 1), // 1: Red
        UIColor(red: 0.22, green: 0.65, blue: 0.29, alpha: 1), // 2: Green
        UIColor(red: 0.79, green: 0.54, blue: 0.02, alpha: 1), // 3: Yellow
        UIColor(red: 0.42, green: 0.61, blue: 0.80, alpha: 1), // 4: Blue
        UIColor(red: 0.69, green: 0.47, blue: 0.97, alpha: 1), // 5: Magenta
        UIColor(red: 0.03, green: 0.57, blue: 0.70, alpha: 1), // 6: Cyan
        UIColor(red: 0.85, green: 0.85, blue: 0.85, alpha: 1), // 7: White
        // Bright (8-15)
        UIColor(red: 0.50, green: 0.50, blue: 0.50, alpha: 1), // 8: Bright Black
        UIColor(red: 1.00, green: 0.42, blue: 0.50, alpha: 1), // 9: Bright Red
        UIColor(red: 0.31, green: 0.73, blue: 0.38, alpha: 1), // 10: Bright Green
        UIColor(red: 1.00, green: 0.76, blue: 0.03, alpha: 1), // 11: Bright Yellow
        UIColor(red: 0.53, green: 0.71, blue: 0.89, alpha: 1), // 12: Bright Blue
        UIColor(red: 0.82, green: 0.57, blue: 1.00, alpha: 1), // 13: Bright Magenta
        UIColor(red: 0.13, green: 0.67, blue: 0.80, alpha: 1), // 14: Bright Cyan
        UIColor(red: 1.00, green: 1.00, blue: 1.00, alpha: 1), // 15: Bright White
    ]

    // Helper
    private static func color(_ r: Int, _ g: Int, _ b: Int) -> Color {
        Color(red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255)
    }

    static func uiColor(_ r: Int, _ g: Int, _ b: Int) -> UIColor {
        UIColor(red: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: 1)
    }
}
