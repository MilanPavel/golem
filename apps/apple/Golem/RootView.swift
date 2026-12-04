import SwiftUI

struct RootView: View {
    let model: AppModel
    /// The splash shows once, at launch, when the app starts already paired and begins connecting.
    @State private var showSplash: Bool

    init(model: AppModel) {
        self.model = model
        _showSplash = State(initialValue: Self.opensWithSplash(model))
    }

    private static func opensWithSplash(_ model: AppModel) -> Bool {
        guard case .tabs = model.screen else { return false }
        #if DEBUG
        // The UI tests run without it, so it never covers what they tap. `-uiTestSplash` brings it back.
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-uiTestFakePairing"), !arguments.contains("-uiTestSplash") { return false }
        #endif
        return true
    }

    var body: some View {
        screens
            .overlay {
                if showSplash {
                    SplashView(connected: model.connection == .connected) {
                        withAnimation(.easeOut(duration: 0.25)) { showSplash = false }
                    }
                    .transition(.opacity)
                }
            }
    }

    @ViewBuilder private var screens: some View {
        switch model.screen {
        case .scan(let message):
            PairingView(model: model, message: message)
        case .connecting:
            WaitingView(title: "Reaching your Mac", detail: "Through the relay. This takes a moment.", model: model)
        case .confirm(let words):
            ConfirmView(words: words, model: model)
        case .paired(let name):
            PairedView(macName: name, model: model)
        case .tabs:
            MainTabs(model: model)
        }
    }
}

/// Home, Chats, Automations and Mac. Home is first.
struct MainTabs: View {
    let model: AppModel
    @State private var tab = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// One crafted icon set: an outline when idle, filled when selected. The tint (clay) colors the selected tab.
    private func tabLabel(_ title: String, icon: String, tag: Int) -> some View {
        let name = tab == tag ? icon + "Filled" : icon
        return Label(title, image: name)
            .symbolEffect(.bounce, options: .nonRepeating, isActive: !reduceMotion && tab == tag)
    }

    var body: some View {
        // A lost link never moves the layout: the sublines, the capsule and the Mac tab's dot say it in place.
        TabView(selection: $tab) {
            InboxView(model: model, openChats: { tab = 1 })
                .tabItem { tabLabel("Home", icon: "TabHome", tag: 0) }
                .tag(0)
            SessionListView(model: model)
                .tabItem { tabLabel("Chats", icon: "TabChats", tag: 1) }
                .tag(1)
            AutomationsView(model: model)
                .tabItem { tabLabel("Automations", icon: "TabAutomations", tag: 2) }
                .tag(2)
            MacView(model: model)
                .tabItem { tabLabel("Mac", icon: "TabMac", tag: 3) }
                .tag(3)
        }
        .overlay { LinkCapsule(status: model.linkStatus) }
        .overlay { LinkTabDot(status: model.linkStatus) }
        .onChange(of: model.linkStatus.announcement) { _, line in
            if let line { AccessibilityNotification.Announcement(line.text).post() }
        }
        .tint(Theme.clay)
        // The running task is followed from here, so the bar stays while the tabs change.
        .task(id: model.barSessionID) { await model.runBar.follow(model.barSessionID) }
        .onChange(of: model.openChatRequest) { _, request in if request != nil { tab = 1 } }
        // One sheet for every tab, so an approval opens from the Inbox and from Chats alike.
        .approvalSheet(model)
        .reviewSheet(model)
    }
}
