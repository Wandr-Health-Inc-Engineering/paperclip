# tethr iOS: the motion rebuild

Repo: `~/git/tethr-ios` (local only, never pushed). Approved by Mark on 2026-12-02. Phase 0 started the
same day. The brand items B1 to B19 (section 4.7) are not locked until Mark answers them.

## Context

The tethr iOS prototype works and holds the brand, but it moves like a web page: 34 scattered animation
calls with hand-typed timings, hard cuts where things change state, a transcript that redraws every row
twice a second, and loops that cost a blur per frame. You asked for a clearly better version whose
improvement comes mostly from motion and interaction, at native quality (60 fps everywhere, 120 fps on
ProMotion), with the brand locked exactly as the prototype has it.

The outcome of this plan: one design-token file and one motion system that every screen uses, a chat
pipeline that can animate without dropping frames, five signature moments, and a test suite that fails
the build when a colour, a font or a timing goes off-token.

**Already decided (your answers, 2026-12-02):** minimum iOS **18.0**; typeface stays **SF Pro + SF Mono**;
title scale **40 / 30 / 24** (navigation bar titles move 32 to 30); Night ground is **#0F0D0B** (the launch
screen changes to match).

---

## 1. Prototype audit

### Shape

- SwiftUI, 25 Swift files, 6,140 lines, no third-party code. XcodeGen (`project.yml`), Swift 5 mode,
  `@Observable` stores, portrait iPhone. Xcode 26.3 on this Mac; simulators on iOS 18.3 and 26.3.
- Data: `Backend` protocol (36 methods) with `LiveBackend` (REST polling of tethr, no streaming) and
  `DemoBackend` (an actor that fakes streaming at 4 words per 110 ms). `ChatStore` polls every 500 ms
  while a turn runs and replaces its whole `runs` array each time.
- Navigation: `RootView` switches on `app.phase` (starting, connect, ready); `MainTabs` is a system
  `TabView` (Chat, Needs you, Team, Analytics, More); sheets are driven by booleans.
- Tests: 23 unit tests, 1 UI test. Launch arguments `-demo`, `-tab <name>`, `-draft "text"`.

### Screens: keep, refactor or rebuild

