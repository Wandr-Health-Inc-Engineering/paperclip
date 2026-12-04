import SwiftUI
import UIKit
import UniformTypeIdentifiers

@main
struct TethrApp: App {
    @State private var app = AppModel()

    init() {
        // Thin large titles like the web's tethr-display, following the text size.
        UINavigationBar.appearance().largeTitleTextAttributes = [.font: UIType.navLargeTitle]
        UINavigationBar.appearance().titleTextAttributes = [.font: UIType.navTitle]
        // Tabs are tethr's own dock (Dock.swift), so the system tab bar needs no styling.
    }

    var body: some Scene {
        WindowGroup {
            Group {
                #if DEBUG
                if LaunchFlags.gallery { MotionGallery() } else { RootView() }
                #else
                RootView()
                #endif
            }
                .environment(app)
                .environment(app.decisions)
                .motionRoot()
                .preferredColorScheme(app.appearance.scheme)
                .tint(Ink.text)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.motionMode) private var mode
    /// The launch mark's trip to the chat's avatar (signature moment 1).
    @State private var flight = MarkFlight()

    var body: some View {
        ZStack {
            Ink.ground.ignoresSafeArea()
            switch app.phase {
            case .starting:
                Starting()
            case .connect:
                ConnectView().transition(.opacity)
            case .ready:
                MainTabs().transition(.rise(.small))
            }
            if flight.isActive { FlyingMark(flight: flight) }
        }
        .environment(flight)
        .motion(Motion.settle, value: app.phase)
        .onChange(of: app.phase) { old, new in
            if old == .starting && new == .ready && app.tab == .chat { flight.begin(mode) } else { flight.cancel(mode) }
        }
        .onChange(of: app.tab) { _, _ in flight.cancel(mode) }
        .linkConfirmation()
        .task { await app.start() }
        .onChange(of: scenePhase) { _, phase in
            // The app switcher keeps a picture of the screen: a cover in its own window,
            // above any sheet or dialog, goes up at once (no fade to catch half-done).
            if phase == .active { PrivacyShield.hide() } else { PrivacyShield.show(app.appearance.scheme) }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            app.scenePhaseChanged(active: phase == .active, background: phase == .background)
        }
    }
}

extension View {
    /// Links in tethr's text can come from a web page or an email the model read, and their
    /// words can say anything: every link asks first and shows where it goes. Applied at
    /// the root and inside each sheet (a dialog can't present from under a sheet).
    func linkConfirmation() -> some View { modifier(LinkConfirmation()) }
}

private struct LinkConfirmation: ViewModifier {
    @State private var pendingLink: URL?

    func body(content: Content) -> some View {
        content
            .environment(\.openURL, OpenURLAction { url in
                guard LinkPolicy.isOpenable(url) else { return .discarded }
                pendingLink = url
                return .handled
            })
            .confirmationDialog(
                "Open this link?",
                isPresented: Binding(get: { pendingLink != nil }, set: { if !$0 { pendingLink = nil } }),
                titleVisibility: .visible,
                presenting: pendingLink
            ) { url in
                Button("Open \(LinkPolicy.destination(url))") { UIApplication.shared.open(url) }
                Button("Copy the address") { Pasteboard.copy(url.absoluteString) }
            } message: { url in
                Text(verbatim: url.absoluteString)
            }
    }
}

/// The app-switcher cover, in a window of its own above everything the app shows.
@MainActor
enum PrivacyShield {
    private static var window: UIWindow?

    /// `scheme` is tethr's own Day/Night choice (nil = follow the phone), so the cover matches the app.
    static func show(_ scheme: ColorScheme?) {
        guard window == nil,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first
        else { return }
        let w = UIWindow(windowScene: scene)
        w.windowLevel = .alert + 1
        w.overrideUserInterfaceStyle = switch scheme {
        case .dark?: .dark
        case .light?: .light
        default: .unspecified
        }
        let host = UIHostingController(rootView: PrivacyCover())
        host.view.backgroundColor = .clear
        w.rootViewController = host
        w.isHidden = false
        window = w
    }

    static func hide() {
        window?.isHidden = true
        window = nil
    }
}

/// Launch: which server it's reaching, and after a few seconds a way out (the request
/// can take its full timeout when the Mac is asleep or the tunnel is down).
struct Starting: View {
    @Environment(AppModel.self) private var app
    @Environment(MarkFlight.self) private var flight: MarkFlight?
    @Environment(\.motionMode) private var mode
    @State private var slow = false
    @State private var shown = false

