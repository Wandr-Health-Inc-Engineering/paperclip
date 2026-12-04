# Phases 1 to 3 review: core flows, the other screens, signature moments

Date: 2026-12-03. Vision re-read at this gate (`docs/design/TETHR_VISION.md`).

Captures: `after/` (every tab and Connect, Day and Night; iPhone 16 Pro on iOS 18.3 at the default
and the largest text size; iPhone 16e on iOS 26.3), from `scripts/capture.sh`. Motion: `motion/`,
strips cut from screen recordings of the UI tests on iOS 18.3 (read each left to right, top to
bottom; 2 to 4 frames a second). Nothing ran against a live tethr: the demo backend only.

## What changed, by screen

| Screen | What you see now | Refs, principles |
|---|---|---|
| Launch | The mark settles in out of a soft blur and "tethr" rises under it; when tethr answers, the mark travels up into the chat's avatar (`motion/mark-wakes.png`) | 05, 19 · P2, P4 |
| Chat, sending | Your message rises into the chat; the message box says what tethr is doing ("Looking up Sam's address…"), how long and how many steps, and Send becomes Stop (`motion/send-to-think.png`) | 10, 15, 26, 27 · P1, P2, P7 |
| Chat, the answer | Word by word, trailing the stream; what you've read never moves; when the last word lands, the cards rise in | 15 · P5, P6 |
| Cards | Approve narrows to a drawn check and folds to "Approved, running now"; a risky approval asks again in the card's own footer; a choice outlines and the others dim; checklist ticks fill a ring and the count rolls; Comment folds at once | 07, 08, 20 · P2, P4, P7 |
| Report cards | Dismiss sweeps the card away and leaves "Dismissed · Undo" for a few seconds (`motion/dismiss-and-undo.png`) | 13 · P1 |
| Needs you | An answered item draws its check and leaves; "3 things waiting" rolls to 2; the last one leaves "Nothing needs you" (`motion/needs-you-resolves.png`, `motion/checklist-to-done.png`) | 12, 08 · P1, P4 |
| Connect | Connect is one button that becomes progress then a check; a failure slides into the card above it and goes when you edit a field | 07, 19 · P2 |
| Team | Rows arrive leader first; a working agent shows its activity loop, others a dot; an agent's sheet opens from its icon; "Open chat" waits for the sheet to close | 01, 03, 23 · P2, P8 |
| Analytics | Figures roll from where they started, meters fill, the trend line draws once; touching it shows the value under your finger | 06, 11, 18 · P5, P7 |
| Drive | A file opens from its row, over a placeholder until it loads | 28 · P2 |
| Tabs | A tab other than Chat rises 6 pt the first time it shows | P5 |

## Done-when, item by item

| Item | Result |
|---|---|
| A streaming answer redraws only its row | Pass by construction (each turn is its own `RunModel`); the SwiftUI instrument check needs a real phone |
| Scrolling during a stream stays under the hitch limit | Not measured: frame numbers only count from a real phone |
| Every spec row behaves as written, with its interrupt case | Pass for the rows above, by hand and in UI tests; the exceptions are listed below |
| Approve, answer and tick play exactly one haptic | Pass (`DecisionStoreTests`, through a recording player) |
| UI tests for send, stream, approve, question, checklist, dismiss and undo | Pass on iOS 18.3 and 26.3 (`MotionFlowTests`, `DemoFlowTests`) |
| No screen types its own curve, colour or font | Pass: both lints clean, zero `MOTION-DEBT` left |
| Accessibility audit on every screen | Pass on iOS 18.3 and 26.3 (`AccessibilityAuditTests`; what it leaves out and why is at the top of the file) |
| Unit tests | 77, all green on both |

## Not to spec yet (for you)

1. **Send to think, plain version.** Your words don't visibly lift out of the box into the bubble yet:
   the bubble rises in and the box becomes the status. The lift needs the bubble's final place before
   it exists; I'd rather show you this first than ship a jump.
