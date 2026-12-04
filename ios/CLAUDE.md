# CLAUDE.md: tethr-ios

A SwiftUI iPhone client for tethr (`~/git/paperclip`, branch mark-sandbox). Built 2026-11-12. Local
only: no remote, never push.

## Rules

- The API contract is tethr's REST surface. When a shape is in doubt, read
  `~/git/paperclip/ui/src/api/tethr.ts` and `server/src/routes/tethr*.ts`.
- Don't edit paperclip from here. A backend change is a separate task in that repo.
- Never call core approval routes, `/tethr/seed`, or anything that deletes. Decisions go only through
  `outputs/:id/decide`, `outputs/:id/comment`, `questions/:id/answer` and the checklist routes.
- Never point the app at Mark's live tethr for anything but reading. Test sends and decisions on the
  demo, or on a throwaway instance (`PAPERCLIP_INSTANCE_ID=tethr-verify PORT=3300 pnpm --filter
  @paperclipai/server dev` in a paperclip worktree; delete `~/.paperclip/instances/tethr-verify`
  after).
- Brand: tethr's "Smoked Glass", locked. Every colour, text style and size lives in
  `Tethr/Design/Tokens.swift` and must equal `docs/design/brand-lock.json` (`BrandLockTests` fails
  otherwise). Warm neutrals; color only in status dots; SF Pro and SF Mono only, weights ultraLight to
  medium; lowercase "tethr"; no emoji. Never add a colour or a font: if a value appears once or two
  values disagree, list it for Mark and ask. Check every screen in Day and Night.
- Surfaces (2026-12-03, Mark: "a 2027 app, not an iPhone 4S"; `Tethr/Design/Surfaces.swift`): content
  sits on `card()` (solid card colour and a hairline, radius 22, no shadow; rows inside one card with
  `Hairline` between them); only what floats is `floating(in:)` (Liquid Glass on iOS 26, a material
  before, with a shadow): the dock, the composer, round header buttons. Section labels are
  `SectionHead` (sentence case, a count beside it), card headers `KindLine`; no mono capitals on
  screens. Choices are `ChoiceBar`, progress `Meter`. Radii: `Radius.small/inner/card` (8/14/22).
