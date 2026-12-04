# Reference screens (Pixlpin collection "Tethr Inspo Screens", read 2026-12-02)

Study material only. tethr takes how these feel and move, never their colours, fonts or branding.
Credit stays with each author. Sources and full media addresses: `../MOTION_PLAN.md`, Appendix A.

How each was read:
- **Seen**: read from the video. Every video was viewed as sampled frame strips; 07, 12, 13 and 15
  were also stepped through at 6 to 10 frames a second with `ffmpeg`, and their timings are measured
  to about a tenth of a second. The other timings are estimates.
- **Inferred**: a still image. Any motion described for it is a guess about how it would move.

None of tethr's spring values are measured from these videos. They are tethr's own
(`../TETHR_VISION.md`).

## Designs

01. **Spring pull-down menu**, joshpuckett. `01-spring-pull-down-menu.mp4` (19 s)
    Premium because: a round "..." button grows into the menu it opens; a nested menu expands in place;
    the button itself becomes the "Menu" pill. Nothing appears from nowhere.
    Motion (seen): origin-anchored scale and shape morph on a soft spring; content fades in after the
    shape has mostly arrived.
    tethr takes: every menu and panel grows from the control that opened it.

02. **Nested submenu dropdown**, Yanis Lebzar. `02-nested-submenu.mp4` (10 s)
    Premium because: the panel's height follows its content as you go a level deeper; the destructive
    row sits apart at the bottom.
    Motion (seen): height and position animate together; the row highlight tracks the pointer.
    tethr takes: containers resize with their content, never swap.

03. **AI agent loading states**, Ben Louis. `03-agent-loading-states.mp4` (34 s)
    Premium because: each activity (coding, planning, browsing, writing, comparing, uploading, thinking)
    has its own small monochrome loop with its word under it. You know what the agent is doing at a glance.
    Motion (seen): 20 short loops inside rounded tiles, each about 1 to 2 s, white on dark.
    tethr takes: one bespoke glyph per kind of work in the working pill.

04. **Thinking orbs**, Jakub Antalik. `04-thinking-orbs.mp4` (15 s)
    Premium because: a small particle orb changes formation per state ("Working", "Composing",
    "Planning", "Connecting", "Listening", "Solving", "Thinking", "Searching") inside one dark pill.
    Motion (seen): the particles regroup between formations instead of cutting; the label swaps with them.
    tethr takes: the orbit changes character with the state; the label and the glyph change together.

05. **Brand identity animation**, Ali. `05-brand-identity.mp4` (6 s)
    Premium because: the mark is alive: a radial burst resolves through blur and dither into the logo.
    Motion (seen): a generative mark morphs between forms in under a second.
    tethr takes: the nebula as a living mark at launch only. Not the red, not the dither.

06. **Design system bento grid**, Marina Budarina. `06-bento-grid.mp4` (8 s)
    Premium because: calm white cards where exactly one small detail per tile moves.
    Motion (seen): one micro-motion per tile on hover, everything else still.
    tethr takes: one living detail per card, at most.

07. **Settings card state machine**, Jakub Krehel. `07-settings-card-states.mp4` (6.5 s)
    Premium because: one card passes through setup (with a progress bar), connected, already-connected
    warning, disconnected, loading, couldn't load (with Try again), sign-in expired and missing
    permissions, without ever being replaced.
    Motion (seen, 10 fps): each banner slides in inside the card in about 0.2 s while the card's height
    follows; the rows below dim rather than leave; the loading state is skeleton rows that crossfade with
    the real ones in about 0.2 s; the error state replaces the rows inside the same frame.
    tethr takes: connection, limit and agent cards as one object with many states (`BannerSlot`,
    `Placeholder`).

08. **Project card**, Flo. `08-project-card.mp4` (17 s)
    Premium because: a compact card opens into its checklist; each tick fills a progress ring; the
    status pill goes from "In progress" to "Done"; it works in light and dark.
    Motion (seen): expand in place, the ring fills per tick, the pill text swaps at completion.
    tethr takes: the checklist card, tick for tick.

09. **Workflow node cards**, Michael Nowak. `09-workflow-node-cards.webp` (still)
    Premium because: two stacked cards, each with a tinted header band (an icon, a name, "..."), a
    plain title, a hairline, a quiet detail line, and a port at the foot that joins it to the next.
    Hierarchy from three weights of text only.
    Motion (inferred): a pulse would travel the port from one card to the next.
    tethr takes: the header band and port for "agent handed work to agent" lines, in tethr's ink only.

10. **Liquid search bar**, Soybean. `10-liquid-search-bar.mp4` (13 s)
    Premium because: a round button and a pill merge like liquid into one input, show a morphing
    loader, then split again.
    Motion (seen): two shapes join and part with a soft, slightly elastic edge.
    tethr takes: the composer's send button and the working pill are one shape that changes.

11. **Adaptive range slider**, Zee. `11-adaptive-range-slider.mp4` (19 s)
    Premium because: the tick marks dip under the thumb as it passes, and a black tag carries the value.
    Motion (seen): continuous local response under the finger; mono labels.
    tethr takes: controls answer the finger continuously (the analytics trend, later budget and pace).