2. **The liquid edge experiment** (reference 10) was not tried. It only ships if it holds the frame
   budget on a real phone, and there was no phone to measure on.
3. **Frame-rate sign-off** for every moment needs your phone (plan question 1).

## Conflicts with the vision or the plan (for you; neither is edited)

1. **The privacy cover does not fade.** The plan says the app-switcher cover fades in over 0.12 s. A
   fade can be caught half done in the switcher's picture, which shows what the cover is there to
   hide, so it stays instant. It now follows tethr's own Day or Night (B19).
2. **The transcript is no longer lazy** (it was a lazy stack). On iOS 26 the lazy stack, anchored to
   the bottom, re-measured its rows every frame once accessibility was on, which kept the app at full
   CPU after a send in the UI tests and would likely do the same under VoiceOver. A chat holds at most
   60 turns, so a plain stack is fine today; a longer history would need paging.

## Found on the way and fixed

- At the largest text size a card's kind line cut itself short ("A question for…"); it now wraps.
- VoiceOver read "$51.8k" with a letter k; it now reads whole dollars, and the start and target line
  reads as one sentence.
- "How it's measured" on a metric was a 14 pt tap target; it is 44 pt now.
- The composer's text field was re-measured by every stack around it on each frame; it sits behind an
  alignment barrier now.
- On iOS 26, asking a moved-away element whether it can be tapped is an error in UI tests; the drawer
  test judges it by its frame.

## Code, clean-code and security review (after phase 4)

Three reviews of everything the rebuild changed: correctness, clean code, security. Every finding
below was fixed and is covered by a test where a test can reach it. 87 unit tests and the UI tests
pass on iOS 18.3 and 26.3.

### Fixed

- **The server's word wins.** Approving could show "Approved" for good even when tethr answered that it
  couldn't apply the action, or when the card was later reopened for an admin. A card now records what
  the server said when you decided and which answers agree; anything else clears the local line, and
  "Approved, but tethr couldn't apply it" shows when the server says so. Decisions are forgotten when
  you connect to another server.
