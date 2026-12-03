import GolemKit

/// The recognizer a screen uses: the real one, or in a debug build with `-uiTestSpeech "<words>"` one that
/// hears those words.
enum SpeechSource {
    static func make() -> any SpeechRecognizing {
        #if DEBUG
        if let fake = FakeSpeech.fromLaunchArguments() { return fake }
        #endif
        return LiveSpeech()
    }
}