    var body: some View {
        VStack(spacing: 18) {
            // The mark settles in out of a soft blur, its name rises under it a beat later.
            Nebula(size: 72, animating: true)
                .launchMark(flight)
                .scaleEffect(shown || mode == .calm ? 1 : 0.86)
                .blur(radius: shown || mode == .calm ? 0 : Motion.riseBlurCard)
                .opacity(shown ? 1 : 0)
            if shown {
                Text("tethr").displayFont(.sheet).foregroundStyle(Ink.text)
                    .transition(.rise(.small))
            }
            if !app.opensInDemo, let host = app.config.baseURL?.host {
                Text("Connecting to \(host)…").font(Typo.small).foregroundStyle(Ink.text2)
            }
            if slow {
                VStack(spacing: 8) {
                    Text("This is taking a while. Is tethr running on your Mac?").font(Typo.caption).foregroundStyle(Ink.text3).multilineTextAlignment(.center)
                    ButtonRow {
                        Button("Change server") { app.disconnect() }.buttonStyle(.pill(.glass, compact: true))
                        Button("Try the demo") { app.startDemo() }.buttonStyle(.pill(.ghost, compact: true))
                    }
                }
                .transition(.opacity)
            }
        }
        .padding(24)
        .onAppear {
            withMotion(Motion.hero, mode) { shown = true }
        }
        .task {
            try? await Task.sleep(for: .seconds(5)) // timer: after 5 s, offer a way out
            withMotion(Motion.fade) { slow = true }
        }
    }
}

/// What the app switcher shows while tethr is in the background.
struct PrivacyCover: View {
    var body: some View {
        ZStack {
            Ink.ground.ignoresSafeArea()
            Nebula(size: 64, animating: false)
        }
        .accessibilityHidden(true)
    }
}

/// Which links the app will open, and how a link's destination is named.
enum LinkPolicy {
    static func isOpenable(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "mailto" { return true }
        return (scheme == "http" || scheme == "https") && url.host != nil && url.user == nil && url.password == nil
    }

    static func destination(_ url: URL) -> String {
        if url.scheme?.lowercased() == "mailto" { return "Mail" }
        return url.host ?? "link"
    }
}

/// Copied text stays on this phone (not Universal Clipboard) and clears after ten minutes:
/// it can be an address or a setup value from tethr.
enum Pasteboard {
    static func copy(_ text: String) {
        UIPasteboard.general.setItems(
            [[UTType.utf8PlainText.identifier: text]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)]
        )
    }
}

struct MainTabs: View {
    @Environment(AppModel.self) private var app
    /// While the keyboard is up the dock steps aside and screens use the whole height.
    @State private var keyboardUp = false

    var body: some View {
        @Bindable var app = app
        TabView(selection: $app.tab) {
            screen(ChatScreen(), .chat)
            screen(NeedsYouView(), .needsYou)
            screen(TeamView(), .team)
            screen(AnalyticsView(), .analytics)
            screen(MoreView(), .more)
        }
        .overlay(alignment: .bottom) {
            Dock(tab: $app.tab, needsYou: app.needsYouCount)
                .padding(.bottom, 4)
                .opacity(keyboardUp || app.dockAside ? 0 : 1)
                .allowsHitTesting(!(keyboardUp || app.dockAside))
                .accessibilityHidden(app.dockAside)
                .motion(Motion.fade, value: app.dockAside)
                .ignoresSafeArea(.keyboard)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
        .id(app.generation)
    }

    /// A tab's screen: the system tab bar hidden; each page leaves the dock's room (`dockRoom()`).
    private func screen<V: View>(_ view: V, _ tag: AppModel.Tab) -> some View {
        view
            // Each tab but the chat (which arrives with the app) rises in the first time it opens.
            .modifier(FirstShow(enabled: tag != .chat))
            .environment(\.dockRoom, keyboardUp ? 0 : Dock.reserve)
            .toolbar(.hidden, for: .tabBar)
            .tag(tag)
    }
}

private struct FirstShow: ViewModifier {
    var enabled: Bool
    func body(content: Content) -> some View {
        if enabled { content.risesOnFirstShow() } else { content }
    }
}
