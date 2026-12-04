import SwiftUI

/// First screen: connect to a tethr, or try the demo.
struct ConnectView: View {
    @Environment(AppModel.self) private var app
    @State private var config = ServerConfig.starting
    @State private var secret = ""
    @State private var connecting = false
    @State private var attempt: Task<Void, Never>?
    /// Which attempt is current (an edit starts a new one).
    @State private var attemptId = UUID()
    @State private var error: String?
    @State private var appeared = false
    @State private var loadedAccount: String?
    @Environment(\.motionMode) private var mode

    var body: some View {
        ScrollView {
            VStack(spacing: 32) {
                VStack(spacing: 14) {
                    Nebula(size: 112, animating: true)
                        .scaleEffect(appeared || mode == .calm ? 1 : 0.6)
                        .opacity(appeared ? 1 : 0)
                        .blur(radius: appeared || mode == .calm ? 0 : 12)
                    Text("tethr").displayFont(.hero).foregroundStyle(Ink.text)
                        .opacity(appeared ? 1 : 0)
                        .offset(y: appeared || mode == .calm ? 0 : 8)
                        .accessibilityAddTraits(.isHeader)
                    Text("Talk with tethr, decide what it asks, and see how the team is doing.")
                        .font(Typo.body)
                        .foregroundStyle(Ink.text2)
                        .multilineTextAlignment(.center)
                        .opacity(appeared ? 1 : 0)
                }
                .padding(.horizontal, 12)
                .padding(.top, 56)

                VStack(alignment: .leading, spacing: 14) {
                    label("Your tethr")
                    TextField("Server address", text: edited(\.url))
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .modifier(FieldStyle())
                    Text("On a phone: your tethr's https address (its phone gate), with Password gate below. On the Simulator, your Mac is 127.0.0.1:3100.")
                        .font(Typo.caption).foregroundStyle(Ink.text3)
                    label("Sign in with").padding(.top, 4)
                    ChoiceBar(options: ServerConfig.Auth.allCases.map { (value: $0, label: $0.label) }, selection: edited(\.auth))
                    if config.auth == .password {
                        TextField("User", text: edited(\.user))
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .modifier(FieldStyle())
                    }
                    if config.auth != .none {
                        SecureField(config.auth == .boardKey ? "Board key (pcp_board_…)" : "Password", text: editedSecret)
                            .modifier(FieldStyle())
                        Text(config.auth == .boardKey ? "Create one with the tethr CLI's sign-in. It's kept in this phone's Keychain." : "Kept in this phone's Keychain.")
                            .font(Typo.caption).foregroundStyle(Ink.text3)
                    }
                    if let refusal = config.secretRefusal {
                        notice(.bad, refusal)
                    } else if config.auth == .boardKey && config.isPlainHTTPOnNetwork {
                        notice(.warn, "Plain http on this network: fine at home, but on shared Wi-Fi someone nearby could read the key.")
                    }
                    if config.auth == .none && config.baseURL.map({ !ServerConfig.isLoopback($0.host ?? "") }) == true {
                        notice(.warn, "With no sign-in, anyone who can reach this address can act as you. Use a password gate or a board key for anything but this Mac.")
                    }
                    if config.baseURL == nil && !config.url.trimmingCharacters(in: .whitespaces).isEmpty {
                        notice(.warn, "That doesn't look like a server address. It should look like https://name.example.dev, with no user or password in it.")
                    }
                    // A failure slides in above the button; typing folds it away.
                    BannerSlot(item: error.map { CardNotice(text: $0) }) { notice in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            StatusDot(tone: .bad).onFirstLine(Typo.small)
                            Text(notice.text).font(Typo.small).foregroundStyle(Ink.text2)
                        }
                        .onAppear { Speak.say(notice.text) }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .inset(radius: Radius.inner)
                    }
                    // One shape: the label, then a small orbit while it connects (editing a field
                    // stops the attempt).
                    MorphButton(title: "Connect", phase: connecting ? .working : .idle, stretches: true, haptic: .tap) {
                        attempt = Task { await connect() }
                    }
                    .disabled(config.baseURL == nil || config.secretRefusal != nil || (config.auth != .none && secret.isEmpty))
                    .accessibilityValue(connecting ? "Connecting" : "")
                    .padding(.top, 4)
                }
                .motion(Motion.move, value: config.auth)
                .padding(Page.cardPadding)
                .card()

                VStack(spacing: 10) {
                    Button { app.startDemo() } label: { Text("Try the demo").frame(maxWidth: .infinity) }
                        .buttonStyle(.pill(.glass))
                    Text("A made-up company with a team, goals and a chat that answers. Nothing leaves the phone.")
                        .font(Typo.caption).foregroundStyle(Ink.text3).multilineTextAlignment(.center)
                }
            }
            .padding(.horizontal, Page.margin)
            .padding(.bottom, 40)
        }
        .scrollDismissesKeyboard(.interactively)
        .tethrGround()
        .onAppear {
            config = app.config
            secret = app.secret(for: config) ?? ""
            loadedAccount = config.secretAccount
            if let launchError = app.launchError { error = launchError }
            withMotion(Motion.hero, mode) { appeared = true }
        }
        // A saved key or password belongs to one server and one sign-in: change either
        // and the field shows only what was saved for the new one (usually nothing), so it
        // never goes to an address it wasn't meant for.
        .onChange(of: config.secretAccount) { _, account in
            guard account != loadedAccount else { return }
            secret = account.flatMap(Keychain.read) ?? ""
            loadedAccount = account
        }
    }

    private func connect() async {
        Haptic.tap.play()
        let mine = UUID()
        attemptId = mine
        connecting = true
        error = nil
        // An attempt dropped by an edit doesn't touch the state of the one after it.
        defer { if attemptId == mine { connecting = false } }
        do {
            try await app.connect(config: config, secret: config.auth == .none ? nil : secret)
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
            Haptic.failure.play()
        }
    }

    /// A field's binding that also notes you changed it.
    private func edited<Value>(_ field: WritableKeyPath<ServerConfig, Value>) -> Binding<Value> {
        Binding(get: { config[keyPath: field] }, set: { config[keyPath: field] = $0; editing() })
    }

    private var editedSecret: Binding<String> {
        Binding(get: { secret }, set: { secret = $0; editing() })
    }

    /// A field changed: a failure no longer applies, and an attempt in flight is for the old values.
    private func editing() {
        if error != nil { error = nil }
        if connecting {
            attempt?.cancel()
            attempt = nil
            attemptId = UUID()
            app.abandonConnect()
            connecting = false
        }
    }

    private func label(_ words: String) -> some View {
        Text(words).font(Typo.smallMedium).foregroundStyle(Ink.text2)
    }

    private func notice(_ tone: Tone, _ words: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusDot(tone: tone).onFirstLine(Typo.caption)
            Text(words).font(Typo.caption).foregroundStyle(Ink.text2)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A text field: a soft well, 48pt tall.
struct FieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(Typo.body)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .inset(radius: Radius.inner)
    }
}
