# Security audit: the "tethr for a team" build (2026-11-13 to 11-15)

What was reviewed: everything built from `tasks/enhancement-2026-11-12.md` (phases 29.1, 30, 30b, 31,
32, 33 and 34) on the `team-build` branch, before it was merged into `mark-sandbox`.

How:
- Four independent, read-only reviews, each assuming the code was wrong until traced end to end:
  - **A**: who is calling and what they may do.
  - **B**: where the model runs, what its process can see, and the stores.
  - **C**: text that travels between agents and into every turn, and the tools that change settings.
  - **R**: a second pass over phase 33 (each person's own chat and connections) and over the fixes from
    the first three.
- Every finding below was confirmed by tracing the code or by a reproduction test.
- Every fix came with a regression test that failed on the old code first.
- Each fix round was merged and the full suites run before the next.

Result: **6 High, 16 Medium, 10 Low found. All High and Medium are fixed.** The Low items are fixed
or listed under "Still open". On a single-user install (the owner alone) most of these could not be
reached: they matter once a second person signs in, and they are closed before that.

## Findings and fixes

### A: who is calling and what they may do

| | Severity | Finding | Fix |
|---|---|---|---|
| A1 | High | A card approved through core's own approval route (company access only) was applied by a boot repair with no rights check | The repair applies it only for someone tethr's rights let decide that card; any other row goes back to pending |
| A2 | High | A member could make themselves the person an agent answers to by asking in the chat | Team tools act for whoever is speaking; owner, owned connections and new tools need an admin speaker, otherwise an admin's card |
| C6 | Medium | tethr could clear or move a named ad-account owner at once | Ownership changes go on the card and are re-checked when approved |
| A3 | Medium | An agent's person could widen what the agent may do (tools, modes, budget, runs) | Widening is an admin's; the settings sheet shows it as such |
| A4 | Medium | Several money cards could each fit the same budget room | Approved-but-unused cards count; the budget is checked again at approval and when the grant is used |
| A5 | Medium | "approve" in Slack decided the newest card in a shared conversation | Every Slack prompt carries a 4-digit code the reply must name; team and money cards never by a bare word |
| A6 | Low | An unverified email could claim a member's seat | Email links only when core records the address as verified |
| A7 | Low | A few routes were still reachable with an agent's key | All take a person's right |
| A8 | Low | Emails, Slack IDs and sign-in ids reached people who should not see them; three Slack paths failed open | Admins only, names not ids, Slack fails closed |

### B: where the model runs, its process, the stores

| | Severity | Finding | Fix |
|---|---|---|---|
| B1 | High | Text the model wrote or quoted could be read as a usage limit and stop a login for up to a year | A limit is read only from the Claude CLI's own words; holds are capped at 8 days; Check and Try now clear them |
| B2 | Medium | "Send again" ran a message as whoever tapped it | One rule for every re-send: as the original sender, once |
| B3 | Medium | A member unlinking their login put everyone back on the computer's own login | "Set up" is remembered and never undone; a lost logins store refuses person turns |
| B4 | Low-Medium | The per-person cap on the company key skipped agent chats | Every person's turn on the key counts |
| B5 | Low | Some secrets (a database address, a webhook, a tunnel token) reached the model's process | The process gets only settings on a known-safe list |
| B6 | Low | A failed query's values reached the request log | The error line drops them (one-line core change, logged) |
| B7 | Low | A wiped company's memory kept being mirrored and backed up | The wipe removes it; mirror and backups copy only live companies |
| B8 | Low | Deny rules missed the instance path in a container; a backup copy folder could sit in the shared folder; a stopped key turn recorded no cost; restart recovery could mark a fresh turn cut off | All four fixed |

### C: shared facts, memory, the feeds

| | Severity | Finding | Fix |
|---|---|---|---|
| C1 | High | An agent could replace notes it does not own with no card: a card tap counted as the person's word, and any recorded change counted as evidence | Only a typed message is a person's word; evidence must be about that note; a person's, pinned or rule note from an agent's chat is always a card; no pin passed on |
| C2 | High | `record_decision` recorded the model's words as a named person's decision | Only in a typed turn, only with that person's own words and figures, recorded as the agent's note of their message |
| C3 | Medium | A replacement nobody approved still marked the old note and loaded the new one | No effect until approved; rejecting undoes it; at most 3 waiting |
| C4 | Medium | The upgrade let an agent spend on its own up to a higher cap than a person gave it | The lower cap binds |
| C5 | Medium | Email subjects and event titles reached other chats and the live map | Outside actions are names only in both feeds |
| C7 | Low | Task titles and names reached "Right now" unscreened | Screened; a failing one shows as its id |

### R: second pass over phase 33 and the fixes

| | Severity | Finding | Fix |
|---|---|---|---|
| R1 | High | A member could use another person's lent connection by handing work to that person's agent | An agent uses a lent connection only for work its lender (or the person the loan is for) asked for; a task made on core's Issues page gets none; anyone else's assign_task is a card for the agent's person |
| R2 | Medium-High | The A2 fix missed instructions, mission, schedule and tools under Automatic | Nothing applies at once for someone who may not change the agent; the whole call is an admin's card |
| R3 | Medium | A loan followed the agent's tag, not the person it was meant for | A loan records the agent and its person; it waits if either changes; approving lends only for the agent's own person, and the card says what it lends; removing a tool or renaming drops the loan |
| R4 | Medium | Answering a card in someone else's chat ran as the answerer, with their connections and notes | It runs as a turn tethr starts in that chat, naming who answered; personal notes load only in the person's own chat |
| R5 | Medium | Agent answers reached everyone through task comments and run summaries | Tasks get a neutral line and a link; run text only for someone who may read that chat |
| R6 | Medium | An admin could move a login (and its connections) to another person | Named once by an admin; after that only its own person hands it on; the computer's login and the company chat are pinned to their first owner |
| R7 | Medium | The memory tool changed notes the Memory page keeps for admins | A person's, pinned or rule note changes at once only for an admin, its saver or the person it is about; otherwise a card |
| R8 | Low | Implied loans at boot checked one admin, not one person | Only on a team of exactly one person |
| R9 | Low | A retry on a lighter model changed a shared chat's model | Only the owner or an admin changes it; anyone else's retry runs once on it |

## Still open (Low, or a decision for the owner)

- **An agent's own mode above the company's** (part of A3) was deliberately not capped: it would break
  decision 69 (an agent's own settings may go past tethr's own, e.g. the paid-ads agent on Google Ads
  while tethr is Read only). Every way an agent's settings go up is now an admin's, so it is always an
  admin's choice. Owner to confirm.
- **The default "inside the company" address** in `integrations.ts` names the owner's company. Changing
  it alters behaviour on an install that never saved its own list. Recommended: a boot step that writes
  the old default into an existing install's settings when they have none, then an empty default.
- A follow-up re-sent after a hold answers in the app only, not in its Slack thread.
- A demoted first admin keeps the company's original chat, and company work (check-ins, the daily
  review, ideas) still lands there.
- An agent's person picked by position can still change when someone joins (its loans stop; nothing
  else moves).
- A task created on core's Issues page by a lender gets no lent connection (tethr can't tell who edited
  it since); hand the agent work through tethr.
- Core's Claude adapter marks a login signed out by scanning output text; cosmetic, core file not edited.
- "Only the newest turn's card has buttons" is a UI rule, not a server one.
- Pre-existing and unchanged: `docker/docker-compose.yml` defaults `BETTER_AUTH_SECRET` and exposes
  Postgres with default credentials; the spend check-and-record race (audit 2026-11-11 M9).

## Not verified against the real thing

No real Claude, Slack, Stripe or Google call was made; the container image was never built. Each of
these was tested with stand-ins. The manual steps (`docs/tethr-buildout/MANUAL-STEPS.md`, C6g to C6o)
are the first real checks.