| Screen or part | Verdict | Why |
|---|---|---|
| Chat container, transcript, turn rows (`ChatView.swift`, `TurnViews.swift`) | **Rebuild** | Every row reads the store, so all rows redraw twice a second; nothing can animate cleanly on top of that |
| Composer | **Rebuild** | No optimistic send, no link between the send button and the working state |
| Streaming answer, working pill, step list | **Rebuild** | Text lands in bursts; whole answer re-parsed per chunk; pill is unrelated to the composer |
| `MarkdownView.swift` | **Rebuild** | Re-parses everything per chunk, row ids by offset (so rows can't keep identity), no caching |
| `Haptics.swift` | **Rebuild** | New generator per call, never prepared, fires twice on most actions |
| Needs you (motion layer) | **Rebuild** | Items cut in and out; no undo; badge jumps |
| Approval, question, checklist cards, done line (`DecisionCards.swift`) | Refactor | Words and rules are right and stay; the card to done-line change is a hard cut; optimistic state is spread over 5 places with sleeps |
| Report card, dismissed line, "waiting on you" | Refactor | Keep content, add fold and dismiss motion |
| Root, starting, Connect | Refactor | One 0.35 s fade for everything; launch colour step (now fixed by your answer) |
| Tabs, drawer, notifications sheet | Refactor | Booleans flipped in the same tick as a dismiss; hard cut on chat switch |
| Team list, agent sheet | Refactor | Row and sheet have no relation; status dots loop from `onAppear` |
| Analytics | Refactor | Figures snap; chart draws at once |
| Drive file view, CSV table | Refactor | Preview appears with a cut; one off-scale corner radius |
| Nebula, Orbit (`Nebula.swift`) | Refactor | Per-frame blur at display rate; a branch swap that snaps |
| `Components.swift` (`Frost`, `Glass`, `Inset`, pills, dots) | Refactor | Good vocabulary; needs Reduce Transparency and cheaper shadows |
| Privacy shield, More, Memory, Settings, Drive folder list | **Keep** | Minor motion touches only |
| `Backend`, `Models`, `DemoBackend`, `LiveBackend`, `Format.swift` | **Keep** | Reused as they are |

### The animations there are today, and what's wrong with them

34 call sites (`withAnimation`, `.animation`, `.transition`, springs). Typical values: root phase
`easeOut(0.35)`; Connect hero `spring(response: 0.9, dampingFraction: 0.8)`; done line
`spring(response: 0.35, dampingFraction: 0.6).delay(0.05)`; pill press `easeOut(0.12)` to 0.98; steps
toggle `easeOut(0.2)`; transcript `.animation(.easeOut(0.25), value: store.runs.map(\.id))`.

1. **No shared vocabulary.** Every site types its own curve; five different eases do the same job.
2. **Attached too high.** The transcript animation sits on the whole list, so unrelated changes animate.
3. **Hard cuts at the moments that matter:** card to decided line, chat switch, working pill in and out,
   the "Latest" pill (its transition never runs), sheet content.
4. **Things that replay:** the done line's spring runs again every time it scrolls into view; status dots
   start `repeatForever` from `onAppear` and can stack.
5. **Scroll fights the stream:** an animated `scrollTo("bottom")` per chunk.
6. **Costly per frame:** Nebula redraws with a blur every frame; `Glass` is a material plus an 18-radius
   shadow on scrolling cards; a mask over the whole scroll view.
7. **Sequencing by sleeping:** 900 ms and 2 s sleeps decide when optimistic state clears.
8. **Double haptics:** tap then success on approve, answer, tick and pause.
9. **Accessibility gaps:** several animations ignore Reduce Motion; Reduce Transparency is never read.
10. **Unused platform tools:** no `matchedGeometryEffect`, `contentTransition`, `symbolEffect`,
    `phaseAnimator`, `keyframeAnimator`, `scrollTransition` or `sensoryFeedback` anywhere.

### Tech debt and crash risks

- Overlapping `ChatStore.load()` calls with no request token: a slow older response can overwrite a
  newer one (wrong content, and a row that vanishes mid-animation).
- Row identity by array offset in Markdown: an insert shifts ids and SwiftUI rebuilds every row below.
- `AttributedString(markdown:)` parsed on the main thread per chunk, uncached: the main source of hitches.
- Sheet booleans set in the same tick as a dismiss: "present while dismissing" warnings and dropped sheets.
- The privacy cover is a second `UIWindow` that may not follow the in-app Day/Night choice.
- Swift 5 mode with no strict concurrency checking; the stores are main-thread by convention only.
- 120 Hz is not enabled for Core Animation and display-link work (`CADisableMinimumFrameDurationOnPhone`
  is missing from the Info.plist).

Rules from the prototype's own `CLAUDE.md` that this plan keeps: the API contract is tethr's REST as it
is; never call core approval routes, `/tethr/seed` or anything that deletes; never point at live tethr
except to read; never push; never load images in Markdown; link confirmation at the root and on sheets;
approval bodies shown whole; risky approvals ask twice; hostile-content caps; 44 pt targets; `-tab` and
`-draft` keep working.

---

## 2. Pixlpin reference: what was captured

- **Search requests used: 0 of 2.** The connector has no tool that opens a collection, so I stopped before
  spending a search and asked you. One `resources/list` call was made at your direction (it returned
  nothing; I can't see whether Pixlpin counts it). I then read the collection in the signed-in browser
  pane from the link you gave. No third request is needed and none will be made.
- **Items captured: 28 of 28** in "Tethr Inspo Screens": 15 designs (14 videos, 1 still) and 13 app
  screens. Every media URL is in Appendix A of this plan, so Pixlpin is not needed again.
- **Not yet on disk.** Plan mode allows no writes. Step 1 after approval downloads the 28 items (and the
  14 posters) into `~/git/tethr-ios/docs/design/pixlpin-reference/`, numbered as below. This is the one
  download in the plan, and it is the one your brief asks for. If a URL refuses, I fetch it through the
  signed-in pane; if that fails too, I stop and tell you. Stills and posters are committed; videos are
  kept on disk and left out of git if they total more than 50 MB (the repo is local either way).
- **How the motion was read.** I looked at sampled frames of each video (strips of 8 to 16 frames), not
  real-time playback. What moves is seen; exact timing is my estimate. Once the files are local I step
  through them with `ffmpeg` (installed) to tighten the notes. For the 14 stills, all motion is inferred
  and marked so. None of tethr's spring values are measured from these videos: they are tethr's own.
- **OpenRouter:** no key was found (none in the shell, none in tethr's settings), so no call was made.
  **$0.00 of the $5.00 cap is spent.** The plan does not need it.

### `docs/design/pixlpin-reference/screens.md` (full contents)

```markdown
# Reference screens (Pixlpin collection "Tethr Inspo Screens", read 2026-12-02)

Study material only. tethr takes how these feel and move, never their colours, fonts or branding.
Credit stays with each author. "Seen" = read from sampled video frames. "Inferred" = a still.

## Designs

01. Spring pull-down menu, joshpuckett. `01-spring-pull-down-menu.mp4`
    Premium because: a round "..." button grows into the menu it opens; a nested menu expands in place;
    the button itself becomes the "Menu" pill. Nothing appears from nowhere.
    Motion (seen): origin-anchored scale and shape morph on a soft spring, content fades in after the shape.
    tethr takes: every menu and panel grows from the control that opened it.

02. Nested submenu dropdown, Yanis Lebzar. `02-nested-submenu.mp4`
    Premium because: the panel's height follows its content as you go a level deeper; the destructive row
    sits apart at the bottom.
    Motion (seen): height and position animate together; row highlight tracks the pointer.
    tethr takes: containers resize with their content, never swap.

03. AI agent loading states, Ben Louis. `03-agent-loading-states.mp4`
    Premium because: each activity (coding, planning, browsing, writing, comparing, uploading, thinking)
    has its own small monochrome loop with its word under it. You know what the agent is doing at a glance.
    Motion (seen): 20 short loops inside rounded tiles, each 1 to 2 s, all white on dark.
    tethr takes: one bespoke glyph per kind of work in the working pill.

04. Thinking orbs, Jakub Antalik. `04-thinking-orbs.mp4`
    Premium because: a small particle orb changes formation per state ("Working", "Composing", "Planning",
    "Connecting", "Listening", "Solving", "Thinking", "Searching") inside one dark pill.
    Motion (seen): particles regroup between formations instead of cutting; the label swaps with it.
    tethr takes: the orbit changes character with the state; the label and the glyph change together.

05. Brand identity animation, Ali. `05-brand-identity.mp4`
    Premium because: the mark is alive: a radial burst resolves through blur and dither into the logo.
    Motion (seen): a generative mark morphs between forms in under a second.
    tethr takes: the nebula as a living mark at launch only. Not the red, not the dither.

06. Design system bento grid, Marina Budarina. `06-bento-grid.mp4`
    Premium because: calm white cards where exactly one small detail per tile moves.
    Motion (seen): one micro-motion per tile on hover, everything else still.
    tethr takes: one living detail per card, at most.

07. Settings card state machine, Jakub Krehel. `07-settings-card-states.mp4`
    Premium because: one card passes through setup, connected, warning, disconnected, syncing, sign-in
    expired and missing permissions without ever being replaced. Banners slide in inside the card, the
    status pill changes shape, rows keep their place, syncing shows skeleton rows.
    Motion (seen): height animates for the banner; the pill cross-morphs; rows dim rather than leave.
    tethr takes: connection, limit and agent cards as one object with many states.

08. Project card, Flo. `08-project-card.mp4`
    Premium because: a compact card opens into its checklist; each tick fills a progress ring; the status
    pill goes from "In progress" to "Done"; works in light and dark.
    Motion (seen): expand in place, ring fills per tick, pill text swaps at completion.
    tethr takes: the checklist card, tick for tick.

09. Workflow node cards, Michael Nowak. `09-workflow-node-cards.webp` (still)
    Premium because: two stacked cards with a tinted header band, a plain title, a hairline, a quiet
    detail line, and a port that joins them. Hierarchy from three weights of text only.
    Motion (inferred): a pulse would travel the port from one card to the next.
    tethr takes: the header band and port idea for "agent handed work to agent" lines, in tethr's ink.

10. Liquid search bar, Soybean. `10-liquid-search-bar.mp4`
    Premium because: a round button and a pill merge like liquid into one input, show a morphing loader,
    then split again.
    Motion (seen): two shapes join and part with a soft, slightly elastic edge.
    tethr takes: the composer's send button and the working pill are one shape that changes.

11. Adaptive range slider, Zee. `11-adaptive-range-slider.mp4`
    Premium because: the tick marks dip under the thumb as it passes, and a black tag carries the value.
    Motion (seen): continuous local response under the finger; mono labels.
    tethr takes: controls answer the finger continuously (budget and pace sliders, later).

12. Todos that tick themselves away, peter. `12-todos-tick-away.mp4`
    Premium because: tick, strike through, then the row leaves on its own; tab counts update; groups
    collapse; the list crossfades between tabs.
    Motion (seen): a three-beat sequence per row, counts roll.
    tethr takes: Needs you clears itself; badges count down.

13. File row delete and undo, Adi. `13-file-row-delete-undo.mp4`
    Premium because: a highlight sweeps the row, the row becomes "Deleted <name>" with Undo.
    Motion (seen): sweep, dissolve, in-place replacement with an undo affordance.
    tethr takes: the sweep and the undo row for dismiss and archive. Not the particles.

14. Command palette to AI assistant, salt. `14-command-palette-assistant.mp4`
    Premium because: the palette becomes the assistant panel; a small cluster loader works; the answer
    arrives; the input turns into "Ask a follow-up".
    Motion (seen): one container changes role; loader then text.
    tethr takes: the composer changes role with the turn's state.

15. AI workspace assistant, Amn. `15-ai-workspace-assistant.mp4`
    Premium because: a greeting with suggestion cards, a composer that becomes "Understanding your
    question", an action card with Confirm, and text that arrives word by word out of a soft blur.
    Motion (seen): word-by-word blur reveal; the action card arrives after the words.
    tethr takes: the answer's reveal, and cards after the words.

## App screens (stills; all motion inferred)

16. Notion, "Layout" sheet. `16-notion-layout-sheet.webp`
    Premium because: a grid of choices with one outlined, then grouped rows of switches and values; one
    clear header with back.
    tethr takes: settings sheets as grouped rows; the selected tile's outline animates between tiles.

17. Notion, "Discussion" sheet. `17-notion-discussion-sheet.webp`
    Premium because: a comment thread in a sheet with a round close button and a quiet composer at its foot.
    tethr takes: sheet headers with one round control each side and a centred title.

18. Public, "Deposit initiated". `18-public-deposit-timeline.webp`
    Premium because: a vertical timeline (done, now, later) explains what happens next in three lines,
    over one full-width black button.
    tethr takes: an approved action's "what happens now" as a short timeline that fills step by step.

19. Public, "Start in seconds". `19-public-start-in-seconds.webp`
    Premium because: one dark hero image with light across it, a large quiet headline, three plain
    benefit rows, one button.
    tethr takes: Connect's hero: the nebula in the dark, one headline, one button.

20. Public, "Choose your brokerage account type". `20-public-choose-account-type.webp`
    Premium because: a segmented progress bar on top, two option cards where the chosen one is outlined
    and filled, one button.
    tethr takes: question cards with choices: the outline moves to the chosen card.

21. Cursor, task detail. `21-cursor-task-detail.webp`
    Premium because: a status pill, change counts in mono, a "Ready for review" card with one button,
    then demos and files.
    tethr takes: report cards: status, one sentence, one action, then files.

22. Cursor, "MCP Servers" sheet. `22-cursor-mcp-servers-sheet.webp`
    Premium because: almost empty: one row, one switch, Done. Nothing competes.
    tethr takes: connection rows; the switch is the whole interaction.

23. Cursor, "All Agents". `23-cursor-all-agents.webp`
    Premium because: a plain list with a status glyph per row, mono counts, and a floating composer.
    tethr takes: the Team list's density and the floating glass composer.

24. Cursor, "Plan" sheet. `24-cursor-plan-sheet.webp`
    Premium because: a to-do card "0/4" with dashed circles over one full-width action.
    tethr takes: checklist progress as a count plus circles that fill.

25. Cursor, composer over "Workspaces". `25-cursor-composer-sheet.webp`
    Premium because: the composer rises as its own glass sheet with chips for mode and model.
    tethr takes: the composer lifts with the keyboard as one glass object.

26. Cursor, a running task. `26-cursor-running-task.webp`
    Premium because: "Thought 1s", a to-do card "2/4" with struck-through done rows and the current row
    marked, edited files with counts, and a stop button in the composer.
    tethr takes: the step list: done rows struck, current row marked, stop where send was.

27. Cursor, a task just sent. `27-cursor-task-sent.webp`
    Premium because: your message on the right, one quiet status line under it, stop in the composer.
    tethr takes: the first second after send: bubble, status line, stop.

28. Cursor, in-app browser sheet. `28-cursor-in-app-browser.webp`
    Premium because: an outside page inside a sheet with the app's own round controls.
    tethr takes: link confirmation and outside pages keep tethr's chrome.
```

---

## 3. `docs/design/TETHR_VISION.md` (full contents)

Path after approval: `~/git/tethr-ios/docs/design/TETHR_VISION.md`. I re-read it at the start of every
phase, every new session and every review gate. If work conflicts with it, I flag the conflict and you
decide; I never edit this file on my own.

```markdown
# tethr iOS: the vision

## What we are making

tethr on iPhone should feel like one calm, attentive object in your hand: you always know what it is
doing, what just changed and what it needs from you, because the interface shows it by moving. The look
stays exactly as it is (smoked glass, warm ink, colour only in status dots). The step up comes from
motion and touch: things change state in place, answers arrive like speech, and every tap is answered
within a tenth of a second.

## Motion principles

1. **Motion explains state.** An animation exists to show what changed, where something went, or what
   tethr is doing. Nothing moves unless something happened.
   Rule: every animation in the spec names its trigger. No trigger, no animation. No decorative loops.

2. **One object, many states.** A thing that changes state changes in place. It is never swapped for a
   different view with a cut.
   Rule: stable identity plus shape morph. `Motion.morph` = spring(response 0.46, damping 0.82).
   Containers resize with their content using `Motion.move` = spring(response 0.38, damping 0.86).

3. **Springs for things, fades for ink.** Position, size and shape move on springs, so they can be
   interrupted and keep their speed. Opacity, blur and colour use short eased fades.
   Rule, the spring scale: press 0.20 / 0.90, snap 0.28 / 0.88, move 0.38 / 0.86, morph 0.46 / 0.82,
   settle 0.58 / 0.90 (response / damping). The fade scale: 0.12 s, 0.20 s, 0.35 s, ease-out in,
   ease-in out at three quarters of the way-in time. Nothing that is not a loop lasts over 0.60 s,
   except the launch mark (0.90 / 0.80, once per launch).

4. **Calm, with one accent.** Everything is close to critically damped (damping 0.82 or more). One
   bouncy spring exists, `Motion.tick` = spring(0.32, 0.62), and it is only for finishing something:
   a check drawn, a ring closed.
   Rule: one signature motion on screen at a time. At most two loops visible at once.

5. **Groups arrive leader first.** Title, then content, then actions.
   Rule: 35 ms between items, at most 6 items staggered (a 175 ms tail), then the rest arrive together.
   Entering things rise 12 pt (6 small, 20 large) and scale from 0.98. Cards come after the words.

6. **The answer arrives like speech.** Text appears word by word, trailing the stream by 0.7 s (0.35 s
   once the turn is done), never slower than 40 characters a second. Each new word fades in over 0.28 s
   from a 6 pt blur.
   Rule: what has been read never moves again. Layout changes at most twice a second; the reveal runs
   every frame.

7. **Touch is answered in under 100 ms.** Pressed state on touch-down (scale 0.97 on the press spring),
   the result shown at once, the server's answer reconciled without a jump.
   Rule: one haptic per action, at the moment the interface commits. A second one only when the outcome
   differs from what was shown (a failure). Never a haptic for streaming text or scrolling.

8. **Everything can be interrupted, and quiet is designed.** No animation blocks input; a new target
   starts from the current position and speed; nothing is sequenced by sleeping.
   Rule: every animation has a Reduce Motion version (a crossfade of 0.20 s or less, a still glyph plus
   words for loops, no overshoot) and every glass surface has a solid version for Reduce Transparency.
   Nothing loses meaning in the quiet version.

## Haptics

| Moment | Feel |
|---|---|
| Send, primary button | light impact |
| Tab, choice, switch, segmented control | selection |
| Approve, confirm | rigid impact |
| A checklist tick | soft impact; the last tick is a success |
| A risky approval's second question appears | warning |
| The server refuses or fails | error |
| A card that needs you arrives while you watch | soft impact, once |

## Patterns that recur in the references

- **A. Grows from where you touched** (01, 02, 10, 14): menus, panels and the composer open from their control.
- **B. One card, many states** (07, 08, 21, 24, 26): banners slide in inside the card, pills change, rows stay put.
- **C. A different small loop per kind of work, with its word** (03, 04, 14, 15, 27).
- **D. Lists that resolve themselves** (12, 13, 08): tick, strike, leave; counts roll; an undo row.
- **E. Words first, actions after** (15, 14): word-by-word reveal; the composer becomes the status.
- **F. Quiet surface, one living detail** (06, 05, 19).
- **G. Progress you can count** (18, 20, 24, 26): timelines, segments, "2/4".
- **H. Sheets with one strong header** (16, 17, 22, 24, 28): round controls, centred title, grouped rows.
- **I. The control answers the finger** (11).

## What tethr must never do

- Add a colour or a typeface, or borrow one from a reference (their blue, gold, red and green stay theirs).
- Use colour outside the status dots.
- Move for decoration: no shimmer, parallax, confetti, particles or background loops.
- Bounce on navigation, or overshoot on anything larger than a button.
- Make you wait for an animation, or block a tap while one runs.
- Rework a layout unless a motion in the spec needs it (each such change is listed for approval).
- Ship a third-party animation library, a bundled video or a network-loaded asset.
- Copy a reference's layout or branding.

## Locked brand tokens

Source of truth after Phase 0: `Tethr/Design/Tokens.swift` and `docs/design/brand-lock.json`. A test
fails the build if either drifts.

Colour (Day / Night):
ground #D9D6D1 / #0F0D0B · card #F4F3F0 / #151311 · text #161412 / #EEE9E2 ·
text2 #4E4943 / #A39C92 (more contrast: #3A3632 / #C4BDB2) · text3 #605B54 / #857E75 (more contrast:
#4E4943 / #A39C92) · primary #161412 / #ECE6DC · onPrimary #F4F2EE / #12100E ·
rim #161412 at 9% / #FFF4E6 at 10% (more contrast 30% / 32%) · rimStrong 17% / 18% (45% / 45%) ·
rimHi #FFFFFF at 85% / #FFF4E6 at 8% · frost #FFFFFF at 46% / #FFF4E6 at 3.5% (70% / 9%) ·
inset #161412 at 4.5% / #000000 at 28%.
Status dots only: ok #2F6B45 / #8FB59A · warn #8A5A12 / #D9AE6A · bad #9A3B25 / #D98A73 ·
live #2D63B5 / #8FB0E3 · idle #8C867E / #7A746C.
Launch ground: #D9D6D1 / #0F0D0B (decided 2026-12-02).

Type: SF Pro and SF Mono, the system fonts (decided 2026-12-02). No bundled fonts. Weights ultraLight
to medium only.
Display 40 light (Connect), 30 light (every page title, navigation bars included), 24 light (sheets)
(decided 2026-12-02) · figure 34 ultraLight, tabular digits · title 17 medium · body 15 ·
bodyMedium 15 medium · small 13 · smallMedium 13 medium · caption 12 · eyebrow 11 mono medium ·
mono 12 mono. All scale with Dynamic Type.

Still waiting on Mark (nothing below is locked until answered): items B1 to B19 in the build plan.
```

---

## 4. Build plan

### 4.1 The motion system (shared code every screen uses)

New folder `Tethr/Motion/`. After Phase 0, no file outside it (and `Tethr/Design/Tokens.swift`) may
type a curve, a duration, a colour, a font or a haptic generator. A lint enforces that (section 5).

**`Motion.swift` (tokens)**

| Token | Value | Used for |
|---|---|---|
| `Motion.press` | spring(response 0.20, damping 0.90) | touch down and up, switches |
| `Motion.snap` | spring(0.28, 0.88) | chips, small swaps, counters |
| `Motion.move` | spring(0.38, 0.86) | the default: layout change, insert, remove, fold |
| `Motion.morph` | spring(0.46, 0.82) | shape changes: composer to pill, card to line, menu from its button |
| `Motion.settle` | spring(0.58, 0.90) | screen-size surfaces: drawer, sheet content, chat switch |
| `Motion.tick` | spring(0.32, 0.62) | the one bouncy spring: check, ring close |
| `Motion.hero` | spring(0.90, 0.80) | the launch mark, once per launch |
| `Motion.drag` | interactiveSpring(0.28, 0.86), release speed handed on | anything under a finger |
| `Motion.fadeFast / fade / fadeSlow` | 0.12 / 0.20 / 0.35 s ease-out (exits ease-in at 0.75x) | opacity, blur, colour |
| `Motion.stagger` | 0.035 s per item, at most 6 | groups |
| `Motion.rise` | 6 / 12 / 20 pt, scale from 0.98, blur from 6 (text) or 10 (cards) | entering |
| `Motion.pressScale` | 0.97 | pressed state |
| `Motion.orbit / pulse` | 1.6 s linear / 1.8 s ease-in-out | the two loop speeds |

**`MotionMode.swift`**: `@Environment(\.motionMode)` = `.full` or `.calm`, set once at the root from the
system's Reduce Motion (tests and the `-calm` launch argument can force it), and `\.surfaceMode` =
`.glass` or `.solid` from Reduce Transparency. Every token and transition asks the mode, so the quiet
version is built in, not bolted on.

**`Transitions.swift`** (each is a `Transition` with its calm version)

| Name | Full | Calm |
|---|---|---|
| `.rise` | opacity + 12 pt up + scale 0.98, `Motion.move` | fade 0.20 |
| `.riseBlur` | `.rise` + blur 10 to 0 (never on a row while the list scrolls) | fade 0.20 |
| `.fold` | height closes, content fades at 0.12, title carried by matched geometry | crossfade 0.20 |
| `.swap` | old content blurs out and new in inside a fixed frame, 0.20 | instant with a 0.12 fade |
| `.sweep` | a band of `Ink.inset` crosses the row in 0.35 s, then the row folds | fade 0.20 |
| `.fromSource(id)` | system zoom from the tapped element (`matchedTransitionSource` + `.navigationTransition(.zoom)`) | the system's own crossfade |
| `.edgePanel` | slides from its edge on `Motion.settle`, follows the finger | fade 0.20 |

**Micro-interaction library** (`Tethr/Motion/Components/`)

| Component | What it does | Replaces |
|---|---|---|
| `Pressable` (button style) | scale 0.97 on touch-down, optional haptic at commit | `PillStyle`'s press |
| `MorphButton` | one capsule: label, then progress, then a drawn check; width follows on `Motion.morph` | approve, send, connect, "Measure now" |
| `CheckDraw` | ring trims 0 to 1 in 0.28 s, tick in 0.18 s, lands on `Motion.tick`; plays once per state change, never on appear | `DoneLine`'s replaying spring |
| `ProgressRing` | fills per step on `Motion.move`, hands over to `CheckDraw` at 100% | checklist progress |
| `RollingNumber` | digits roll (`.contentTransition(.numericText(value:))`, `Motion.snap`) | badges, counts, scorecard figures |
| `StatusDot` | one shared pulse, only while visible | the `repeatForever` dots |
| `ActivityGlyph` | six small monochrome loops: thinking, reading, searching, writing, using a connection, waiting on you | the one generic orbit |
| `Staggered` | applies the stagger rule to a group | hand-typed delays |
| `Placeholder` | frost rows whose opacity breathes 0.5 to 0.8 (1.8 s); real content takes over with `.swap` | blank first loads |
| `BannerSlot` | a status banner slides in inside its card, the card's height follows | limit, sign-in and connection notices |
| `UndoRow` | a dismissed row becomes "Dismissed <name> · Undo" for 5 s, then folds | instant removal |
| `EdgeFade` | two small gradient overlays at the scroll edges | the full-scroll mask |

Loops (`ActivityGlyph`, `Orbit`, `Nebula`, `StatusDot`) are built on **Core Animation layers**, the one
place this plan leaves SwiftUI. They then run on the system's render server, so a busy main thread
(parsing an answer) cannot make them stutter, and they cost nothing per frame in our code. The nebula's
blurred arms are drawn once per size and appearance and then only rotated. Ambient loops ask for 60 Hz
(battery); everything that answers a touch or a state change asks for 120 Hz
(`CADisableMinimumFrameDurationOnPhone` goes into the Info.plist through `project.yml`).

**`Haptics.swift`** (replaces `Tethr/Support/Haptics.swift`): `enum Haptic { tap, select, commit, tick,
success, warn, failure, arrive }`, one player with prepared generators (prepared on touch-down, so the
tap lands with the animation), and `.haptic(_:trigger:)` for views. The map is the table in the vision.
`DecisionStore` (below) is the only caller for approve, answer and tick, which is what ends the double
haptics.

### 4.2 Screen by screen

Refs are the saved screen numbers; P = vision principle. "Interrupt" says what happens if you act
mid-animation.

**Launch and Connect**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| App opens | Launch ground is the app ground (no step). The nebula settles from a slow turn; "tethr" rises under it | `Motion.hero`, wordmark `.rise` 120 ms later | A tap skips to the end state | 05, 19 · P1, P4 |
| Server answers | The mark travels to its place as the chat's avatar (signature moment 1) | `Motion.settle` | Follows a tab change without a jump | 05, 01 · P2 |
| Connect: field focus, Connect tapped | Fields lift with the keyboard; the button is a `MorphButton` (label, progress, check) | `Motion.move`, `Motion.morph` | Editing a field cancels the attempt | 19, 20 · P2, P7 |
| Connect fails | A `BannerSlot` slides in above the button; failure haptic | `Motion.move` | Typing folds it away | 07 · P1 |

**Tabs and badges**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| Tab tapped | System tab bar (unchanged); selection haptic; the new tab's content `.rise`s 6 pt only on first show | `Motion.snap` | Next tap wins | 23 · P7 |
| Needs-you count changes | Badge digits roll | `Motion.snap` | Latest value wins | 12 · P1 |

**Chat**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| Typing starts | Send button fades up inside the composer; composer height follows the text | `Motion.snap`, `Motion.move` | Follows each keystroke | 25 · P2 |
| Send | The text lifts out of the composer and lands as your bubble (same object); the send button becomes the working pill (signature moment 2); light haptic | `Motion.morph` | You can type the next message at once; it joins the queue tray | 10, 15, 27 · P2, P7 |
| Turn works | `ActivityGlyph` changes with the kind of step; the label swaps with `.swap`; step count rolls; Stop sits where Send was | glyph change 0.20 fade, `Motion.snap` | Stop is live from the first frame | 03, 04, 26 · P1, P4 |
| Steps opened | The pill grows into the step list in place; done steps struck, current one marked | `Motion.morph`, rows staggered | Closing mid-open reverses from where it is | 02, 26, 24 · P2, P5 |
| Answer streams | Word-by-word reveal (signature moment 3). The transcript stays pinned to the bottom unless you scrolled up; then a "Latest" pill rises | reveal per frame; pill `.rise` | Scrolling up at any time releases the pin, no fight | 15, 14 · P6 |
| Turn ends | The working pill returns to a send button; a one-line steps summary fades in under the answer | `Motion.morph`, `Motion.fade` | - | 14 · P2 |
| Cards arrive | After the last word: cards `.riseBlur` in, leader first; soft haptic once if one needs you | `Motion.move`, 60 ms apart | A tap on a half-arrived card works | 15, 21 · P5 |
| Approve or reject | Signature moment 4: the button draws a check, the card folds to its decided line | below | Second tap ignored (one decision) | 07, 08, 13 · P2, P4 |
| Risky approve | The card's footer turns into the second question (same card); warning haptic | `Motion.morph` | "Cancel" reverses | 07 · P2 |
| Choice tapped (question) | The outline moves to the chosen option; others dim; then the card folds to "You chose ..." | `Motion.snap`, then `.fold` | Tap another before it folds: the outline moves | 20, 16 · P2 |
| Checklist tick | Tick draws, the line strikes through, the ring fills one step, the count rolls; last tick closes the ring and folds the card | `Motion.tick`, `Motion.move` | Untick reverses; a failed save rolls back with a failure haptic | 08, 12, 24 · P4 |
| Card dismissed ("Not now", X) | `.sweep`, then an `UndoRow` for 5 s | 0.35 s + `Motion.move` | Undo restores in place | 13 · P1 |
| Limit, sign-in or connection notice | `BannerSlot` inside the turn's card; its button is a `MorphButton` | `Motion.move` | - | 07 · P2 |
| File chip tapped | The file opens from the chip (`.fromSource`) | system zoom | Drag down returns it to the chip | 01, 28 · P2 |
| Chats drawer | `.edgePanel` from the left, follows the finger; rows staggered once | `Motion.settle`, `Motion.drag` | Grab it mid-flight | 02 · P7 |
| Chat switched | The old transcript fades back 0.12 s while the new one rises 12 pt; the header title `.swap`s; the avatar morphs between nebula and agent icon | `Motion.settle` | Switching again mid-way retargets | 14 · P2 |
| Message waits in the queue | It sits in a tray above the composer; when its turn starts it travels into the transcript | `Motion.morph` | Edit or cancel while it waits | 25 · P2 |

**Needs you**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| Page shown | Groups arrive leader first | stagger rule | - | 12 · P5 |
| An item is decided (here or in chat) | Check draws, the row strikes, then leaves; the group count and the tab badge roll down | `Motion.tick`, 0.35 s hold, `.fold` | Deciding the next one doesn't wait | 12, 08 · P4 |
| Last item cleared | Signature moment 5: the list resolves to "Nothing needs you" | below | - | 12 · P1 |
| New item arrives while open | It `.rise`s into its group; soft haptic once | `Motion.move` | - | P1 |
| Dismiss | `.sweep` + `UndoRow` | as chat | Undo | 13 |

**Team and the agent sheet**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| Page shown | Rows staggered; working agents carry an `ActivityGlyph`, others a `StatusDot` | stagger rule | - | 23, 03 · P1 |
| Agent's state changes | Its dot or glyph `.swap`s; the sub-line text swaps with it | `Motion.fade` | - | 04, 07 · P1 |
| Row tapped | The sheet opens from the row's icon (`.fromSource`); title 24 light, grouped rows | system zoom | Drag down returns to the row | 01, 16, 22 · P2 |
| Pause or resume | The switch is the interaction; status pill changes in place; one selection haptic | `Motion.press`, `.swap` | Flip back at once | 22, 07 · P7 |
| "Open chat" | Sheet returns to the row, then the tab changes (no boolean race: one `AppModel.chatRequest`, applied on the sheet's dismissal) | `Motion.settle` | - | P8 |

**Analytics**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| Page shown | Tiles staggered; each figure rolls from its last seen value; each meter fills from the baseline; the trend line draws left to right once | `Motion.snap`, `Motion.move`, line 0.60 s ease-out | Scrolling doesn't restart them | 06, 18 · P5 |
| Value updates | Only that figure rolls and its meter moves | `Motion.snap` | - | 11 · P1 |
| Trend touched | A value tag follows the finger along the line; selection haptic per point | `Motion.drag` | - | 11 · P7 |

**Drive, More, Memory, Settings, Notifications**

| Trigger | What moves | Timing | Interrupt | Refs, P |
|---|---|---|---|---|
| Folder opened | System push (unchanged) | system | system | P8 |
| File opened | Opens from its row (`.fromSource`); content `.swap`s over a `Placeholder` | system zoom, 0.20 | Drag down | 28 · P2 |
| First load of any list | `Placeholder` rows, then content | 0.20 `.swap` | - | 07 · P1 |
| Appearance changed (Auto, Day, Night) | The segmented outline slides; colours crossfade | `Motion.snap`, 0.35 | - | 16, 20 · P3 |
| Note pinned or retired | Row moves to its new group in place; retire uses `.sweep` + `UndoRow` | `Motion.move` | Undo | 12, 13 · P2 |
| Bell tapped | The sheet opens from the bell; rows staggered; a row you open travels to its card (tab change + scroll + a brief mark on the card) | `.fromSource`, `Motion.settle` | - | 01, 17 · P2 |
| App goes to background | Privacy cover fades over 0.12 s and follows the in-app Day or Night | `Motion.fadeFast` | - | P8 |

**Layout changes this needs (the only ones; each exists because a motion requires it):**
1. The composer becomes one floating glass capsule that holds the send button, so the send-to-working
   morph has one shape to live in.
2. The working pill moves from the foot of the turn into the composer's capsule while a turn runs.
3. Decided cards and their done lines share a title position, so the fold has something to carry.
4. Needs-you rows and dismissed cards gain the undo row.
5. Team rows expose their icon as the sheet's source.
6. Navigation bar titles go from 32 to 30 (your answer).

### 4.3 Signature moments (five)

1. **The mark wakes.** Launch: the nebula eases out of a slow turn and settles; when the server answers
   it travels to become the chat's avatar. One mark, start to finish. `Motion.hero`, then
   `Motion.settle`. Calm: a 0.20 s crossfade. (05, 04, 19 · P2, P4)
2. **Send to think.** The words lift out of the composer and land as your message; the send button
   closes into the working pill with the glyph for what tethr is doing; Stop is already there.
   `Motion.morph` throughout, light haptic at lift-off. Calm: the bubble fades in, the button swaps.
   (10, 15, 27, 03 · P2, P7)
3. **The answer arrives.** Words appear at speaking pace out of a soft blur, never moving what you've
   read; when the last word lands, the cards rise in order. Ported from the web's own pacing
   (`paperclip/ui/src/lib/tethr-stream.ts`: lag 0.7 s, finish 0.35 s, floor 40 characters a second,
   smoothing 0.3 s). Calm: sentences fade in whole. (15, 14 · P5, P6)
4. **Decide.** Approve: the button narrows to a circle, the ring draws, the tick lands with the one
   bounce and a rigid haptic; the card folds into its one-line record with the title carried across.
   Total 0.75 s, and the next card is tappable throughout. Calm: crossfade to the record. (07, 08, 13 ·
   P2, P4)
5. **All clear.** In Needs you, the last row ticks, strikes and leaves; the count rolls to nothing; the
   empty state rises with a single drawn check. The badge on the tab rolls away at the same moment.
   Calm: fades. (12, 08 · P1, P4)

One time-boxed experiment (half a day, Phase 3): the liquid edge when the send button and pill join
(reference 10). It ships only if it holds the frame budget on the oldest test phone; otherwise the plain
shape morph stays. Nothing else depends on it.

### 4.4 Architecture

**Reused as it is:** `Tethr/API/{Backend,LiveBackend,DemoBackend,DemoSeed,Models}.swift`,
`Tethr/Support/Format.swift`, `AppModel` (phase, appearance, `chatRequest`), the privacy shield, link
confirmation, `VisibleText.reveal`, all 23 unit tests and the UI test.

**New or rewritten:**

```
Tethr/Design/
  Tokens.swift          replaces Theme.swift: Ink, Typo, Radius, Space, IconSize, Hairline.
                        The only file that may build a Color or a Font.
  Surfaces.swift        Frost, Glass, Inset, with solid versions for Reduce Transparency
  Components.swift      kept, trimmed to brand pieces (PageTitle, MonoTag, pills)
Tethr/Motion/
  Motion.swift  MotionMode.swift  Transitions.swift  Haptics.swift
  Components/   Pressable, MorphButton, CheckDraw, ProgressRing, RollingNumber, StatusDot,
                Staggered, Placeholder, BannerSlot, UndoRow, EdgeFade
  Loops/        LoopLayerView (Core Animation host), ActivityGlyph, Orbit, Nebula
  Reveal/       StreamPacer (port of tethr-stream.ts), WordRevealRenderer (TextRenderer),
                StreamingText
Tethr/Markdown/
  MarkdownBlocks.swift  incremental parser: blocks keep stable ids, only the open block re-parses,
                        parsed off the main thread, cached by content
  MarkdownView.swift    one view per block; settled blocks never redraw
Tethr/Features/Chat/
  ChatStore.swift       rewritten: holds [RunModel], applies diffs, owns the poller
  RunModel.swift        one @Observable per turn; a row observes only its own turn
  ThreadDiff.swift      pure: old runs + new payload -> the smallest set of changes
  Poller.swift          one loop with a request token; a stale answer is dropped
  DecisionStore.swift   one state machine per card: idle -> sending -> done | failed (rolls back);
                        the only place optimistic state and decision haptics live
  ChatScreen, Transcript, Composer, TurnRow, WorkingPill, StepList (split out of ChatView/TurnViews)
  Cards/                Approval, Question, Checklist, Connection, Report, DecidedLine
docs/design/            TETHR_VISION.md, brand-lock.json, pixlpin-reference/, reviews/phase-N/
scripts/                brand-lint.sh, motion-lint.sh, capture.sh
```

**State management:** stays on Observation (`@Observable`), no new dependency, all stores `@MainActor`.
The one structural change is that a turn is its own observable object, so an update to the running turn
redraws one row instead of the whole transcript. Views take a `RunModel` and plain closures, never the
store. Strict concurrency checking is switched on as warnings in Phase 0 and cleaned up as files are
touched; a move to Swift 6 mode is not in this plan.

**Why iOS 18 matters here:** `TextRenderer` (the word reveal), zoom transitions from a source element
(row to sheet across presentations, which matched geometry cannot do), `onScrollGeometryChange` and
`ScrollPosition` (pin-to-bottom without fighting the finger). All confirmed present in the installed SDK.

### 4.5 Phases

Effort is in focused build days. Each phase ends with a review gate (section 5) and a local commit.

**Phase 0: Foundation (4 days)**
- Save the references and write `screens.md` and `TETHR_VISION.md` exactly as above; add the "re-read
  the vision" rule to the repo's `CLAUDE.md`.
- `Tokens.swift` and `brand-lock.json` from the locked values; assets fixed to match; `project.yml` to
  iOS 18.0 and the 120 Hz key. Items B1 to B19 applied only as you answer them.
- `Tethr/Motion/` in full: tokens, modes, transitions, haptics, the component library, loops on Core
  Animation.
- Lints wired into the build; snapshot and performance harness; "before" captures of every screen.
- A debug-only Motion Gallery screen (launch argument `-gallery`) showing every token, transition and
  component, with a speed control (1x, 0.25x) for review.
- **Done when:** the build fails on a planted off-token colour, font and curve; every existing screen
  compiles against `Tokens.swift` with no visual change except your four decisions (snapshot diff shows
  only those); the gallery plays every component in full and calm modes; 23 + 1 existing tests pass.

**Phase 1: Core flows, chat and Needs you (8 days)**
- Chat pipeline: `RunModel`, `ThreadDiff`, `Poller`, `DecisionStore`, `MarkdownBlocks`, with unit tests
  written first from the behaviours the current tests and `docs/AUDIT.md` lock.
- Transcript, composer, queue tray, working pill, step list, cards, drawer, chat switch, per the spec
  (plain versions of the signature moments: the morphs work, the polish comes in Phase 3).
- Needs you with self-resolving rows, undo, rolling counts.
- **Done when:** a 2-minute demo stream redraws only the running row (checked with the SwiftUI
  instrument); scrolling the transcript during a stream stays under the hitch limit on a real phone;
  every chat row in the spec table behaves as written, including its interrupt case; approve, answer
  and tick fire exactly one haptic; UI tests for send, stream, approve, question, checklist, dismiss
  and undo pass on iOS 18.3 and 26.3.

**Phase 2: Core flows, the other screens (4 days)**
- Launch and Connect, tabs and badges, Team and the agent sheet, Analytics, Drive, More, Memory,
  Settings, notifications, the privacy cover.
- **Done when:** every row of the remaining spec tables behaves as written; no screen types its own
  curve, colour or font (lints clean); snapshots recorded for every screen in Day and Night at four
  text sizes.

**Phase 3: Signature moments (5 days)**
- The five moments to full quality, each with its calm version; the liquid-edge experiment (half a day,
  kept or dropped by the frame budget).
- **Done when:** each moment matches its description at 1x and holds up frame by frame at 0.25x beside
  its saved references; each passes the hitch limit on a real ProMotion phone; each can be interrupted
  at 30% and 70% without a jump; you sign off each one from the captures.

**Phase 4: Polish and sign-off (4 days)**
- Accessibility pass, the device matrix, performance sign-off, copy and VoiceOver wording, remaining
  B-items, README and `CLAUDE.md` updated, release checklist.
- **Done when:** everything in "Release readiness" (section 5) is true.

Total: about 25 build days. Phases 1 and 3 are where a real phone is needed for the frame checks.

### 4.6 Risks

| Risk | What I do about it |
|---|---|
| The per-word blur costs too much on long answers | Only the last one or two blocks are drawn with the effect; settled text is plain. If the oldest test phone goes over the hitch limit, the blur is dropped and the fade stays |
| iOS 18 and iOS 26 draw the system bars differently (26 has its own glass tab bar) | Every screen is snapshotted and UI-tested on both; tethr's floating composer is laid out against the safe area, not the bar |
| Rewriting the chat store breaks rules the audit fixed (late launches, tick rollback, fresh state per chat) | Those rules become tests before the rewrite starts |
| Polling every 500 ms limits how live it feels | The pacer hides it (it is what the web does); a streaming endpoint is a server change and is out of scope |
| Motion pushes layout further than intended | The six layout changes above are the whole list; anything else comes to you first |
| Simulator numbers flatter the app | Frame checks count only from a real phone, Release build |
| Snapshots flicker between OS versions | Baselines per OS, 1% tolerance, animations pinned to a fixed progress |
| 120 Hz loops drain battery | Ambient loops ask for 60 Hz and stop when off screen or in the background |

### 4.7 Open questions

**Brand items found in the prototype, waiting on you.** Your rule was to list and ask, so none of these
is locked. Each has what I'd propose. Answer "all as proposed" or name the numbers to change.

| # | What disagrees or appears once | Proposed |
|---|---|---|
| B1 | The AccentColor asset (#0B0A09 / #E9E7E3) is not the tint the app uses (`Ink.text`, #161412 / #EEE9E2) | Asset takes `Ink.text`'s values |
| B2 | `Ink.page` (#E9E7E3 / #0B0A09) is defined and used nowhere | Remove it |
| B3 | Night: `text` #EEE9E2 and `primary` #ECE6DC are nearly the same | Keep both (ink and filled button are two roles, as on the web) |
| B4 | Day: `onPrimary` #F4F2EE and `card` #F4F3F0 are nearly the same | Keep both, same reason |
| B5 | Badge colours are typed as hex in `TethrApp.swift` (same values as primary and onPrimary) | Point them at the tokens; no visible change |
| B6 | Eyebrow letter-spacing is 1.1 in places, 1.0 in others, none in others | 1.0 everywhere |
| B7 | Title letter-spacing: -0.6 at 30, -1 at 40, none in navigation bars | -2% of the size at every title size |
| B8 | Hairlines: the system divider in places, a 1 pt rectangle in others | One hairline: one pixel, `Ink.rim` |
| B9 | Sheet backgrounds: thin material in some, solid `Ink.card` in others | Glass for sheets that float over content (drawer, bell); solid for reading sheets (agent, file) |
| B10 | Corner radii in use: 8, 10, 12, 14, 16, 18, 22, 24, and one non-continuous 12 | A four-step scale: 8 (wells), 12 (rows, chips), 16 (cards), 22 (sheets, composer), all continuous |
| B11 | About 20 fixed icon sizes; three are on text (badge 10 semibold, initials 12 and 10); close icon 12 vs 11 | Icons on a four-step scale (11, 13, 16, 20); initials use the caption style; the one semibold becomes medium |
| B12 | Markdown's top heading uses a size used nowhere else (20 medium) | Keep it, named `Typo.heading` |
| B13 | Connect's user and password fields are unstyled (17) while other fields are 15 | 15, like the rest |
| B14 | One-off values: card shadow black at 10%, `Ink.card` at 78%, chart fill `Ink.text` at 12% to 0 | Keep the values, name them (`Ink.shadow`, `Ink.cardVeil`, `Ink.chartFill`) |
| B15 | System red shows on destructive swipe buttons and dialogs | Our own views use `Ink.bad`; system dialogs keep the system's |
| B16 | `Ink.idle` (a status colour) is used as a swipe button's fill | Use `Ink.text2` |
| B17 | The nebula draws in `Ink.primary`, the orbit in `Ink.text` | Both `Ink.text` |
| B18 | `PillStyle.danger` and `Tone.changes` are defined and unused | Keep `Tone.changes` (the server sends it); remove `PillStyle.danger` |
| B19 | The privacy cover may follow the system's Day or Night, not the app's choice | Follow the app's choice |

**Other questions**

1. **Which iPhone do I measure on?** The 120 fps checks need a real ProMotion phone connected to this
   Mac (yours), and ideally an older 60 Hz one. Without a phone I can only report simulator numbers,
   which don't count.
2. **Snapshot tests:** keep the repo at zero outside code with a small in-house helper (about 150
   lines, my recommendation), or allow one test-only package (pointfreeco/swift-snapshot-testing)?
3. **Ambient loops at 60 Hz** (nebula, orbit, status pulse) to save battery, with 120 Hz for everything
   that answers you. My recommendation; say if you want loops at 120 too.
4. **What does "release" mean here:** installed on your phone from Xcode (local, my assumption), or
   TestFlight (needs an Apple developer team and sends builds to Apple)?
5. **OpenRouter:** unused so far and not needed. Do you want it for anything (for example a second
   opinion on captures at review gates)? If so I need the key set in the environment; the $5 cap and
   the stop at $4.50 stand.
6. **A streaming endpoint on the server** would make the first word arrive sooner than polling allows.
   It is a change to tethr itself, so it is out of this plan unless you ask.

---

## 5. Testing and QA

**Brand lock (fails the build)**
- `scripts/brand-lint.sh`, run as a build step from `project.yml`: outside `Tethr/Design/Tokens.swift`
  and `Surfaces.swift` it rejects any colour literal or system colour (`Color(red:`, `Color(hex`,
  `UIColor(`, `.red`, `.blue` and so on), any one-off alpha on a token (`Ink.x.opacity(`), any font not
  from `Typo` (`.system(size:`, `Font.custom`, raw text styles) and any bundled font file. It prints
  file and line.
- `scripts/motion-lint.sh`, same step: outside `Tethr/Motion/` it rejects typed curves and durations
  (`.spring(`, `.easeOut(`, `.linear(`), UI sequenced by `Task.sleep` or `asyncAfter` in view files, and
  haptic generators.
- `TethrTests/BrandLockTests.swift`: every token in Day, Night and Increase Contrast equals
  `docs/design/brand-lock.json`; the asset colours equal the tokens; the app bundle holds no font files.
- `TethrTests/ContrastTests.swift`: every text token on every surface it sits on meets 4.5 to 1 (3 to 1
  for the title sizes), computed from the tokens, in Day, Night and Increase Contrast.

**Unit tests** (`TethrTests/`): `StreamPacerTests` (ported case for case from the web's
`tethr-stream.test.ts`), `ThreadDiffTests` (rows keep identity; only changed fields change; a stale
poll is dropped), `DecisionStoreTests` (every path, rollback, exactly one haptic per action through a
fake player), `MarkdownBlocksTests` (incremental result equals a full parse; stable ids; hostile input
caps), `MotionModeTests` (every transition and token has a calm version), `HapticsTests`, and the 23
existing tests unchanged.

**Snapshot tests** (`TethrTests/Snapshots/`): every screen and every card state, in Day and Night, at
four text sizes (small, default, xxxLarge, accessibility 3), on the smallest and the largest phone
(iPhone SE 3rd generation and iPhone 17 Pro Max), plus Increase Contrast and Reduce Transparency for
the surfaces. Animated components are snapshotted at fixed points (0%, 50%, 100%), which is why every
custom animation is drivable by a progress value. Baselines are recorded per OS.

**UI tests** (`TethrUITests/`, demo backend): launch to ready chat; send, stream, cards; approve;
risky approve asks twice; question by choice; checklist to done and rollback on failure; dismiss and
undo; Needs you clears and the badge counts down; drawer and chat switch; queue, edit and cancel; team,
agent sheet, pause, open chat; analytics; Drive file; notifications to card; Connect success and
failure; appearance switch; privacy cover. Interruption cases: double-tap approve makes one decision;
tap during a transition; sheet dragged down mid-open; background and return mid-stream; a second chat
switch mid-switch. Each screen also runs the system's accessibility audit.

**Motion QA (Instruments)**
- On a real phone, Release build, with the Animation Hitches and SwiftUI instruments: every measured
  flow (transcript scroll during a stream, send, approve, drawer, chat switch, row to sheet, tab
  change, each signature moment) must show a **hitch time ratio under 5 ms per second** (Apple's "good"
  band) and **no single hitch over 33 ms**. On ProMotion, transitions must average **110 fps or more**.
  A flow that fails does not ship in that form.
- Automated guard in `TethrUITests/PerformanceTests.swift`: `XCTHitchMetric` and `XCTOSSignpostMetric`
  (scrolling, custom navigation transitions) with baselines set on the phone, plus CPU and memory over
  a 2-minute stream (no growth).
- Interruptibility checklist per animation: start it, reverse it at 30% and at 70%, no jump and no
  stuck state. Driven from the Motion Gallery at 0.25x.

**Accessibility**
- Reduce Motion: every row of the spec has its calm version; checked by snapshots in calm mode, UI
  tests launched with `-calm`, and by hand with the real setting.
- Reduce Transparency: every glass surface has its solid version (snapshots).
- VoiceOver: every custom control has a label, value and traits; loops are hidden and their state is
  spoken as words; a finished answer and an arriving card are announced once; streaming text is not
  read word by word; focus never jumps because something animated.
- Dynamic Type to the largest accessibility size: nothing truncates an approval body; layouts reflow.
- Contrast: the automated check above, plus Increase Contrast snapshots.

**Device matrix**
| Device | OS | For |
|---|---|---|
| Your iPhone (ProMotion), real | its current iOS | all frame-rate sign-off |
| An older 60 Hz iPhone, real, if you have one | iOS 18 | the frame budget's worst case |
| iPhone SE (3rd generation), simulator | 18.3 | smallest screen, home button |
| iPhone 16e, simulator | 18.3 | 60 Hz, notch |
| iPhone 17 Pro, simulator | 26.3 | default |
| iPhone 17 Pro Max, iPhone Air, simulator | 26.3 | largest and thinnest layouts |

**Review gates (end of every phase)**
1. Re-read `TETHR_VISION.md`.
2. `scripts/capture.sh` records each changed flow from the simulator at 1x and 0.25x, in Day and Night,
   full and calm, into `docs/design/reviews/phase-N/`.
3. `review.md` in that folder sets each capture beside the saved references it cites (never live
   Pixlpin) and the principles it claims, with pass or the gap.
4. Any conflict with the vision is listed for you; the vision is not edited.
5. You look at the captures and say go, or what to change.

**Release readiness**
- Zero warnings; both lints clean; all unit, snapshot and UI tests pass on iOS 18.3 and 26.3.
- Hitch limits met on a real phone for every measured flow.
- The accessibility audit passes on every screen; the calm and solid versions are complete.
- Cold launch shows the first frame in under 400 ms and a usable chat in under 1.5 s (demo data).
- No network request to anything but the configured tethr address; no new dependency in the app.
- The five signature moments signed off by you.
- README and `CLAUDE.md` describe the token file, the motion system and the lints.
- Committed locally, never pushed. The version stays 1.02 unless you say otherwise.

---

## Verification (how the whole thing is checked end to end)

```bash
cd ~/git/tethr-ios && xcodegen && xcodebuild -scheme Tethr -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
```
The build itself runs both lints. Then `xcodebuild test` on the iPhone 17 Pro (26.3) and iPhone SE
(18.3) simulators for unit, snapshot and UI tests; the app is launched with `-demo` (and `-gallery`,
`-calm`) through the simulator tools and driven by hand for each spec row; captures are recorded with
`scripts/capture.sh`; frame checks run from Xcode's Instruments on your phone. Nothing in this plan
touches your live tethr: the app runs on its demo backend throughout.

---

## Appendix A: Pixlpin reference capture (collection "Tethr Inspo Screens", 28 items)

Source: `https://pixlpin.com/account/collections/01M8VRXZX3EQZ7TJ7S4TEZ4428` (private; read in the
signed-in browser pane on 2026-12-02).

### Designs (15; 14 videos, 1 still)

| # | Title, by | Length | Media (full) | Poster |
|---|---|---|---|---|
| 01 | Interactive Spring Pull-Down Menu Component, joshpuckett (x.com/joshpuckett) | 19s, 1724×1332 | https://pixlpin.com/media/designs/01M4ZEC8Y62B6D7S5JZWJQCDVY/mp4-64eb75e7.mp4 | https://pixlpin.com/media/designs/01M4ZEC8Y62B6D7S5JZWJQCDVY/postermd-7d42750a.webp |
| 02 | Nested Submenu Dropdown Animation, Yanis Lebzar (x.com/dev_ya) | 10s, 1618×1400 | https://pixlpin.com/media/designs/01M4YR3ZJ7AHNNMTN0Y5ZMSDH4/mp4-b8668cce.mp4 | https://pixlpin.com/media/designs/01M4YR3ZJ7AHNNMTN0Y5ZMSDH4/postermd-33f41637.webp |
| 03 | AI Agent Animated Loading State Indicators, Ben Louis (x.com/BenLouisX) | 34s, 1200×1500 | https://pixlpin.com/media/designs/01M8HB468NEZQ0WE46QBPYB27A/mp4-2e9a62ef.mp4 | https://pixlpin.com/media/designs/01M8HB468NEZQ0WE46QBPYB27A/postermd-656166b1.webp |
| 04 | Thinking Orbs with Cursor Gravity, Jakub Antalik (x.com/jakubantalik) | 15s, 1700×1280 | https://pixlpin.com/media/designs/01M4WX8VMRRZNN2K624T1GCA6G/mp4-8c356c91.mp4 | https://pixlpin.com/media/designs/01M4WX8VMRRZNN2K624T1GCA6G/postermd-5240267c.webp |
| 05 | Another AI Thing Brand Identity Animation, Ali (x.com/HeyAliux) | 6s, 1600×1200 | https://pixlpin.com/media/designs/01M4YR5VFZNA74WW33A76D41FB/mp4-55870d14.mp4 | https://pixlpin.com/media/designs/01M4YR5VFZNA74WW33A76D41FB/postermd-837e83a4.webp |
| 06 | Interactive Design System Foundations Bento Grid, Marina Budarina (x.com/marina_uiux) | 8s, 2996×1884 | https://pixlpin.com/media/designs/01M50N5JYH25S6J7A9VGBW1CCY/mp4-7630b1bf.mp4 | https://pixlpin.com/media/designs/01M50N5JYH25S6J7A9VGBW1CCY/postermd-650f8e72.webp |
| 07 | Interactive Settings Card State Machine Animation, Jakub Krehel (x.com/jakubkrehel) | 6s, 2624×1640 | https://pixlpin.com/media/designs/01M4WHSXZ1DJTR7DCPPC2BDGZ9/mp4-7b33b267.mp4 | https://pixlpin.com/media/designs/01M4WHSXZ1DJTR7DCPPC2BDGZ9/postermd-5b229ca7.webp |
| 08 | Project card component, Flo (x.com/flohoeller) | 17s, 1080×666 | https://pixlpin.com/media/designs/01M4V8M7FYAM4BY6VYZNN05F5D/mp4-b840d7ea.mp4 | https://pixlpin.com/media/designs/01M4V8M7FYAM4BY6VYZNN05F5D/postermd-4c9e92d3.webp |
| 09 | Workflow Automation Node Cards (still), Michael Nowak (x.com/mnowakdesign) | still, 1600×1600 | https://pixlpin.com/media/designs/01M4YBSJ4SDXTFR4MRE3XD5XP9/imagemd-0769ca55.webp | same |
| 10 | Liquid Search Bar Interaction Concept, Soybean° (x.com/soybonjour) | 13s, 1746×1200 | https://pixlpin.com/media/designs/01M70DGN90M3CXTDVERB7VH118/mp4-adf8c91e.mp4 | https://pixlpin.com/media/designs/01M70DGN90M3CXTDVERB7VH118/postermd-cd207460.webp |
| 11 | Interactive Adaptive Range Slider Micro-interaction, Zée (x.com/bossadizenith) | 19s, 1920×1080 | https://pixlpin.com/media/designs/01M4Z1R1FM7DZW1JTMN6D59XH1/mp4-3ae47d3c.mp4 | https://pixlpin.com/media/designs/01M4Z1R1FM7DZW1JTMN6D59XH1/postermd-dce66611.webp |
| 12 | Todos that tick themselves away, peter (x.com/peterdev934) | 15s, 720×720 | https://pixlpin.com/media/designs/01M4QE3HP7MPQVAGC3FBQ49Y6D/mp4-d61abd4f.mp4 | https://pixlpin.com/media/designs/01M4QE3HP7MPQVAGC3FBQ49Y6D/postermd-0b2a2057.webp |
| 13 | File List Row Delete and Undo Interaction, Adi (x.com/adityasur11) | 11s, 1080×1080 | https://pixlpin.com/media/designs/01M8VMJJ9Q4BNXB6KT69BEZ314/mp4-b4f00cc2.mp4 | https://pixlpin.com/media/designs/01M8VMJJ9Q4BNXB6KT69BEZ314/postermd-d18e7180.webp |
| 14 | Dark Mode Command Palette with AI Assistant, salt (x.com/saltjsx) | 11s, 1260×1298 | https://pixlpin.com/media/designs/01M4X30F8TAC1K6CWHHPRZY18K/mp4-6b55622e.mp4 | https://pixlpin.com/media/designs/01M4X30F8TAC1K6CWHHPRZY18K/postermd-87d89ff0.webp |
| 15 | AI Workspace Assistant UI and Interaction Flow, Amn (x.com/amnxnet) | 26s, 720×720 | https://pixlpin.com/media/designs/01M4Z12JR5BRY5NHAVXRSVYM2C/mp4-670989cf.mp4 | https://pixlpin.com/media/designs/01M4Z12JR5BRY5NHAVXRSVYM2C/postermd-c4da3302.webp |

Design pages: `https://pixlpin.com/d/<slug>` with slugs, in order: interactive-spring-pull-down-menu-component,
nested-submenu-dropdown-animation, ai-agent-animated-loading-state-indicators, thinking-orbs-with-cursor-gravity,
another-ai-thing-brand-identity-animation, interactive-design-system-foundations-bento-grid,
interactive-settings-card-state-machine-animation, project-card-component, workflow-automation-node-cards,
liquid-search-bar-interaction-concept, interactive-adaptive-range-slider-micro-interaction,
todos-that-tick-themselves-away, file-list-row-delete-and-undo-interaction,
dark-mode-command-palette-with-ai-assistant, ai-workspace-assistant-ui-and-interaction-flow.

### App screens (13; iPhone stills, 480×1079)

| # | App, screen | Page | Image |
|---|---|---|---|
| 16 | Notion, "Layout" sheet | https://pixlpin.com/apps/notion-rvpf?screen=01M62HF1N7X3NC1CYSMTFHWQ57 | https://pixlpin.com/media/apps/01M623X8B3RKJMDRNDAR40QF5B/pp7a10kftrpa83yazn-sm-c8b27c61.webp |
| 17 | Notion, "Discussion" sheet | https://pixlpin.com/apps/notion-rvpf?screen=01M62HF1N7X3NC1CYSMTFHWQ3D | https://pixlpin.com/media/apps/01M623X8B3RKJMDRNDAR40QF5B/pp3016xrfzxmhqkgdv-sm-4c0f894c.webp |
| 18 | Public, "Deposit initiated" | https://pixlpin.com/apps/public-k29r?screen=01M4Z1X3KKEYZKVXHNQMRZQ2AA | https://pixlpin.com/media/apps/01M4Y9Y7K85RH7JP3FCNWA4E9S/pprkfkt2r188d0vqft-sm-9ac52c19.webp |
| 19 | Public, "Start in seconds" | https://pixlpin.com/apps/public-k29r?screen=01M4Z1X3KKEYZKVXHNQMRZQ29R | https://pixlpin.com/media/apps/01M4Y9Y7K85RH7JP3FCNWA4E9S/ppwn5wz7ks928cv28k-sm-76bf06e9.webp |
| 20 | Public, "Choose your brokerage account type" | https://pixlpin.com/apps/public-k29r?screen=01M4Z1X3KKEYZKVXHNQMRZQ29H | https://pixlpin.com/media/apps/01M4Y9Y7K85RH7JP3FCNWA4E9S/ppzzp8nxbw0nrxgz1m-sm-562b1a8d.webp |
| 21 | Cursor, task detail | https://pixlpin.com/apps/cursor-79af?screen=01M89K5XPFJ0YYFV0JQ3C6SQ2M | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/ppghj0hxvn86qej6vn-sm-c5498b4f.webp |
| 22 | Cursor, "MCP Servers" sheet | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RCZ | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/ppev5hpfyrzwb3zmh7-sm-68fee3a0.webp |
| 23 | Cursor, "All Agents" | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RCV | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/ppndzbbqw1mstv60rh-sm-ac9add89.webp |
| 24 | Cursor, "Plan" sheet | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RCM | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/pp2kbhxpgh59ptpt9c-sm-025ee854.webp |
| 25 | Cursor, composer over "Workspaces" | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RC9 | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/ppqgyeyb3378mjnq8h-sm-c95353e6.webp |
| 26 | Cursor, a running task | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RBT | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/ppv00gd1ff76kxrmt1-sm-bfe581c4.webp |
| 27 | Cursor, a task just sent | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RBQ | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/pp5v4z84k3680b9a4r-sm-7133c85c.webp |
| 28 | Cursor, in-app browser sheet | https://pixlpin.com/apps/cursor-79af?screen=01M89JS3WDEZFB6CX62W5B6RBF | https://pixlpin.com/media/apps/01M89H70P647606RQ0B4K4YES4/pp1y7rh23tb5agn8z7-sm-a2d08e27.webp |