- Tabs are tethr's own `Dock` (`Tethr/App/Dock.swift`), not the system tab bar. Every page inside a
  navigation stack applies `dockRoom()` (a stack doesn't pass an outside safe-area inset to its pages).
- The chats drawer is an `EdgePanel` (`Tethr/Motion/Components/EdgePanel.swift`; Mark, 2026-12-03: a
  button at the top left must not open something from the bottom). It comes in from the left and pushes
  the chat across, follows the finger both ways (a swipe in from the screen's edge opens it, a swipe back
  or a tap on the dimmed chat closes it), and can be caught mid-flight. While it shows, `app.dockAside`
  puts the dock away. Closed, the panel is out of the view tree, so VoiceOver can't reach it. A test
  touch doesn't start the system's edge gesture, so the swipe-in is checked by hand.
  UI tests tap `dock.chat`, `dock.needs`, `dock.team`, `dock.analytics`, `dock.more`.
- Motion: read `docs/design/TETHR_VISION.md` at the start of every phase, every new session and
  every review gate. If work conflicts with it, flag the conflict for Mark; never edit the vision on
  your own. The build plan and the open brand questions (B1 to B19) are in
  `docs/design/MOTION_PLAN.md`.
- Motion rebuild, phases 1 to 3 (2026-12-03, `docs/design/reviews/phase-1-3/review.md`):
  - Every decision on a card goes through `DecisionStore` (`Tethr/Features/Chat/DecisionStore.swift`,
    one in the environment): one state per card, one haptic at commit, a second tap sends nothing, a
    failure puts the card back with its reason. Never play a decision haptic anywhere else.
  - The server's word wins over a decision made here: a card records its status when decided and the
    statuses that agree (`decide(_:from:agrees:…)`), and `.serverWins(id, status:)` drops the local
    line once the server says otherwise (a 200 that came back rejected with `meta.applyError`, a card
    reopened for an admin). Every card applies it. `reset()` runs on connect and disconnect.
  - Derived chat state (`isBusy`, `workingId`, `queued`, `visibleModels`, `scrollKey`) is stored on
    `ChatStore` and assigned only when it changes, so a growing answer redraws its own row and the
    small end-follower, nothing else. Never read `models.map(\.run)` in a view body.
  - A waiting message is edited in place (`PATCH /chat-turns/:id`, attachments kept); there is no
    cancel, since the server's cancel deletes the row.
  - The answer is revealed by `StreamingAnswer` (`Tethr/Motion/Reveal`): an animatable cursor through
    a `TextRenderer`; once everything is shown it's plain text again. Cards in a turn wait for
    `onCaughtUp`.
  - The transcript is a plain `VStack`, not a lazy one (at most 60 turns). On iOS 26 a lazy stack
    anchored to the bottom re-estimated its rows every frame once accessibility was on (UI tests,
    VoiceOver) and kept the app at full CPU after a send. Don't make it lazy again without checking
    the UI tests on iOS 26.
  - A text field that grows with its text sits behind `.alignmentBarrier()` (Components.swift), and so
    do the chat and the composer: stack alignment questions made it lay out its text dozens of times a
    frame.
  - The launch mark travels to the chat's avatar (`MarkFlight`, `Tethr/Motion/Components`); the avatar
    hides while it flies. Full motion only, from launch to the main chat, and it lets go after 3 s.
  - Sent words lift out of the message box and land as their bubble (`SendLift`, same folder; signature
    moment 2). The box hides its copy and its placeholder while they travel, the bubble hides until they
    land, and a failed or slow send lets them go. Only plain text sent straight into the chat, full
    motion only. `PersonBubble.Card` is the one bubble drawing; change it there and the lift follows.
  - `-motionSpeed 0.25` (Debug builds) slows every animation for frame-by-frame review.
- Mark's first week on the phone (2026-12-03: "clunky, animations get stuck, can't swipe for a sidebar"):
  - The chats drawer opens with a swipe to the right anywhere on the chat (`EdgePanel`'s `Swipe`, a
    plain UIKit pan installed on the window by a hidden anchor view, never a SwiftUI gesture: on iOS 18
    SwiftUI ranked a card's button above it, so a swipe from a card never opened the drawer and tapped
    the card). It takes only touches on its own screen (not a sheet, not the dock). Scroll views on that
    screen wait for it to decide (`shouldBeRequiredToFailBy`); when it starts it cancels whatever else
    the finger began (`cancelOthers`), so a swipe across a card or a drawer row never taps it. It stands
    aside for a sideways scroller part way along and for text being edited. Checked on iOS 18 and 26 by
    `testChatsDrawerFromTheLeft` and `testASwipeOverACardOpensTheDrawerAndNeverTapsIt`.
  - Nothing waits on SwiftUI's report that an animation finished: `animate(_:lasting:)` (and
    `withMotion(..., completion:)`, built on it) also call the end by a deadline just past the motion's
    settling time, once. SwiftUI can lose that report (a row scrolled away mid-fold, the app in the
    background), and the next step (cards under an answer, a card folding, the drawer leaving the tree)
    then never came. motion-lint refuses `completionCriteria` outside Motion.swift.
  - While tethr works, a failed refresh is tried again after 1, 2, 4, then 8 s (`PollPace.busyBackoff`),
    not 8 s at once; reads give up after 12 s (writes keep 25). The message box says "Reconnecting to
    tethr" while refreshes fail, and the chat's error line waits for three failures in a row, so one
    lost request doesn't flash a line in and out. Connection errors are plain words
    (`HTTPClient.words(for:)`).
  - VoiceOver: a short time on screen ("4m", "Tue") is spoken with `When.spoken` (rows take a
    `spokenDetail`); titles of cards and reports, and Markdown headings, are headers; something that
    happens without a tap (a decision, a failure, a card arriving, an answer finishing) is announced
    once with `Speak.say`; a part of a card that appears on a tap (the second question, a comment
    box) takes focus; an Undo window is four times as long while VoiceOver or Switch Control is on.
  - The only horizontal scroller is `SidewaysScroll` (Components.swift): it moves only when its content
    is wider (`scrollBounceBehavior(.basedOnSize)`). motion-lint refuses `ScrollView(.horizontal`.
  - Your message shows as its bubble the moment you send (a local `RunModel`, id `local-…`); the
    server's copy takes over the same row (`RunModel.adopt`, by id once the send returns, by its words
    if a refresh brings it first). Row identity is `RunModel.id`; the turn's id is `run.id`. Anything
    that talks to the server uses `run.id`; anything SwiftUI keys on uses the row id. A failed send
    removes the bubble and puts the words and files back.
  - A whole chat is hundreds of kilobytes. While a turn runs the chat refreshes only its newest 8
    turns (`ThreadDiff.splice`); every tenth busy refresh and every quiet one is whole. The gate gzips
    text answers. The reveal trails by a little more than the gap between bursts
    (`StreamPacer.lag(forGap:)`, at most 2.5 s), so it never stops between them on a slow network.
