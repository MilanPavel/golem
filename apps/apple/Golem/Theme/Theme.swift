import SwiftUI
import UIKit

/// golem's colors: clay, warm paper and ink, from the iPhone mock. Each has a dark-mode value.
enum Theme {
    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
                blue: CGFloat(value & 0xff) / 255, alpha: 1)
        })
    }

    static let clay = dynamic(light: 0xc2652a, dark: 0xe08a4f)
    static let claySoft = dynamic(light: 0xf6e6da, dark: 0x3a2a1f)
    static let paper = dynamic(light: 0xf5f2ed, dark: 0x14110f)
    static let card = dynamic(light: 0xffffff, dark: 0x1f1b18)
    static let ink = dynamic(light: 0x1d1b18, dark: 0xf3ede4)
    static let muted = dynamic(light: 0x8a847b, dark: 0x9a9086)
    static let line = dynamic(light: 0xe7e1d8, dark: 0x2e2924)
    static let ok = dynamic(light: 0x2f8f57, dark: 0x5cc383)
    static let bad = dynamic(light: 0xc2412d, dark: 0xe5705c)
    static let warn = dynamic(light: 0xb7791f, dark: 0xd9a441)
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(
            .sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255,
            blue: Double(hex & 0xff) / 255, opacity: opacity)
    }
}
