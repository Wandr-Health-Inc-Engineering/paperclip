# tethr-ios audit (2026-11-12)

The app had two independent code reviews:
- a security review;
- a UI, UX and accessibility review against Apple's guidelines and tethr's brand.

It was also run on the iPhone SE and iPhone 17 Pro and Pro Max, at default and the largest text
sizes, in Day and Night, and with Increase Contrast. Every finding below was fixed. A third review
then checked the fixes for regressions.

## Security

| Finding | Severity | Fix |
|---|---|---|
| Approval cards cut the body at 4 lines and showed "show more" only by a line/character count that blank lines, CRLF and wrapping fooled. On a Slack card the message itself could sit below the cut with Approve in reach | High | The whole body is always shown (`ApprovalBody`; long ones scroll in their own box). Hidden Unicode (direction overrides, zero-width) is shown as `⟨U+202E⟩` tags. Money, outside people, deletes and medical ask once more |
| One saved secret was used for whatever address was typed, so a mistyped or recycled ngrok address got the password or key, and a password could be sent as a bearer token | Medium | The Keychain item is per server address, sign-in type and user, readable only while unlocked. Changing the address or sign-in clears the field. Settings has "Forget". The old unscoped item is deleted |
| Links in tethr's text opened with one tap, and their visible text could say anything | Medium | Every link asks first and shows its full address (root `openURL` override). Only http/https (with no user or password in them) and mailto |
| Checklist copy showed one line but copied up to 2,000 characters, through Universal Clipboard, with no expiry | Medium | The full text is shown, multi-line text says "Copy all N lines", and the copy stays on this phone and expires after 10 minutes |
| An address like `https://user:pw@host` was accepted, saved in UserDefaults and shown in Settings | Medium | Refused |
| The plain-http warning missed `HTTP://` and `192.168.1.5.evil.com` and never blocked anything | Low | Scheme compared in lowercase; an IPv4 address must be exactly four numbers. A key is never sent over plain http to the internet. LAN http gets a warning; no sign-in to a non-local host gets a warning |
| Redirects were followed silently | Low | Only within the same scheme, host and port (`SameOriginRedirects`) |
| A huge metric value crashed Analytics (`Int(Double)`) | Low | Formatted safely past 1e15 |
| A large answer, table, CSV or image could freeze the app or exhaust its memory | Low | Answers capped at 40k characters and parsed once (cached). Tables limited to 200×20. A real CSV parser, capped at 200×30. Images downsampled to 2,048 px. PDF links don't open |
| No confirmation for risky approvals | Low | Added (see above) |
| Unknown or old run statuses kept polling at 2 a second | Low | Only `queued`/`running` count as busy. Polling backs off on errors and stops off screen and in the background |
| Removing an attachment didn't say the upload stays | Low | A note says so |
| The app-switcher snapshot showed the conversation | Low | A cover is shown while the app isn't active |
| Keychain accessibility class, `SecItemAdd` status ignored, double-encoded URL paths, `+` in Drive file names, unused camera permission | Info | `WhenUnlockedThisDeviceOnly`, status returned, paths encoded once, `+` encoded, permission removed |

Checked and sound:
- no logging;
- no files written;
- ephemeral URLSession with no cookies or cache;
- no Origin header;
- no core approval or seed routes;
- double taps guarded;
- no remote images;
- notifications only navigate inside the app;
- no inbound URL schemes;
- ATS limited to local networking;
- the demo makes no network calls.

## UI, UX and accessibility

