# Phase 0 review: foundation

Date: 2026-12-02. Vision re-read at this gate (`docs/design/TETHR_VISION.md`).

Phase 0 adds no new motion to any screen. It moves the prototype onto one token file and one motion
system, and adds the checks that keep it there. The screens should look the same as before, except
for your four decisions.

## Done-when, item by item

| Item | Result |
|---|---|
| The build fails on a planted off-token colour, font and curve | Pass. A planted `Color(red:)`, `.system(size: 19, weight: .bold)` and `.spring(response:dampingFraction:)` each fail the build step with file and line; removing them makes it clean |
| Every screen compiles against `Tokens.swift` | Pass. `Theme.swift` is gone; lints clean (one known `MOTION-DEBT` warning, NeedsYouView, removed in Phase 1) |
| No visual change except the four decisions | See "Before and after" below |
| The gallery plays every component in full and calm | Pass, checked by hand on iOS 18.3 (`-gallery`): tokens, transitions, components, loops, haptics; 1x and 0.25x; calm turns every loop into a still glyph with its word and nothing moves |
| 23 + 1 existing tests pass | Pass on iOS 18.3 and 26.3, with 19 new unit tests and 3 component snapshot tests (16 baselines per iOS version) |
| Performance harness | Runs when asked (`TEST_RUNNER_TETHR_PERF=1`). On the iOS 26 simulator: navigation push 0.50 s, transcript scroll 2.57 s. The hitch metric reports nothing on a simulator; frame numbers only count from a real phone |

## Before and after

`before/` was shot on the prototype (commit 9840ed1); `after/` on this build, both from
`scripts/capture.sh`. Expected differences:

1. Navigation bar titles 32 to 30 (your decision).
2. Nothing else on screen. The launch screen's Night colour changes (#0F0D0B), which a still capture of
   a running app doesn't show; `BrandLockTests` checks it against the app's ground.

Every pair was compared pixel by pixel below the status bar (the before shots had a live clock; the
capture script now pins it at 9:41):

| Screen | Result |
|---|---|
| Needs you, Team, Analytics | Identical in every look (Day, Night, largest text, iPhone 16 Pro on iOS 18.3, iPhone 16e on iOS 26.3). A sliver at the very bottom differs on some: the home indicator adapting to what's under it |
| More | Only the navigation title, 32 to 30 (your decision). At the largest text size the shorter title moves the rows under it up |
| Connect | The same, except where the nebula's motes are in their turn (it is running) |
| Chat | The same content and design; the transcript settles at a slightly different scroll position from run to run (two after-runs differ from each other by about as much). The scroll pinning is rebuilt in Phase 1 |

One difference was found and undone on the way: the new Glass surface shadowed only the card's shape,
which makes the text inside cards stop casting a faint shadow in Day. It is cheaper and arguably
cleaner, but it is a visible change, so Phase 0 draws Glass exactly as the prototype did. Moving the
shadow to the shape is proposed for Phase 1, for you to see in that review.

## Conflicts with the vision (for you; the vision is not edited)

1. **Figure size.** The vision's locked tokens say "figure: 34 ultraLight". No screen uses 34: the
   prototype's figures are 30 (Analytics tiles) and 38 (the metric detail). 34 was only the unused
   default of `figureFont`. The code keeps 30 and 38 (`Figure.tile`, `Figure.metric`), which is what
   you see today. Should the vision say 30 and 38, or should both become 34?

## Found on the way (not changed)

- Team page at the largest text size hyphenates "An-swers to the leader-ship" in the person card. A
  layout bug from the prototype; it belongs to Phase 2's Team work.
- `semibold` appears on four small glyphs/badges (badge count, done-line tick, two icons). The brand's
  text weights stop at medium; these are icons, so they are listed under B11 rather than changed.
- B5 is done by equivalence: the badge colours now point at `Ink.primary` / `Ink.onPrimary`, which hold
  the same values the hex literals had. No visible change.
