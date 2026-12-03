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

    var body: some View {
        // The banner shows on every tab when the Mac cannot be reached. It stands above the tabs: navigation bars
        // ignore a safe area inset around a TabView, and would draw their titles over it.
        VStack(spacing: 0) {
            ConnectionBanner(model: model)
            TabView(selection: $tab) {
                InboxView(model: model, openChats: { tab = 1 })
                    .tabItem { Label("Home", systemImage: "house") }
                    .tag(0)
                SessionListView(model: model)
                    .tabItem { Label("Chats", systemImage: "bubble.left") }
                    .tag(1)
                AutomationsView(model: model)
                    .tabItem { Label("Automations", systemImage: "clock") }
                    .tag(2)
                MacView(model: model)
                    .tabItem { Label("Mac", systemImage: "laptopcomputer") }
                    .tag(3)
            }
        }
        // One sheet for every tab, so an approval opens from the Inbox and from Chats alike.
        .approvalSheet(model)
        .reviewSheet(model)
    }
}

/// An empty place for the routines. They come with a later ticket.
struct AutomationsView: View {
    let model: AppModel

    var body: some View {
        NavigationStack {
            ContentUnavailableView("No automations yet", systemImage: "clock")
                .accessibilityIdentifier("automations.empty")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .principal) { ConnectionHeader(model: model) } }
        }
    }
}