| Finding | Priority | Fix |
|---|---|---|
| If the chat list failed to load, sending silently did nothing | P1 | The ongoing chat's thread is the company id, known without the list. Sending never silently fails, and the draft stays until the server has it |
| Errors from actions were wiped by the next refresh | P1 | Separate load and action errors. An action error stays in a bar until you close it |
| Approval text cut off with no way to open it | P1 | Shown whole (see Security) |
| A notification about a side or agent chat landed in the main chat (two values racing) | P1 | One `chatRequest`, read and cleared once |
| Tap targets under 44pt | P1 | Pills, round icons, send, attach, dismiss, checklist ticks and the steps toggle are all 44pt |
| Day `text3` and the failure red under 4.5:1 | P1 | Day `text2` #4E4943 and `text3` #605B54 (4.6:1 on the ground); bad #9A3B25 |
| Fixed font sizes (no Dynamic Type) | P2 | Text styles everywhere. Display sizes use ScaledMetric. Rows of buttons, label/value pairs and the analytics tiles stack when they don't fit. The chat header is capped so it stays on one line |
| Colour-only status, no headings, unnamed ticks | P2 | Step states in words, headings marked, ticks named by their step, the open chat marked with a check, unread in words, "You:" and "tethr:" prefixes, badge counts read out |
| Reduce Motion, Increase Contrast | P2 | Every animation respects Reduce Motion. Increase Contrast raises rims, panels and secondary text |
| The chat jumped to the bottom while you were reading | P2 | It follows new text only when you're at the end. Otherwise a "Latest" button appears |
| The agent sheet went stale; empty states showed on errors; launch hid failures; the pause switch snapped back; no undo for dismissing; ticks waited 1.2 s | P2 | Live sheet; empty states only after a good load; "Connecting to host…" with a way out; optimistic changes with rollback; "Dismissed · Undo"; optimistic ticks |
| An agent's pending items missing from its report card; no PDF preview; loading states missing | P2 | Added |
| Wording: raw answer keys, "Turned down", "running now" for everything, wrong buttons for access requests, "Not measured yet" when there was a value | P2 | Matches the web |
| Most agent icons fell back to a default | P2 | All 41 server icon names map to SF Symbols |
| Off-centre title, empty menu, a spinning nebula when idle, red error text, a red "Not now", system section headers, a material reading sheet, red tab badges, disabled buttons that didn't look disabled | P3 | Fixed |

## Regression review (after the fixes)

A third reviewer read every change. It confirmed the secret, redirect, link, approval, cap,
encoding and accessibility fixes, and found one high, six medium and nine low issues, all fixed:

| Finding | Fix |
|---|---|
| A slow launch that finished late could override "Try the demo" or "Change server" (moving someone from the demo onto the real server) | Each connection attempt has a token. A late result is dropped unless it's still the current attempt |
| A failed checklist tick stayed ticked, and a quick second tap sent the wrong value | The card sends the value it shows and rolls back on failure |
| Switching chats kept the old chat's scroll state | Each chat gets its own view (`.id`) |
| Polling restarted under a pushed screen on return from the background | It restarts only if the chat is on screen |
| Link confirmations couldn't appear over a sheet | A `.linkConfirmation()` modifier, applied at the root and in each sheet with Markdown |
| The app-switcher cover sat under sheets and faded | It's a window of its own above everything, shown at once (checked: the switcher shows only the cover with a sheet open) |
| VoiceOver read answers as raw Markdown, uncapped | Answers are read block by block, with "tethr said" first |
| More hidden characters (Unicode tags, variation selectors, invisible operators) and approval titles | Revealed, and titles too |
| "pr" sensitivity not treated as risky | It is |
| Markdown cache keyed by uncapped text | Keyed by the capped text, with a cost limit |
| Decided cards under a report vanished instead of folding into their check line | They stay until they fold |
| Tabs didn't rebuild for a second server with the same company name | A generation counter |
| Small tap targets (file chips, "Answer in your own words", suggestions) | 44pt |
| The UI test depended on the Simulator's keyboard setting | `-draft` launch argument (demo only); the test taps Send |
| Photos uploaded at full size; long Drive text uncapped | Downsampled to 2,048 px; text capped at 60k characters |
| Nested scroll boxes could open at their end | They open at the top |

## Tests

- **24 tests, all passing:**
  - 23 unit tests: decoding, Markdown, addresses, pace, the demo chat, and the audit fixes (links,
    redirects, secrets per server, encoding, hidden characters, CSV, caps, risky approvals);
  - 1 UI test that drives the demo through chat, approve, every tab and opening a file.
- Run: `xcodebuild -project Tethr.xcodeproj -scheme Tethr -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build/dd test`
