import Testing
@testable import GolemKit

@Test(arguments: [GolemArt.Mood.awake, .sleeping, .happy, .looking])
func everyMoodDrawsThirtyThreeBlocksAndTwoEyes(mood: GolemArt.Mood) {
    let layout = GolemArt.layout(for: mood)
    #expect(layout.blocks.count == 33)
    #expect(layout.eyes.count == 2)
    #expect(layout.flatSockets.count == ((mood == .sleeping || mood == .happy) ? 2 : 0))
}