- Away from home the app reaches tethr only through `gate/phone-gate.mjs` (README in `gate/`): an
  approved phone (the app's `X-Tethr-Device` key, one per server: `Keychain.deviceKey(for:)`), the
  password, and an allow-list of the app's routes. A new route the app calls must be added to the
  gate's `ROUTES`: the gate's test reads `LiveBackend.swift` and fails both ways (a call the gate
  refuses, or a gate route the app never calls). Paths must arrive plain and only the checked path is
  forwarded; headers in and out are allow-lists. A password gate is https or this device only
  (`ServerConfig.secretRefusal`). Never print the gate password. `node --test gate/phone-gate.test.mjs`.
- Images in Markdown are never loaded (an address can carry data out). Keep it that way.
- Version (`MARKETING_VERSION` in project.yml) follows tethr's `TETHR_VERSION`; change it only when
  Mark says.

## Build and test

```bash
xcodegen generate
xcodebuild -project Tethr.xcodeproj -scheme Tethr -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build/dd test
```

Launch argument `-demo` starts straight in the demo. Debug builds also take `-gallery` (the Motion
Gallery: every token, transition, component, loop and haptic, with 1x, 0.5x and 0.25x speed),
`-calm` (Reduce Motion's versions) and `-solid` (Reduce Transparency's versions).

The build runs three lints first (`scripts/brand-lint.sh`, `scripts/motion-lint.sh`,
`scripts/safety-lint.sh`); each prints `file:line: error:` and fails the build:
- Only `LiveBackend.swift` touches the network (no `URLSession`, web views, `AsyncImage` or URL reads
  elsewhere), only `TethrApp.swift` opens a link, settings live in `AppModel.swift` and secrets in the
  Keychain helper. No debug output, `try!`, force casts, `DispatchQueue`, or force unwraps in the
  network layer. The product is "tethr" in any string (not "00 Tethr", the folder's real name), no
  emoji. Every sheet has `.linkConfirmation()`, every pushed page `.dockRoom()`. A line that must
  break a rule says `// lint: allowed` and why.
- Outside `Tethr/Design/Tokens.swift` nothing builds a colour or a font: use `Ink`, `Tone`,
  `ColorSpec`, `Typo`, `displayFont`, `figureFont`, `Glyph`.
- Outside `Tethr/Motion` nothing types a curve, a duration, a delay, a transition, a haptic
  generator or reads Reduce Motion: use `.motion(token, value:)`, `withMotion(token, mode)`, the
  transitions (`.rise`, `.riseBlur`, `.fold`, `.swap`, `.sweep`, `.edgePanel`), `Haptic` and
  `@Environment(\.motionMode)`. Loops are Core Animation layers in `Tethr/Motion/Loops`.
- UI is never sequenced by sleeping. A real timer says `// timer:` on its line; a known sleep still
  to remove says `MOTION-DEBT` (a warning; the count must reach zero by the end of phase 2).

Snapshot tests (`TethrTests/Snapshots`, an in-house helper, no package) compare against
`__baselines__/<iOS major>/`. Record with `TEST_RUNNER_SNAPSHOT_RECORD=1 xcodebuild test ...`; a
missing baseline is recorded and fails once so it gets looked at. Failures land in `__failures__/`
(not in git). Performance tests (`TethrUITests/PerformanceTests`) run only with
`TEST_RUNNER_TETHR_PERF=1`, and only a real phone's numbers count. Screen captures for reviews:
`scripts/capture.sh <out dir> <simulator udid> [text size]`.

## Invariants from the audit (2026-11-12, docs/AUDIT.md)

- Secrets are per server: `ServerConfig.secretAccount` (scheme://host:port|auth|user). Never read or
  send a secret saved for another account. URLs with userinfo are refused.
- `SameOriginRedirects` on the session: no cross-host redirects.
- Every link goes through the root `openURL` override (it confirms and shows the address);
  `LinkPolicy.isOpenable` allows only http/https (no userinfo) and mailto.
- Approval bodies are shown whole (`ApprovalBody`) through `VisibleText.reveal`. Risky sensitivities
  confirm (`CardWords.isRisky`).
- Hostile-content caps: `MarkdownParser.maxCharacters` / table limits, `CSV` limits,
  `SafeImage.downsampled`, PDF link taps disabled.
- Busy means `queued`/`running` only (`ChatRun.isActive`). Polling runs only while on screen and
  backs off on errors (`PollPace.after`; the chat, Needs you, Team and the badges all use it).
- Navigation into a chat goes through one `AppModel.chatRequest`.
- The badges (`needsYouCount`, `unreadCount`, `agentsPaused`) are stored first and announced after
  (`@ObservationIgnored` storage, `access`/`withMutation` by hand). The `@Observable` setter announces
  before it stores, and on iOS 26 a view can be redrawn inside that announcement early in a launch: it
  read the old count and nothing announced the new one again, so the dock showed no Needs you count on
  half of fresh launches. Do the same for any value a long-lived view reads early in a launch.
  The badges also start refreshing only once the scene is active (`scenePhaseChanged`, its first value
  included), and a refresh a newer one replaced writes nothing. Tests:
  `AuditTests.testABadgeIsStoredBeforeItIsAnnounced`, `DemoFlowTests.testNeedsYouCountShowsAtLaunch`.
- A chat that opens jumps to its end without a scroll animation (`ChatView.follow`, `settledOn`): an
  animated scroll started while rows arrive stops short. Later follows animate. Scrolled up, the chat
  never moves under you; "Latest" brings you back.
- Tables are read a row at a time with column names (`TableWords`), in the Drive and in answers.
- Type is text styles (`Typo`) or `displayFont`/`figureFont` (ScaledMetric); never a bare
  `.system(size:)` for text.
- Buttons are 44pt targets (`PillStyle` pads them).
- Button rows use `ButtonRow`. When it has to stack (large text, small phones), each button fills the
  column (`\.buttonsStacked`, read by `PillStyle` and `MorphButton`), and a label that still wraps
  keeps the pill's round ends (`PillShape`), never a swollen oval.
- A status dot or small glyph beside words sits on their first line at every text size: the row is
  `HStack(alignment: .firstTextBaseline)` and the mark gets `.onFirstLine(<the words' font>)`. Never
  `.padding(.top, n)` on a dot (it drifts as the text grows).
- A figure (a metric, a count) never breaks across lines: beside its note while both fit, else the
  note goes under it (`ViewThatFits`), and the figure scales down before it would wrap.
- A root page with no navigation bar gets `.statusBarScrim()`, so what scrolls up never runs into
  the clock. Never on a pushed page or a sheet (a bar or the grabber is already there).
- Day `text3` stays at or below #605B54.
- The `-tab <chat|needs|team|analytics|more>` launch argument (with `-demo`) opens a tab, for
  screenshots and UI tests. `-draft "text"` (demo only) fills the composer, so UI tests never
  depend on the Simulator's keyboard setting.
- A connection attempt applies its result only if it's still the current one
  (`AppModel.connectAttempt`).
- The app-switcher cover is a window of its own (`PrivacyShield`).
- Links inside sheets need `.linkConfirmation()` on the sheet.

## Known gaps (next steps)

- Study cards (Sage) render as plain cards. The web shows each phase, the findings and Undo.
- No push notifications: the bell and badges refresh by polling every 15 seconds while the app is
  open. Real pushes need APNs and a hosted tethr.
- Read-only Drive and Memory: moving, archiving and editing stay in tethr on the Mac.