- **Taps while a request is on its way.** A second tap on Approve (or a risky approval's confirm), a
  checklist step, or Stop right after Send could act twice. Each is ignored now; in the risky confirm,
  Cancel sits where Approve was, so a fast double tap cancels rather than approves twice.
- **No deletes from the phone.** Cancelling a waiting message used the server's delete. It is now
  edited in place instead (Edit, then Save), which keeps its attachments and never removes anything.
  Editing it no longer overwrites what you were typing in the message box.
- **The answer's reveal** could finish (and raise the cards) before the last words were shown, when
  text arrived mid-animation. Only the newest reveal can finish now.
- **Checklists** counted a tick still on its way as done, so a failed last tick could fold the card;
  Needs you treated every tick as the last. Both wait for the server now, and a stale server value no
  longer undoes a tick it hasn't heard of.
- **Connect**: a cancelled attempt (you edited a field) could still finish and turn the button back
  on under a newer attempt. Only the current attempt does that now.
- **The launch mark** could stay hidden if the chat went away mid-flight; it always lets go now.
- **Redraws**: the whole transcript and the message box redrew with every word of an answer, because
  they read every turn. What they read is worked out once per refresh and set only when it changes.
  Writing the test for this found a bug: with a message waiting in the queue, the chat stopped
  following a running answer down. Fixed.
- **Polling** now slows down while the server is away (the chat already did; Needs you, Team and the
  badges didn't).
- **Smaller**: card titles, questions, choices and checklist steps pass through the hidden-character
  filter like approval bodies; the Markdown cache is keyed by the text it actually parses (a long
  answer can't fill it); only ``` fences count as code; a disabled morph button looks disabled; the
  spend meter can't overflow on a huge figure; one haptic per button; unused reveal code removed.

- **A UI test on iOS 26** sometimes failed to open Needs you right after an approval: the test's
  synthesized tap was dropped while the chat settled, and its "Needs you" check passed anyway because
  the folding card says "Needs your approval". A real tap there works (checked by hand on the iOS 26
  simulator). The test now checks the tab is selected and taps again by position if not.

### For you (nothing changed)

1. **Closing a side chat** uses `DELETE /chats/:id`. It was there before the rebuild, and on tethr it
   only drops the chat from your list (nothing is erased), but the repo rule says "never anything that
   deletes". Keep it, or remove closing from the phone?
2. **No limit on a response's size.** A huge answer from the server is read whole before the Markdown
   caps apply. Older than the rebuild; worth a cap if the app ever talks to a server you don't run.
   (Since 2026-12-04 the phone gate cuts any answer over 50 MB; talking to the Mac directly, the app
   still reads it whole.)
3. **The lints run outside Xcode's script sandbox** (they read the source tree). Normal for a lint;
   say if you want it sandboxed with listed inputs.
4. **Corner radii off the scale** (B10 is still open): the inset well 10, the composer 26, the choice
   bar 20, the "More" rows 10. These are brand values, so they weren't changed.
5. **The reveal counts characters where it draws glyphs.** For text with combined characters (some
   emoji, accents typed as two parts) a word can show a beat early or late. Invisible in English text.

## After Mark's first night on the phone (2026-12-04)

Mark: "it doesn't wow me. Things are clunky, animations get stuck, I can drag side to side on the chat
and can't swipe for a sidebar." Found and fixed, in the order he'd feel them:

- **The sidebar swipe.** It only counted from the screen's edge, and the chat's own scrolling took the
  touch first on iOS 26. Now a swipe to the right anywhere on the chat opens it (scroll views wait for
  it to decide). Closing it over a row no longer opens that row. UI-tested.
- **Sideways drag.** Code blocks, tables and chip rows slid sideways even when nothing was wider than
  the screen. `SidewaysScroll` moves only when its content is wider; the lint refuses any other.
- **Stuck and jumping text, slow everything.** Each refresh downloaded the whole chat: 378 KB of
  uncompressed JSON, twice a second while tethr worked. Through ngrok on a phone that took a second
  or more, so the answer caught up, stopped and jumped. Now the gate gzips answers, a running turn
  refreshes only the newest 8 turns, and the reveal paces itself to the real gap between bursts.
- **Animations that never finished.** Several motions (the reveal before cards arrive, a card folding,
  the check, the drawer leaving) waited on SwiftUI to say "finished", and SwiftUI sometimes never says
  (a row scrolled away mid-animation, the app in the background). Each now also ends on a deadline just
  past its own length. A build rule keeps it that way.
- **A dropped refresh froze the answer for 8 seconds.** Now it retries in 1 s while tethr works, the box
  says "Reconnecting to tethr" instead of carrying on with "Thinking…", and a stalled read gives up
  after 12 s instead of 25.
- **iOS 18: the swipe didn't work from a card, and tapped the card.** The swipe now sits in UIKit
  above SwiftUI's gesture ranking and cancels the card's press when it starts. Tested on 18 and 26.
- **Sending felt slow.** Your bubble waited for the server and a refresh. Now it is there the instant
  you tap, the words fly into it, and the server's copy takes over the same row. A failed send puts
  the words back.
- **Design review (19 items).** Decision buttons wrap instead of cutting off ("Give access, as…") and
  share one size; the quiet button is one style everywhere; report cards line up; a lone "Open chat"
  is a quiet pill; bare spinners became breathing placeholders; text links lost their band of empty
  space; Analytics tiles press and share a height; Needs you's headings line up; the checklist card
  has the same header as the others; leadership titles wrap; one haptic per switch, a tap for Copy.
- **Accessibility review (20 items), the biggest first.** Decisions, failures and arriving cards are
  announced; agent rows and report headers read as one sentence; times are spoken in words ("4m" was
  read as metres); decorative symbols are silent; long approval bodies show whole at large text.
- **Accessibility, second pass.** Card titles, report headlines and Markdown headings read as headings;
  times in the drawer, Drive, Memory and Team are spoken ("4 minutes ago", never "4m"); the bell says
  "3 unread"; your bubble reads the files sent with it and whether it waits; tables read a row at a time
  with each column's name; task boxes read "Done" / "Not done"; a risky approval's second question and
  a comment box take focus when they appear; Undo waits 20 s (not 5) and says it's there when VoiceOver
  or Switch Control is on; the drawer tells VoiceOver when it closes, not only when it opens.
- **Words.** The checklist's "Put it away?" offered "Not now" twice with opposite meanings: now "Put
  away" / "Keep", and its closed line says "Put away" too. (The Team page's tethr button stays "Chat":
  "Open chat" squeezed tethr's line to three; VoiceOver hears "Open chat with tethr".)
- **Security review of the gate (1 high, 4 medium).** All fixed and tested: a new password ends every
  sign-in at once; paths must arrive plain and only the checked path is forwarded (a `..` path could
  reach tethr's plugin routes); nobody on the internet can lock your phone out; ngrok's inspector no
  longer keeps your password; one phone key per server; headers in and out are allow-lists.
- **The gate's last low item:** requests over 25 MB are refused before tethr sees them, answers over
  50 MB are cut off. Restarted on the same address.
- **New build rules** (`scripts/safety-lint.sh`, and the gate's test reads the app's routes).
- **Night and large-text walk of every tab.** Night reads well everywhere. At the largest text sizes:
  stacked card buttons now share one full width and keep round ends when a label wraps (they were
  odd-sized ovals); status dots sit on the first line of their words instead of between lines;
  "$51.8k" no longer breaks into "$51.8" and "k" (the change note goes under the figure instead);
  start and target stack; the Team spend line stacks. On Needs you, Team, Analytics and More, text
  scrolled up no longer runs into the clock (the page's own ground fades in under the status bar).
  Nothing changes at the default size.
- **A chat opens at its end.** With a long message waiting in the box, the chat opened a whole card
  above its end: the first scroll down was animated while the rows were still arriving, and stopped
  short. Opening a chat now jumps straight to the end. Checked too: scrolled up while an answer
  streams, the text you're reading stays still and "Latest" appears.
- **Tables in tethr's answers read a row at a time** with VoiceOver, each value with its column's
  name, the same as CSV files in the Drive.
- **The Needs you count was missing on half of fresh launches.** The app held the right number (3),
  but the dock kept showing none until you changed tabs. Measured: missing on 3 of 6 launches, then
  5 of 8. The cause, found with a timed log: early in a launch, iOS 26 sometimes redraws the screen
  right inside the write of a new count. Swift announces a change before it stores the new value, so
  that redraw read the old 0, and since nothing changed after it, nothing redrew it again. Neither the
  glass, the rolling digits nor how the dock is fed was the cause (each was tried and ruled out). The
  three badges are now stored before they're announced, the refresh starts once the app is in front,
  and a refresh a newer one replaced writes nothing: 10 of 10 fresh launches and 8 of 8 test launches
  show the count. A unit test locks the order (it fails on the old code) and a UI test checks the
  launch. Checked as well: the whole chat flow (send, stream, approve, every tab, the drawer) and
  leaving mid-answer and coming back never redraw inside a write, so the chat isn't affected.
- **Card buttons line up.** "Not now" on a checklist and its "Copy" button had no fill but kept the
  pill's inside margin, so their words sat indented from everything around them, with a band of empty
  space under the step. Both now line up with the card's edge and the box above them, and their touch
  targets reach into the card's padding instead of adding space.

### For you

6. **The symbol weight rule.** Two SF Symbols are semibold (the send arrow, the decided line's minus),
   and so is the badge figure (B11). Does "weights ultraLight to medium" cover symbols too? If so I'll
   move all three to medium.
7. **Moving to Tailscale needs one approval of your phone.** Keys are per server now, so the phone
   makes a new key for the Tailscale address. `gate/tailscale-start.sh` opens enrollment for 30
   minutes by itself; connect from the phone within that window.
8. **Sheet backgrounds and radii (B9, B10)** still wait on you; the safety lint doesn't check them
   until they're decided.
