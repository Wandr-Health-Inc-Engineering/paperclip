# tethr iOS: the vision

Re-read this file at the start of every phase, every new session and every review gate. If work
conflicts with it, flag the conflict to Mark; never edit this file without his say.
The build plan is `MOTION_PLAN.md`; the reference notes are `pixlpin-reference/screens.md`.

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
   Rule, the spring scale (response / damping): press 0.20 / 0.90, snap 0.28 / 0.88, move 0.38 / 0.86,
   morph 0.46 / 0.82, settle 0.58 / 0.90. The fade scale: 0.12 s, 0.20 s, 0.35 s, ease-out in, ease-in
   out at three quarters of the way-in time. Nothing that is not a loop lasts over 0.60 s, except the
   launch mark (0.90 / 0.80, once per launch).

4. **Calm, with one accent.** Everything is close to critically damped (damping 0.82 or more). One
   bouncy spring exists, `Motion.tick` = spring(0.32, 0.62), and it is only for finishing something:
   a check drawn, a ring closed.
   Rule: one signature motion on screen at a time. At most two loops visible at once.

5. **Groups arrive leader first.** Title, then content, then actions.
   Rule: 35 ms between items, at most 6 items staggered (a 175 ms tail), then the rest arrive together.
   Entering things rise 12 pt (6 small, 20 large) and scale from 0.98. Cards come after the words.

6. **The answer arrives like speech.** Text appears word by word, trailing the stream by 0.7 s (0.35 s
   once the turn is done), never slower than 40 characters a second. Each new word fades in over
   0.28 s from a 6 pt blur.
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

Numbers are the files in `pixlpin-reference/`.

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
- Rework a layout unless a motion in the spec needs it (the plan lists each such change).
- Ship a third-party animation library, a bundled video or a network-loaded asset.
- Copy a reference's layout or branding.

## Locked brand tokens

Source of truth: `Tethr/Design/Tokens.swift` and `docs/design/brand-lock.json`. A test fails the build
if either drifts from this list.

Colour (Day / Night):
- ground #D9D6D1 / #0F0D0B
- card #F4F3F0 / #151311
- text #161412 / #EEE9E2
- text2 #4E4943 / #A39C92 (more contrast: #3A3632 / #C4BDB2)
- text3 #605B54 / #857E75 (more contrast: #4E4943 / #A39C92)
- primary #161412 / #ECE6DC
- onPrimary #F4F2EE / #12100E
- rim #161412 at 9% / #FFF4E6 at 10% (more contrast: 30% / 32%)
- rimStrong #161412 at 17% / #FFF4E6 at 18% (more contrast: 45% / 45%)
- rimHi #FFFFFF at 85% / #FFF4E6 at 8%
- frost #FFFFFF at 46% / #FFF4E6 at 3.5% (more contrast: 70% / 9%)
- inset #161412 at 4.5% / #000000 at 28%

Status dots only:
- ok #2F6B45 / #8FB59A
- warn #8A5A12 / #D9AE6A
- bad #9A3B25 / #D98A73
- live #2D63B5 / #8FB0E3
- idle #8C867E / #7A746C

Launch ground: #D9D6D1 / #0F0D0B (Mark, 2026-12-02: the launch screen matches the app's ground).

Type: SF Pro and SF Mono, the system fonts (Mark, 2026-12-02). No bundled fonts. Weights ultraLight to
medium only.
- display: 40 light (Connect), 30 light (every page title, navigation bars included), 24 light
  (sheets) (Mark, 2026-12-02)
- figure: 34 ultraLight, tabular digits
- title 17 medium · body 15 · bodyMedium 15 medium · small 13 · smallMedium 13 medium · caption 12
- eyebrow 11 mono medium · mono 12 mono
- all scale with Dynamic Type

Still waiting on Mark (nothing below is locked until he answers): the brand items B1 to B19 in
`MOTION_PLAN.md`, section 4.7. Until then the prototype's current values stay as they are.
