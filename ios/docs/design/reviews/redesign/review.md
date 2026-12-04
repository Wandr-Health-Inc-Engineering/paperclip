# Review: the 2027 look (between Phase 0 and Phase 1)

Date: 2026-12-03. Vision re-read at this gate (`docs/design/TETHR_VISION.md`).

You said the app felt years old, dock included, and didn't match the inspo screens. This pass changes
how the app is built visually, not the brand: the same colours, the same two typefaces, the same type
scale. Before: `../phase-0/after/`. After: `after/` (iPhone 16 Pro on iOS 18.3 and iPhone 16e on iOS
26.3, Day and Night, and the largest text size).

## What changed

| Where | Before | Now |
|---|---|---|
| Tabs | The system tab bar: filled icons with labels under them | tethr's own dock: a floating capsule (Liquid Glass on iOS 26, a material on 18), thin icons, the chosen tab grown into an ink pill with its name. It slides between tabs on the morph spring and steps aside while the keyboard is up. Capped at the large text size (a long press shows the tab large) |
| Content surfaces | Translucent frost tiles and glass cards with shadows, often boxes inside boxes | One solid card (the card colour and a hairline, radius 22, no shadow). Rows live inside one card with hairlines between them, as in the Cursor and Notion screens |
| Floating chrome | Material circles, a glass composer | Only what floats gets glass and a shadow: the dock, the composer, the round header buttons |
| Labels | Mono capitals ("YOUR TETHR", "4 · SUB-AGENTS", numbered circles) | Sentence-case labels with a count beside them ("Agents 5"). Mono is kept for figures and the version only |
| Card headers | A mono eyebrow | One line: status dot, what it is in words, who it's from ("Needs your approval · @paid-search") |
| Controls | System segmented controls | A track with the chosen option lifted out of it, sliding on the snap spring; it stacks when the options don't fit |
| Secondary buttons | Outlined glass pills | A soft fill, no outline; primary stays ink |
| Team | Numbered levels, a box per agent, owner initials on every row | Leadership as faces; tethr in its own card; the agents as one card of rows, sub-agents hung from their lead by a line, one line per agent (what it's doing, or when it runs) |
| More, Settings, Memory, Drive, notifications | Stock grouped lists | Cards of rows with an icon in a soft square and a chevron; Settings' theme choice is the new track |
| Connect | A frost form | A card with labelled fields, the sign-in choice as the track, a full-width Connect, the demo as the quiet button under it |

Kept as native lists: the chats drawer (it needs swipe-to-close; Phase 1 rebuilds it as an edge panel).

## Checked

- Builds clean on both phones; both lints pass (one known `MOTION-DEBT` warning, removed in Phase 1).
- All 43 unit and snapshot tests and the demo UI flow pass on iOS 18.3 and 26.3. The UI tests now tap
  the dock (`dock.chat`, `dock.needs`, `dock.team`, `dock.analytics`, `dock.more`).
- New snapshots: the dock (Day, Night, large text), the card and floating surfaces (with their solid and
  more-contrast versions), the choice track and the meter. Baselines re-recorded on both OS versions
  after looking at them.
- Navigation push still 0.51 s on the iOS 26 simulator (Phase 0: 0.50 s).
- Largest text size: the Team page's leadership becomes a list of rows and the tethr card stacks, so
  nothing is cut to "…". Every other screen reflows.

Found and fixed on the way: a SwiftUI navigation stack doesn't pass a safe-area inset from outside it to
its pages, so the chat's composer sat under the dock. Each page now leaves the dock's room itself
(`dockRoom()`, from an environment value the tab view sets).

## Conflicts with the vision (for you; the vision is not edited)

1. **"Rework a layout unless a motion in the spec needs it."** This pass reworks layouts on every screen,
   because you asked for it. Should the vision record this redesign as approved, or keep the rule for
   Phase 1 onwards only?
2. **"The look stays exactly as it is (smoked glass…)."** Colours and typefaces are unchanged, but glass
   now covers only what floats (dock, composer, header buttons); content sits on solid cards. Is that
   still "smoked glass" to you, or should cards stay translucent?
3. **The eyebrow style** (11 mono medium, capitals) is still a locked token but no screen uses it now
   (the Motion Gallery still shows it). Keep it locked for later, or drop it from the vision?
4. **Corner radii** now run on one scale: 8 (small boxes), 14 (wells, fields, tiles), 22 (cards). B10
   proposed 8 / 12 / 16 / 22 and is still open.
5. **Approval cards** were glass (L2, "asks for attention") on the web and in the prototype. They are
   solid cards now, like everything in the flow; what asks for attention is the amber dot and the
   buttons. Say if you want them lifted again.

## Still open (not changed here)

- System confirmation dialogs show the system's blue (B15).
- B1 to B19 and the figure-size question from Phase 0.
- In Chat the composer sits just above the dock; Phase 1's composer work (send-to-working morph) may
  tighten that.
