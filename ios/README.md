# tethr for iPhone

A native SwiftUI client for tethr (the operator built on Paperclip in `~/git/paperclip`). It talks
to the same REST API as tethr's web app. With no server at all, it runs a built-in demo.

## What it does

- **Chat**:
  - the ongoing chat with tethr, plus side chats and each agent's own chat (the drawer, top left);
  - while tethr works, the message box says what it's doing, how long and how many steps (tap it
    for the steps), and Send becomes Stop;
  - answers appear word by word as tethr writes them; cards come after the words;
  - a one-line summary of the steps it took;
  - file chips that open the file;
  - photo attachments.
- **Cards in the chat**: approvals (Approve / Reject / Comment), questions (choices or your own
  words), connection asks, checklists with copy buttons, and agent report cards. A decided card
  folds into its one line with a drawn check; a dismissed report leaves Undo for a few seconds.
- **Needs you**: everything waiting on you, in one list. Answered items tick and leave on their own,
  the counts roll down, and the last one leaves "Nothing needs you". Its badge on the tab stays
  current.
- **Team**: the org chart (leadership, tethr, agents, sub-agents). Each agent's sheet shows when it
  runs, whom it answers to, its spend, and its last report, with Open chat and Pause/Resume.
- **Analytics**: the goals scorecard (value, change since start, trend, progress to target, on
  pace or behind).
- **More**:
  - Drive: read the shared 00 Tethr folder; Markdown, CSV, text and images render;
  - Memory: search what tethr remembers;
  - Settings: the server, pause all agents, and Auto/Day/Night.
- **Notifications**: the bell, top right of the chat. Tapping one opens what it's about.

What it leaves to tethr on the Mac:
- changing agents, connections, budgets or setup;
- moving or archiving files.

## Run it

```bash
cd ~/git/tethr-ios
xcodegen generate
open Tethr.xcodeproj        # pick an iPhone simulator, Run
```

Command line instead of Xcode:

```bash
xcodebuild -project Tethr.xcodeproj -scheme Tethr -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build/dd test
```

`Tethr.xcodeproj` is generated from `project.yml` and is not checked in. Run `xcodegen generate`
after adding files.

## Connecting

- **Simulator, tethr running on this Mac:** the server address is `http://127.0.0.1:3100`, with
  sign-in set to None.
- **A real phone:** never expose port 3100 directly. In `local_trusted` mode every request that
  reaches it acts as the admin. Use one of these:
  - the password-protected tunnel (ngrok with basic auth). Pick "Password gate" and enter the user
    and password;
  - tethr in `authenticated` mode with a board key (`pcp_board_…`, from the CLI's sign-in). Pick
    "Board key".
- **Try the demo:** a made-up company. Its team, goals, files and a chat that answers all stay in
  memory on the phone.

The key or password is kept in the iOS Keychain, tied to that one server (see below).

## How it stays safe

Audited 2026-11-12: a security review and a UI/accessibility review, with every finding fixed (see
`docs/AUDIT.md`).

**Talking to the server**
- It sends no `Origin` header, so tethr's cross-site guard treats it like the CLI.
- Decisions go only through tethr's gate (`outputs/:id/decide`, `comment`, `questions/:id/answer`,
  checklists). It never calls core's approval routes (they skip the gate) or `/tethr/seed`.
- Redirects are followed only within the same server, so a key or password never follows one
  elsewhere.

**Keys and passwords**
- A saved key or password belongs to one server address, sign-in type and user. It's kept in the
  Keychain: this device only, readable only while the phone is unlocked.
- Changing the address clears the field, and Settings can forget the saved key.
- Addresses that carry a user or password are refused.
- A key is never sent over plain http to the internet. Plain http on the home network gets a
  warning.

**What tethr's text can do**
- Images inside Markdown are never loaded. Only `http`, `https` and `mailto` links work, and every
  link asks first, showing its real address.
- An approval card always shows everything that will run, with hidden characters (direction
  overrides, zero-width marks) shown as visible tags.
- Approving money, outside people, deletes or anything medical asks once more.
- Checklist copy text is shown in full before you copy it. The copy stays on this phone (not
  Universal Clipboard) and expires after 10 minutes.

**Limits on what it renders**
- Answers are capped at 40,000 characters. Tables show at most 200 rows and 20 columns; CSV files
  at most 200 rows and 30 columns.
- Images are downsampled to 2,048 pixels. Links inside PDFs don't open.

**On the phone itself**
- The app switcher shows a cover, not the conversation.
- Polling stops in the background and backs off while the server is unreachable.
- Nothing clinical is shown or stored beyond what tethr itself shows; the app has no cache on disk.

## Accessibility

- All text follows the phone's text size. Rows of buttons stack, and label/value pairs stack, when
  they don't fit.
- Tap targets are 44pt.
- Small text meets 4.5:1 contrast in Day and Night. Increase Contrast strengthens hairlines, panels
  and secondary text.
- Reduce Motion swaps every animation for its calm version (a short fade, no overshoot); the nebula
  and pulses hold still. Reduce Transparency turns every glass surface solid.
- VoiceOver says who is speaking, reads headings, badge counts, step states and checklist ticks by
  their step, and announces when tethr answers.
- The system's accessibility audit runs on every tab in the UI tests (`AccessibilityAuditTests`).

## Layout

```
Tethr/App        entry point, app model (connection, badges, navigation)
Tethr/API        models, the Backend protocol, LiveBackend (REST), DemoBackend + DemoSeed
Tethr/Design     the locked brand tokens (Tokens.swift), surfaces (card, floating), components, Markdown renderer
Tethr/Motion     motion tokens, modes, transitions, haptics, components, loops (nebula, orbit,
                 status pulse), the debug Motion Gallery
Tethr/Features   Chat, NeedsYou, Team, Analytics, Drive, More (Memory, Settings), Connect
TethrTests       decoding real API JSON, Markdown, server addresses, pace, the demo chat, audit fixes,
                 the brand lock, contrast, motion rules, haptics, component snapshots
TethrUITests     the demo end to end: chat, approve, every tab, open a file; the motion flows
                 (send, answer, tick, dismiss and undo); the accessibility audit; frame-time guards
docs/design      the vision, the motion plan, brand-lock.json, the reference screens, reviews
scripts          brand-lint.sh, motion-lint.sh, capture.sh
```
