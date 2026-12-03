import Foundation

/// How the stone golem is made: a 9x6 grid of blocks, as in app icon D. Pure data, so the drawing can be tested.
public enum GolemArt {
    public enum Mood: Sendable, Equatable {
        case awake, sleeping, happy, looking
    }

    public struct Cell: Sendable, Equatable {
        public let x: Int
        public let y: Int
    }

    public struct Layout: Sendable, Equatable {
        /// Bevelled stone blocks.
        public let blocks: [Cell]
        /// Where the eyes are drawn: squares, lines or carets, by mood.
        public let eyes: [Cell]
        /// Eye sockets that get a flat stone fill, because the eye is a thin line or a caret.
        public let flatSockets: [Cell]
    }

    /// `b` is stone, `d` is a dark eye cell, `.` is empty.
    static let art = ["...bbb...", "..bdbdb..", "bbbbbbbbb", "b.bbbbb.b", "b.bbbbb.b", "..bb.bb.."]

    public static let columns = 9
    public static let rows = 6

    public static func layout(for mood: Mood) -> Layout {
        var blocks: [Cell] = []
        var eyes: [Cell] = []
        for (y, row) in art.enumerated() {
            for (x, character) in row.enumerated() where character != "." {
                let cell = Cell(x: x, y: y)
                if character == "d" { eyes.append(cell) } else { blocks.append(cell) }
            }
        }
        let flat = (mood == .sleeping || mood == .happy) ? eyes : []
        return Layout(blocks: blocks, eyes: eyes, flatSockets: flat)
    }
}