12. **Todos that tick themselves away**, peter. `12-todos-tick-away.mp4` (15 s)
    Premium because: tick, strike through, then the row leaves on its own; tab counts update; groups
    collapse; the list crossfades between tabs.
    Motion (seen, 6 fps): the check fills in about 0.15 s; the row holds, struck, for about 0.35 s;
    then it leaves and the rows below close the gap in about 0.3 s. A tab change crossfades the list in
    about 0.3 s.
    tethr takes: Needs you clears itself; badges count down.

13. **File row delete and undo**, Adi. `13-file-row-delete-undo.mp4` (11 s)
    Premium because: deleting is a deliberate, visible act with a way back.
    Motion (seen, 6 fps): pressing the trash starts a fill that sweeps across the row (a press and hold
    of about 1.1 s); the row then dissolves into particles (about 0.8 s); "Deleted Moodboard.png" with
    an Undo button fades in where it was (about 0.3 s). Several rows can be deleted in a row.
    tethr takes: a short sweep (0.35 s, no hold) and the undo row for dismiss and retire. Not the
    particles. (The press-and-hold is noted as an idea for risky approvals; not adopted.)

14. **Command palette to AI assistant**, salt. `14-command-palette-assistant.mp4` (11 s)
    Premium because: the palette becomes the assistant panel; a small cluster loader works; the answer
    arrives; the input turns into "Ask a follow-up".
    Motion (seen): one container changes role; loader, then text.
    tethr takes: the composer changes role with the turn's state.

15. **AI workspace assistant**, Amn. `15-ai-workspace-assistant.mp4` (26 s)
    Premium because: a greeting with suggestion cards, a composer that becomes "Understanding your
    question", an action card with Confirm, and text that arrives word by word out of a soft blur.
    Motion (seen, 4 fps): the greeting reveals at about 10 words a second, each word sharpening from a
    blur; the status line in the composer swaps its words in place ("Understanding your question",
    "Watching meeting", "Updating ...") with a short blur crossfade; the action card arrives after the
    words, rising out of a blur in about 0.5 s.
    tethr takes: the answer's reveal, the status that speaks in the composer, and cards after the words.

## App screens (stills; all motion inferred)

16. **Notion, "Layout" sheet**. `16-notion-layout-sheet.webp`
    Premium because: a grid of choices with one outlined, then grouped rows of switches and values; one
    clear header with back.
    tethr takes: settings sheets as grouped rows; the selected tile's outline moves between tiles.

17. **Notion, "Discussion" sheet**. `17-notion-discussion-sheet.webp`
    Premium because: a comment thread in a sheet with a round close button and a quiet composer at its foot.
    tethr takes: sheet headers with one round control each side and a centred title.

18. **Public, "Deposit initiated"**. `18-public-deposit-timeline.webp`
    Premium because: a vertical timeline (done, now, later) explains what happens next in three lines,
    over one full-width black button.
    tethr takes: an approved action's "what happens now" as a short timeline that fills step by step.

19. **Public, "Start in seconds"**. `19-public-start-in-seconds.webp`
    Premium because: one dark hero image with light across it, a large quiet headline, three plain
    benefit rows, one button.
    tethr takes: Connect's hero: the nebula in the dark, one headline, one button.

20. **Public, "Choose your brokerage account type"**. `20-public-choose-account-type.webp`
    Premium because: a segmented progress bar on top, two option cards where the chosen one is outlined
    and filled, one button.
    tethr takes: question cards with choices: the outline moves to the chosen card.

21. **Cursor, task detail**. `21-cursor-task-detail.webp`
    Premium because: a status pill, change counts in mono, a "Ready for Review" card with one button,
    then demos and files.
    tethr takes: report cards: status, one sentence, one action, then files.

22. **Cursor, "MCP Servers" sheet**. `22-cursor-mcp-servers-sheet.webp`
    Premium because: almost empty: one row, one switch, Done. Nothing competes.
    tethr takes: connection rows; the switch is the whole interaction.

23. **Cursor, "All Agents"**. `23-cursor-all-agents.webp`
    Premium because: a plain list with a status glyph per row, mono counts, and a floating composer.
    tethr takes: the Team list's density and the floating glass composer.

24. **Cursor, "Plan" sheet**. `24-cursor-plan-sheet.webp`
    Premium because: a to-do card "0/4" with dashed circles over one full-width action.
    tethr takes: checklist progress as a count plus circles that fill.

25. **Cursor, composer over "Workspaces"**. `25-cursor-composer-sheet.webp`
    Premium because: the composer rises as its own glass sheet with chips for mode and model.
    tethr takes: the composer lifts with the keyboard as one glass object.

26. **Cursor, a running task**. `26-cursor-running-task.webp`
    Premium because: "Thought 1s", a to-do card "2/4" with struck-through done rows and the current row
    marked, edited files with counts, and a stop button in the composer.
    tethr takes: the step list: done rows struck, current row marked, Stop where Send was.

27. **Cursor, a task just sent**. `27-cursor-task-sent.webp`
    Premium because: your message on the right, one quiet status line under it, Stop in the composer.
    tethr takes: the first second after send: bubble, status line, Stop.

28. **Cursor, in-app browser sheet**. `28-cursor-in-app-browser.webp`
    Premium because: an outside page inside a sheet with the app's own round controls.
    tethr takes: link confirmation and outside pages keep tethr's chrome.
