# Tethr build — decisions log

Branch: `mark-sandbox` (local only). Date started: 2026-06-11.

## Baseline

- Upstream merge-base (paperclipai/paperclip): `68f4eb6b967fb1583396006187434920df6ca037`
- Fork HEAD at build start: `436dc2b7` (tethr reskin phase 12)
- Toolchain: Node v24, pnpm 9.15.4, Vite 6 / React 19 / Tailwind v4, Express 5, Drizzle ORM,
  Postgres (embedded for dev, external via `DATABASE_URL`, docker-compose provides Postgres 17)

## Stack and shape decisions

1. **Build inside the fork's existing seams, not a parallel app.** The BUILD-PROMPT sketches
   `tethr-server` / `tethr-shell` / `tethr-addons` directories; this fork already *is* the
   Tethr shell (12 reskin phases) and Paperclip core already provides companies, agents with
   `reportsTo`, heartbeat runs, cron routines, approvals, budget policies, cost events,
   activity log, and a `StorageService` with local-disk + S3 providers. Rebuilding those
   in a side app would duplicate the engine and break the "thin shell, rich edges" rule.
   Tethr code lives in clearly separated modules instead:
   - `packages/db/src/schema/tethr_*.ts` — additive tables
   - `server/src/tethr/**` — all Tethr services (routing, drive, gating, llm, seed)
   - `server/src/routes/tethr.ts` — one route module
   - `ui/src/pages/tethr/**` + `ui/src/components/tethr/**` — all new screens
2. **DB = Postgres via Drizzle with generated migrations** (matches core exactly; SQLite
   rejected). Local dev uses the embedded Postgres core already ships; `docker compose up`
   provides Postgres 17 for the containerized path. Cloud swap = `DATABASE_URL` change.
3. **Storage**: file bytes go through core's `StorageService` interface
   (`local_disk` default → `s3` by env, already implemented in core). Tethr adds the
   *Drive* metadata layer (folders, versions, tags, permissions) in `tethr_drive_*` tables,
   keyed by provider object keys. Future GCS/S3 = implement provider + env switch; callers
   untouched. Local bytes live under `.tethr-data/storage/` (env-configured, gitignored).
4. **LLM**: `LLMProvider` interface in `server/src/tethr/llm/`. `ClaudeProvider` used when
   `ANTHROPIC_API_KEY` is present; otherwise `MockProvider` returns deterministic,
   realistically-shaped output (routing decisions, leads, replies, briefs) so the entire
   product is demoable offline. No keys hardcoded.
5. **Agent execution**: a real server adapter `tethr-llm` registered through the adapter
   registry (the documented seam). Heartbeats/routines/run-now/cost events therefore flow
   through core machinery unmodified. The adapter runs the classify → route → do loop and
   returns resultJson + usage.
6. **Approval gating**: gated outputs are `tethr_outputs` rows with status `gated`; each
   gets a core `approvals` row (type `tethr_output`). Publish transitions are *only*
   performed by the gating service after the linked approval is `approved` — a hard block,
   not advisory. Reject / request-changes flow back to the output status. Every decision is
   written to the core activity log (audit).
7. **Subagents are Tethr rows, not core employees** (matches the bundle manifest: "config
   inside agent, not separate employees in v1"). `tethr_subagents` carries the full
   fine-tuned spec (route-when, reads, steps, output, guardrails, done, escalation).
8. **Divisions are first-class** (`tethr_divisions`), CEO → division head → agents.
   Growth seeded fully; Engineering/Tech, Reliability/Errors, Customer Feedback/Support
   seeded as ready-to-fill shells (head slot + empty agent slots), so adding a division is
   data, not architecture.
9. **Seed source**: the importer reads the bundle at `TETHR_BUNDLE_PATH`
   (default: Mark's Drive path) for agent ROLE/ROUTING/subagent markdown and copies them
   into Drive storage. A vendored compact org spec (`server/src/tethr/seed/wandr-growth.ts`,
   derived from `import/wandr-growth.company.json` + FINE-TUNING-SUMMARY) makes the seed
   fully self-contained when the Drive bundle is absent. The live bundle is never written to.
10. **Naming (brand kit surfaces)**: Console (Helm), Queue (approvals), Drive (files),
    Runs, Budgets, Audit, Company. "Ledger"/"Beacon" surface names from the brand kit were
    skipped — they collide with agent codenames.
11. **Sonar's Slack delivery** is a `Notifier` interface: in-app notification center is the
    working local implementation; `SlackNotifier`/`SmsNotifier`/`EmailNotifier` are stubs
    behind the same interface (mock locally, listed in MIGRATION-NOTES.md).
12. **No live integrations touched**: no Google Drive, no Slack, no Google Ads, no GA4.
    Tailwind (ads) + spend paths are execution-gated and mock-only.

## V2 decisions (operating-grade build, 2026-06-12)

13. **Tool registry with per-subagent allowlists** (`server/src/tethr/tools/`): every
    subagent gets `drive_list`/`drive_read`/`recall_memory`; web reach (web_fetch,
    reddit_scan, cdc_scan) and tracker writes only where the spec's `reads` call for
    them. `drive_write` is restricted to `/state/` + `/scratch/` — publishing still
    only happens through the gating service, so tools cannot bypass the hard gates.
14. **Live fetch is flag-gated** (`TETHR_LIVE_FETCH=true`, on for Mark's instance) with
    deterministic fixtures otherwise. Live CDC RSS works; **Reddit returns 403 to
    unauthenticated clients** — reddit_scan degrades to fixtures gracefully; cloud team
    can add read-only OAuth creds later. Rate limit ~1 req/s, honest User-Agent, GET only.
15. **Agentic loop on both providers**: ClaudeProvider runs the real tools API loop
    (8-turn cap, forced final answer at cap); MockProvider runs a deterministic scripted
    loop so tests/offline demos behave identically run-to-run. Every tool call is a
    `tool` hop on the route run.
16. **Trackers are versioned JSON in `/state/`**, not markdown tables: a single
    atomic `putFile` per advance = the locked-tracker problem from the bundle resolved
    by version history instead of lock files. Approve-publish appends the dedup log and
    flips the claimed row to published (topic/slug heuristic match, noted).
17. **Revisions**: `request_changes` auto-triggers a revision (`TETHR_AUTO_REVISE=false`
    disables; manual button exists). v(n+1) links to v(n) via `revision_of_id`
    (migration 0088) and re-enters the same gate.
18. **Plans**: Helm asks the provider for a multi-agent sequence before single-agent
    classification; the three worked examples from ROUTING-MODEL.md are the mock's
    canned plans. Steps share results forward; spend/clinical steps still gate.
19. **Live console = async route + poll** (650ms) rather than new websocket event types
    in shared — keeps the core LiveEventType union untouched. Console paces hops at
    350ms so the chain is watchable; heartbeat/run-now paths stay synchronous.
20. **Digest** is a heartbeatMode on Helm's adapter config (5 PM routine), not a fake
    subagent — Helm is a router and a reporter, never a producer.
21. **Export carries state, not history**: org + specs + memories + outputs + drive
    files (≤256KB each, base64). Import restores drive + company-wide memories into an
    existing company; full org remapping stays a cloud-importer task (documented).
22. **Core company remove() fixed** (the V1-documented bug): cost_events before
    heartbeat_runs, routines/budget-policies added, tethr tables cleared first (their
    CASCADE + SET NULL mix trips Postgres RI checks when agents delete mid-transaction).
    Regression-tested in tethr.test.ts. This is the one substantive core change; it is
    upstreamable as written.
23. **Upstream merge drill** (2026-06-12, vs upstream/master `d9ea1bf9`): 24 conflicted
    files, zero in `tethr` files. Conflicts are reskin-era styling + the logged
    registration points (.gitignore, shared/index.ts, Sidebar, companies.ts,
    migrations journal) — all one-liner shape, as designed. Drill aborted cleanly.

## Phase 18 decisions (Tethr v1, chat-first — 2026-11-07)

24. **Outward connector actions follow the Integrations modes** (Mark's decision,
    2026-11-07). The old hard boundary "Internal-only output. Nothing auto-publishes" is
    replaced: each connector runs in **Auto** or **Approval required** per the Integrations
    page. **Always ask, regardless of Auto:** money (every Stripe write, all of Mercury),
    anything public-facing (including email to external recipients), and anything medical.
    **Never PHI.** Nothing auto-merges; the gating hard-block on `medical`/`public`/`spend`/`pr`
    outputs is unchanged. CLAUDE.md "Hard boundaries" carries the wording.
25. **Fresh start: archive the nine specialists, keep only @tethr** (Mark's call,
    2026-11-07 — barely used: @tethr handled 35 of the last 100 requests, the others 1–9 each;
    @ceo in an error state). **Archive, not delete:** paused with `pauseReason "archived: fresh
    start"` (never terminated — terminated agents can't be resumed), routines paused + triggers
    off (plus @tethr's "Weekly growth review"), @tethr's routing rows to them stripped. Everything
    changed is stashed in the instance-dir `tethr-archive.json` so `restoreSpecialists` puts it
    back exactly; the file doubles as the run-once boot marker, so a restore survives restarts.
    The specialist seeds + growth workflows no longer auto-run — opt back in with
    `TETHR_SEED_SPECIALISTS=true`, which also skips the boot archive. Routing falls back to
    @tethr for any paused/archived target. Rejected: deleting the agents (loses the parts bin
    and history) and terminating them (one-way in core). No core files changed.
26. **Tethr adapter returns `costUsd` top-level** as well as in `resultJson`. Core
    `heartbeat.updateRuntimeState` bills `result.costUsd`, so live heartbeat/task runs had been
    recording $0 spend against the budget hard-stops. Tethr-only fix (`adapter.ts`).

## Phase 23 decisions (tethr runs a team — 2026-11-08)

27. **tethr spins up its own agents** (Mark: "a new Hermes/paperclip hybrid"). A team agent is
    a real Paperclip agent (core agents row, profile, hard-stop budget policy, a routine when it
    has a schedule) that works tasks as Claude session turns in its own chat thread, inside a
    connector allowlist, with no shell. tethr creates agents, assigns tasks and gets reports
    back; agents can't create agents or assign work (depth 1, like Hermes subagents). Rejected:
    reviving the archived classic-engine specialists (they ran through the old routing engine,
    with no connectors and no memory of the conversation).
28. **New agents: "Ask me" or "Automatic"** (Integrations → Team; Mark: "can be set to
    autonomous or manual approval"). Ask (default) = an approval card for every new agent and
    every change. **Automatic is Mark's explicit, standing go** for tethr to create agents and
    switch their schedules on, within the team's limits (max active agents, a monthly budget for
    the whole team); past them it falls back to a card. For team agents this replaces the
    hard gate "enabling any heartbeat needs an explicit go" only while Automatic is on; an
    approved card is that go under Ask. **Raising an agent's budget or runs always asks** (a
    `spend` card, Mark's standing budget rule); pausing never needs approval.
29. **Delegation needs no approval** (Mark's answer): `assign_task` runs within the agent's
    daily run cap (default 4, max 12), 3 open tasks, its budget hard stop and the usage throttle.
    Anything outward an agent tries still follows the Integrations modes, and its approval card
    DMs the agent's owner.
30. **Reports go to the main chat and to the right person** (Mark: "agents should report to a
    Slack ID based on setup and relevance"): a card + note in the main chat, the bell, and a
    Slack DM to the owner (overseer roster role, inferred from the agent's job; else the admin;
    else #tethr). Slack carries only the headline and the agent's one-line "Slack summary",
    never the report. No core files changed.

## Phase 24 decisions (tethr is the brain — 2026-11-09)

31. **Framework only; nothing new runs on its own until switched on** (Mark: "The previous
    work added agents I didn't want. I want everything to be done inside tethr. We're just
    building the framework."). The three agent proposals a build-time "Propose a starting team"
    run left in his chat were withdrawn (status rejected, `meta.withdrawn`, logged as a system
    action) and tethr was told in a note. Builds never propose, create or run anything on Mark's
    instance; verification happens on a throwaway copy.
32. **Teams go two levels deep** (Mark: "sub-agents like one just for keywords, one to look for
    strategies"): tethr → a lead → up to 4 sub-agents. A lead's sub-tasks are core child issues of
    its task, so core wakes it to roll up; sub-agents report to their lead, and only the lead
    reports to tethr. Sub-agents get a subset of their lead's tools and follow the same approval
    setting. Rejected: unlimited depth (cost and accountability blur).
33. **tethr's own turns (check-ins on reports, a daily review) ship switched off** and are
    bounded by a daily cap and the usage throttle. Switching one on in Integrations → Team is
    Mark's go for those turns (the "enabling any heartbeat needs a go" gate).
34. **Approval DMs fall back to the company admin's Slack ID** when nobody is set for the role
    (Mark: "If it needs a permission it can buzz me"), and link to the card when tethr has a
    public URL. No core files changed.

## Phase 25 decisions (Hermes is tethr's memory — 2026-11-09)

35. **tethr stays the main product; Hermes is its memory layer, on the subscription** (Mark: "I
    want to use tethr as our main thing but you can use hermes as the memory layer. We need to
    utilize it but stick with the subscription style not API for now"). Hermes stores tethr's
    notes, keeps every chat turn searchable and holds the skills tethr learns. Claude Code on the
    subscription does all the thinking. **tethr never runs a Hermes turn, so Hermes never calls a
    model**: Hermes's own Anthropic login would bill Max extra usage (Pro can't use it), and any
    other provider bills per token. Enforced, not just intended:
    - The helper calls only Hermes's data functions: the memory store, session import/rename,
      read-only search and skills.
    - It runs with an environment that holds no keys.
    - tethr's profile has no provider, `adopt_external_logins: false`, background review off and
      consolidation off.
    - `tethr-hermes.test.ts` fails on an agent entry point and asserts 0 tokens on a real Hermes.
36. **A dedicated profile per company (`tethr-<prefix>`), apart from Mark's own Hermes.** His
    Hermes runs model turns on OpenRouter/Nous, and sharing would let those turns read and
    rewrite Wandr's memory on per-use billing. tethr writes the profile folder and its config
    itself rather than using `hermes profile create`, which can seed a model from the default
    profile.
37. **Memory.md is now a read-only copy.** The chat saves with the `memory` tool (Hermes's
    entry format and checks). CLAUDE.md renders the entries every turn. Without Hermes, a
    built-in store keeps the same entries, with no search and no skills. The old free-form
    Memory.md is turned into entries once and backed up outside Drive.
38. **Indexed: the person's message and tethr's answer only.** Never tool results (raw email or
    Slack) and never private turns. An agent's recall searches only its own chats (a lead's
    also covers its sub-agents'). A recall taints the thread like a connector read.

39. **After the independent review (2026-11-09): memory changes are checked in one place, and
    nothing is dropped silently.** `changeMemory` is the only way in. A note that can't be saved
    during a switch or a migration waits on the Memory page with its reason. An agent adds notes
    and changes only its own (Hermes's rule for its own background workers). A private turn only
    reads.
40. **tethr may start Hermes's background service, and that is a switch.** A session write needs
    the service; when it's down Hermes starts it, and it then runs whatever the owner set up in
    their default profile. Default on, because a Hermes installed only for tethr has nothing else
    to run and would otherwise never index. Off for someone who stops their own Hermes on purpose.
41. **The health check is a tripwire about a person, not a word list.** The business is travel
    medicine, so health words must pass. A sentence has to tie one person (a name, "the patient",
    he/she, contact details) to a health detail. It runs on the Mac before text is saved, indexed
    or, from phase 26, sent to Jev.

42. **Only a company admin drives the chat brain from Slack** (phase 26.1). The chat brain runs
    with the admin's own claude.ai connectors, and reading with them needs no approval, so a
    teammate's Slack message would read the admin's mail and files. Teammates keep the classic
    engine until each person can have their own access.
43. **A channel never gets connector data** (phase 26.1). A Slack channel thread can be read by
    everyone in it, Slack Connect guests included. Once a chat has read a connector (or used
    recall), its answers in a channel go to the asker by DM, with a one-line note in the thread.

## Phase 30 decisions (memory and route guards)

Numbered M1 to M9 so they can't collide with the other half of Phase 30 (built in parallel).

M1. **A save is never dropped.** An agent's note that nearly matches someone else's used to be thrown away
    while the tool said "updated". It is now kept as the agent's own note, and the older one is replaced
    (on evidence) or marked. The tool reports each change on its own line, and a refused one says so.
M2. **Replacing someone else's note needs evidence in the same turn**: a person's own message started the
    turn in that chat, or the change feed recorded a change in it. A note a person saved needs the first
    kind. Without evidence it is a card. The rule applies to tethr's own chats too when the note isn't
    tethr's (tethr can still patch any note, as before; `replaces` is stricter because it retires one).
    Replacing your own note needs no evidence: its saver could have changed it anyway.
M3. **The replacement card is `destructive`, not `org`.** It reuses the tidy's `memory_change` card and
    apply path, but an `org` card is applied without a person when the agent is on auto-approve, which
    would undo the evidence rule. `destructive` is structurally outside auto-approve. Cost: the bell's
    title says "destructive (file archive) output" (wording in gating.ts, not changed here).
M4. **Marks never edit text.** A note that states a different figure for the same thing as a newer note or
    a recorded change is marked "may be out of date since …: why". The matching rule is conservative (same
    or unplaced area; an id or two subject words in common; a rate, a budget-like amount or a count that
    differs), because the model reads a false mark as a reason to check, and a false edit as a fact.
M5. **The live-source stamp is worked out when a note is shown, not written into the note.** The brief
    asked for a suffix on save. Shown at render it reads the same to the model, also covers notes saved
    before this (the note behind the incident), and leaves the text alone, so near-duplicate matching,
    patch-by-quote, the status score and Hermes's character budget are untouched.
M6. **The newer figure is never the one curation moves out.** A note that updates a loaded note is held
    in every turn with it. Under pressure with evidence in the turn, the loaded older note is retired as
    replaced; without evidence both stay and the older one carries its mark. A mark alone never pushes a
    note out of every turn (a false mark must stay cheap).
M7. **`agentMemoryRefusal` was removed, not wired.** It was never called; `mayChange` in the notes service
    already holds an agent to its own notes for patch and remove, and is now tested through the tool.
M8. **No boot sweep of existing notes.** Checking every note against newer ones runs when Sage tidies
    memory (a person's button, or Sage's schedule when it's on), not on its own at startup, so a build
    never marks a live instance's notes by itself.
M9. **The agent-reachable routes are people-only, not admin-only.** Roles arrive in a later phase; this
    closes the gap where an agent's key could switch on its own auto-approve, change who approves from
    Slack, pause the agents or clear the bell.

## Phase 26.9 decisions (the growth map — 2026-11-09)

44. **A level is evidence, never a setting.** Each of an area's six unlocks is worked out on every
    read from what exists: an audit tethr recorded (a score), a connection tethr has actually seen,
    three notes or skills, a linked goal metric, an active agent or a switched-on schedule, and a
    number on track over two measurements (or an audit up 10 points). `map_area` records an audit
    and links; nothing, tethr included, can write a level. So levels drop when the evidence does.
45. **A connector counts as connected once tethr has seen it on a real turn**, not when its mode
    merely isn't Off (Setup's checklist is looser). claude.ai connectors can't be probed headlessly,
    and "Ask" is the default for every connector, so mode alone would equip areas with tools that
    were never connected.
46. **The keyword rules are a fallback, and a tie places nothing.** tethr names the area when it
    saves a note, skill or audit; a note without one is placed only when one area's rules clearly
    win. A metric is sorted by its name and goal only (its method names the tool that measures it,
    which would pull everything toward Measurement).
47. **The map in CLAUDE.md holds only computed text** (area names, levels, unlocks, playbooks),
    never a saved note or audit summary, so nothing saved can pose as an instruction there. The
    growth_map tool returns saved text marked as data.
48. **One number or agent counts in one area, and agents only audit their own** (after the
    independent review). Links are exclusive (linking a metric or agent to an area unlinks it
    everywhere else), only tethr's own chats link or set the focus, and an agent records audits only
    for the area it's placed in. A number proves an area only once it has moved off its baseline and
    was on track at each of its last two measurements; an audit rise counts only across a week or
    more. Otherwise one on-track metric, one agent, or two audits in a row could lift the whole map.

## Phase 26.2-26.6 decisions (Jev decides, tethr files and learns — 2026-11-09)

49. **One migration for three tables** (0097), not one each as planned: they shipped together, and
    the lessons' review verdict came as 0098.
50. **The backtest is the record, not a replay.** The record never stores the content Jev judged, so
    "would have got 46 of 50 right" is how often its pick was what a person went with, overall and
    above its confidence bar. Automatic needs 20 answers and 90% right.
51. **Jev never sees what a person must see first.** A person's health details, a card number or a
    key stops a file (or a report, a Slack conversation, a lesson) on the Mac; nothing is sent.
52. **The Inbox copies chat uploads and never deletes.** "File this" sends a copy (the chat keeps
    its own); moves are `fsMove` inside 00 Tethr, never into the Inbox, the archive, the workspace or
    a hidden folder. People are told a file's name and folder, never its content.
53. **Only a person applies a lesson.** Jev scores; tethr and agents propose; the ideas pace limits
    the learner's cards; applying writes memory or a skill through the same checks as everything
    else, and retiring takes it back out.
54. **The learner works in a sealed room.** Own folder outside the Drive, no memory, no connectors,
    no team tools, no skills, no user settings (`--setting-sources project`), web search and public
    pages only; the runner's deny rules, the hook gate and the tools endpoint each enforce it.
55. **Agent reports are held only when earned.** report.urgency starts Off; on Automatic a "can wait"
    above the bar holds only the Slack DM (the card, the bell and the daily review still have it).
56. **tethr's own actions don't prove themselves.** An automatic decision counts toward its kind's
    confidence bar only after the week to undo it has passed, and a held report stays an open
    question until a person answers it on the card (independent review, 2026-11-09).

## Phase 27 decisions (first-run fixes — 2026-11-10)

57. **Setup ends in the chat.** The forms come first (company, focus, connections, rhythm, on its
    own); the goals interview is last and starting it completes setup. A setup that's "done" no longer
    waits on a Finish button, so the chat never says "finish setting up" to someone who came from it.
58. **A question is a card, and it grants nothing.** `ask` puts a yes/no or a choice in front of the
    person with buttons. The answer goes into the chat as their own message and the next turn acts on
    it; anything outward still gets its own approval card. Text on the card is plain text.
59. **A missing connection stops the agent, not the conversation.** An agent's `needs` are checked
    before any turn. Missing and not waived: no turn, nothing spent, one card with the fix. "Connected"
    is checked, not believed; a need the agent raised against something tethr thought was on is cleared
    only by a person. A lead's missing need holds its sub-team. tethr's own chat gets the card with no hold.
60. **One list of what waits on a person.** Approvals, questions and missing connections are "Needs
    you": the chat's pill, the page (the Queue, renamed, same address) and the sidebar count read the
    same route.
61. **Slack never reaches the old engine while the chat engine is on.** An unrecognised sender is told
    so. Linking a Slack account to the admin is one tap only when Slack says the account has the admin's
    email; a display name is never treated as proof (whoever is linked drives tethr as the admin).
62. **A queued message is the person's until it starts.** It can be edited (its files stay) or removed
    (the row is deleted: it never ran). Turns tethr started aren't editable.
63. **Icons follow the job** and use only core's agent icon names, so the sidebar and tethr's pages agree.
64. **No core edit to hide Paperclip's "no workspace" line.** It's in a busy upstream file; tethr's own
    line on the run page explains it.
65. **What only a person can do comes as a checklist, not prose** (Mark, 2026-11-10, after tethr explained
    in paragraphs how to set up a Google Ads campaign it couldn't create). The `checklist` tool makes a card
    the person ticks off; the last tick is sent into the chat as their message so tethr checks it took.
    It grants nothing and touches nothing outside tethr. "Not now" puts it away with a note, no turn.
66. **Playbooks are loaded, not just listed.** A small-budget ask came back as five ad groups; the paid-ads
    skill was installed but never loaded. CLAUDE.md now has a "## Playbooks" section above "Deciding"
    (installed skills per area, "load it in that turn and follow it, say which"), plus a budget-fit rule
    (a small budget or first test = one channel, one campaign, highest-intent targets, grow on results).
    An agent's identity names the playbooks for its job's area (`playbooksForJob`, the growth map's
    keyword rules). The sealed learner gets neither.
67. **Every connector can be autonomous or ask, per kind** (Mark, 2026-11-10). Under Automatic, spending,
    reaching outside people and deleting each have "Ask an admin" (the default, today's behavior) or
    "Automatic". Automatic spending needs a monthly cap that tethr checks before every call: against
    the account where it can read it (Google Ads), else against what its own calls committed this month,
    and a call with no readable amount asks. Medical always asks; ad accounts never delete. This replaces
    the fixed always-ask list for money, public and destructive, and Mercury's Auto cap.
68. **Google Ads can make changes, through the same gate.** tethr's own `ads_*` tools are the connector
    "Google Ads" (Read only by default). New campaigns start paused; turning one on or raising a budget
    is spending. A person's edit in Google Ads within 14 days makes a card instead of being undone.
    Mark's instance: Google Ads set to Automatic with spending on "Ask an admin" and no cap, his call.
69. **Settings live on each agent; a lead's cover its team** (Mark, 2026-11-10). Integrations keeps what's
    connected (Off is off for everyone) and tethr's own settings. Each agent has a mode per tool (Read only,
    Approval needed, Automatic) and the three kinds under Automatic, set in its pane. New agents start on
    Approval needed; tethr can propose modes, but anything that lets an agent do more on its own is a
    person's call (a card, or the person's own edit). Agents made before this follow tethr's settings until
    their own are set.
70. **The learner studies in sealed rooms, and private data never meets the web** (Mark, 2026-11-10: "I don't
    need a bunch of MD files. It should be observing… and applying this information in the form of skills").
    One study is three fresh, unsaved turns, each with its own folder, CLAUDE.md and tool list: plan (what's
    been happening in tethr, goals, skills, memory; no web), research (the web, and only the topic and
    questions; nothing private), apply (the findings next to what tethr knows; no web). Only the topic and
    questions cross, after a screen (no emails, links, long numbers, masked details, health details, keys,
    instructions). The runner, the hook gate and the tools endpoint read one room table (sandbox.ts).
71. **The learner applies skills itself, under that rule.** Its skills save on their own by default (Ask first is a
    setting), checked first (no instructions, health details, keys or medical claims; links only to the
    study's sources), with Undo. It changes on its own only skills it made; a change to one tethr or a person
    saved is always a card. This replaces "only a person applies" for the learner's work; lessons from tethr,
    agents and people keep their old flow.
72. **The learner watches at a pace a person sets** (Light, Steady, Aggressive or Custom: how often, how many a day,
    whether it may go deep, picky or eager). A study someone asks for skips the pace's cap but not the ceiling
    of 10 a day. What it watches is a server-built digest of people's own messages (masked), where tethr
    struggled, goals behind pace and what tethr knows: never tethr's answers, tool results or the Ideas chat.
73. **Skills work without Hermes.** The built-in memory store has a skills folder, so skill_view, skill_save and
    the learner's skills work on either store; recall still needs Hermes. Every agent can open a skill.
74. **A budget is a setting; skills are foundations.** tethr says where a figure came from, sizes plans to it and
    names the next step up; skills put numbers in tiers or ratios and never hold company figures. A "review the
    skills" job (no web) checks every skill holds as the company grows and rewrites the narrow ones.
75. **Memory has no ceiling; the notes table is the record** (Mark: "I don't want a cap like this… working for months
    and keep learning"). Every note lives in `tethr_memory_notes` (Postgres full-text search). Hermes's MEMORY.md /
    USER.md (or the built-in files) hold a curated always-loaded part; saving never fails for space, curation never
    deletes, and the notes about a message are added to its turn. Hermes still holds past conversations and skills.
    Hermes Holographic was not used: a community plugin made for Hermes agent turns, which tethr never runs.

## Phase 29.1 decisions (model, effort and a cost meter, 2026-11-12)

Numbered E1 to E9 so they can't collide with the other work built at the same time.

E1. **The model and the effort are decided apart.** Each takes the first setting that names it (chat,
    agent, lead, row, default), so an agent with only its own effort still follows its lead's model.
    `why` names the source of each part. Deciding them as one unit would make "Low effort for this chat"
    silently pin the model too.
E2. **An agent's chat has no pick of its own.** Every turn in an agent's thread is the agent's work (job
    `agents`), a person's message included, and the per-chat route answers 409 there; the chip edits the
    agent's setting. Two settings for one thread would flip its model between a task and a message, and
    every flip starts its session over.
E3. **A model change starts a fresh session; effort never does.** As planned: the saved session records
    its model and is resumed only on a match, else the turn takes the recap path. A session saved before
    this counts as made with the chat default, so nothing resets on upgrade. The cost is real where two
    kinds of work share a thread: check-ins and the daily review run in the main chat, so a `scheduled`
    row on another model starts the main chat's session fresh each time. The row says so; the default is
    "same as chat". The spike that could relax this (does `--resume` keep the conversation on another
    model) needs real Claude and wasn't run.
E4. **A private turn is `quick` and a study step is `study_<room>` by where they enter the runner**, not
    by what the caller says, so neither can be mislabelled into a heavier row. Callers name only
    `scheduled`. (The brief listed `watch.ts` and `learn/study.ts` as callers that name their job; their
    entry points do it for them and those files are unchanged.)
E5. **A heavier model is a `spend` card, part by part.** With `update_agent`, the part within the limits
    (at or below the chat's tier, effort up to High) applies at once and the heavier part goes on a
    `team_change` card with sensitivity `spend`: it uses up the shared limit faster, and `spend` is
    structurally outside auto-approve where `org` is not. A model whose tier tethr can't tell counts as
    heavier. A new agent asking for one is a card even under Automatic (sensitivity `org`, like a proposal
    with a tool on Automatic).
E6. **`run_meta` keeps both the model asked for and the one reported.** The turn line shows what was
    chosen ("Sonnet"); the price and the by-model breakdown use the full id the run reported
    ("claude-sonnet-5"), so the meter stays right when a short name starts pointing at a newer model.
E7. **Two answers for an unknown model.** The cost meter says "no price" (null) and counts those turns
    apart; the classic engine's `rateForModel` still returns a Sonnet-class rate, because its budget hard
    stops need a number. Its existing tests are unchanged. Sonnet 5 on the classic engine now prices at
    2 / 10 instead of 3 / 15 (the current price).
E8. **Haiku's long-prompt price is decided per turn, by its largest prompt.** A turn's totals aren't
    split by call, so a turn with any prompt over 100k tokens is priced at the higher rate throughout: an
    upper bound, on the one model where it applies.
E9. **The quick-check default is a default row, not saved data.** `quick: Haiku, low` lives in
    `TETHR_DEFAULT_JOB_CHOICES`; a saved empty row means "same as chat". So the default can change later
    without rewriting anyone's file, and "same as chat" is still expressible.
## Phase 30 decisions (one truth, shared facts)

Mark, 2026-11-12: "one agent changed budget to 900 but my main tethr thought budget was higher so there
needs to be even better synergy between the agents." Plan: `tasks/enhancement-2026-11-12.md`, Phase 30
items 1-3 and 5-7. Numbered 30.x so they don't collide with the memory lane built at the same time.

- **30.1 The change feed is a table, and the connector log stays beside it.** `tethr_changes` (migration
  0100) is the one record every reader shares: it's in the database, so it's backed up and survives a
  restart. The older connector log (`tethr-connector-changes.json`) was kept, not moved: it holds a call
  from the moment the gate lets it through, before anyone knows whether it worked, which the month's
  spending check needs; the feed holds only what actually happened. A call joins the feed once it's known
  to have worked. The log's store is in the reset list now (it was missing).
- **30.2 A change is told as a note, never as a wake.** A chat that should know gets a line on its next
  turn; nothing starts a turn. Waking tethr on every change would spend a turn per change and could loop
  (a turn changes something, which wakes a turn). The check-in and the daily review, which a person
  switches on, are where tethr acts on what changed. A plain change in a tool that can't spend or reach
  outside is recorded but told to nobody, and at most twelve change notes wait per chat.
- **30.3 The approved budget is the cap the gate already enforces, one per connection.** No new store: it's
  `autonomy.spend.monthlyCapUsd` on the connection in Integrations. An agent's own cap is replaced by it
  wherever settings are read, so tethr and an agent can't be held to different figures on one account; a
  cap typed in an agent's sheet writes the connection's. A cap that lived only in an agent's settings is
  moved to the connection at boot: the lowest one where several differ, so nobody may spend more than a
  person had allowed.
- **30.4 A raise is always a card; lowering applies at once.** `set_budget` from tethr or a lead. Raising
  what may be spent rides the money gate (`spend`), which never auto-approves; lowering only ever makes
  more calls ask. Sub-agents and solo agents can't set a budget: they tell their lead or ask a person.
- **30.5 Only ad accounts have an enforced owner.** Ownership is worked out for any connection (and shown on
  Integrations), but it holds others back only where one agent runs the thing: an ad account. Several
  agents can send mail or read Stripe without stepping on each other. Naming an owner only ever restricts
  the others, so tethr may do it at once; a lead may not (it would be choosing itself).
- **30.6 "Someone changed this" looks at the latest change, by team.** The Google Ads check for a person's own
  edit is unchanged. Beside it, a change to a campaign or ad group asks when the latest feed change to it in
  two weeks was by another team (a lead and its sub-agents count as one; tethr is its own). One approved
  change takes it over, so an owner isn't asked for two weeks after every approved change by someone else.
- **30.7 `record_decision` is trusted only as far as a person's own turn.** It works only in a turn a person
  started with their own message in that chat, is screened for instructions, health details and keys, and
  changes nothing by itself. It's attributed to the person, with the agent that recorded it kept in the
  record. A model could still misreport what was said; the guard is that a person was in that turn to see it.
- **30.8 "Right now" is company-level and never slows or fails a turn.** The same text in every chat, like the
  rest of CLAUDE.md, so turns side by side can't conflict. The account read is cached ten minutes and dropped
  the moment tethr records a change to that connection (the incident needs the very next turn to be right),
  waits at most four seconds, and says so when it fails instead of showing an old figure as current. A
  person's own message to an agent never appears there.
- **30.9 Words that travel are checked.** A change's summary is read in every chat. An outside connector's
  summary has addresses and long numbers masked and is left out when it names a person's health detail;
  any summary that reads like an instruction to tethr is replaced by a neutral line, with the change, its
  actor and how it happened kept.
- **30.10 `changedInRun` is answered from memory.** A turn's token and its Claude process live in this
  server process, so "did this turn record a change" never needs to outlive it; no query, no module-level
  database handle. The other two feed functions take `db` like the rest of tethr.

## Phase 30b decisions (the live team map)

Mark, 2026-11-12, on a Claude Code plugin that draws a live map beside the chat: "I found this and love the
UI for tethr on the team." Plan: `tasks/enhancement-2026-11-12.md`, Phase 30b.

- **30b.1 The idea, none of the code.** The stations and the reading rules follow alexeyw/lot-map (MIT),
  credited in the classifier's header. Nothing was copied: tethr's sessions are headless (no pane to draw
  in), and a plugin there would receive every tool call's full input.
- **30b.2 One classifier, in `packages/shared`.** `tethr-activity.ts` is imported by subpath, so the shared
  package's index (a core file) is untouched. The server names a connector with the gate's own helper
  (`parseMcpTool`); the browser passes the label the server already wrote on the hop. Both read a step
  through the same rules, so the Team map and a chat's map can't disagree.
- **30b.3 Names only, by what is read, not by filtering afterwards.** The feed's queries never select a
  turn's answer; of a request they select its first 120 characters, read only to tell a task from a roll-up
  or a check-in. A card is described by its kind and sensitivity, a report by its outcome. A hop's summary
  is read for a web host and a read file's name and nothing else. The change feed's summaries pass through
  as they are: they were screened and masked when recorded (30.9).
- **30b.4 One event per real thing.** A tool call that became a change, an approval card, a question or a
  checklist is told by that event; its step is dropped. A task turn's report is how it ended; a decided card
  isn't repeated by the change feed's own record of the decision. The feed stays short enough to read.
- **30b.5 The page polls.** Every three seconds while the tab is visible. tethr has no publish helper on
  core's live-events socket and its event types are a fixed list in core; adding one would be a core edit
  for a three-second gain.
- **30b.6 The map never waits on an ad account.** A connection's planned spend comes from the last read
  (`peekAccount`), with a refresh started in the background. The route is polled; a slow account must not
  slow it, and must not be read more often because someone has the Team page open.
- **30b.7 Laid out in pixels, not scaled.** The layout takes the panel's measured size and answers in its
  pixels, so 12px stays 12px at every width. Labels get boxes of a computed width and an ellipsis; names are
  never measured in the browser. That keeps the layout pure, and lets a test sweep every team size for
  overlaps without a browser.
- **30b.8 The lines are a drawing; the nodes are buttons.** An SVG underneath for rings, spokes and pulses,
  and real buttons and text over it at the same coordinates: every node can be tabbed to and read aloud, and
  tethr's nebula (an HTML mark) sits at the centre unchanged.
- **30b.9 A node lights when its pulse lands, and a backlog is never replayed.** New events wait their turn
  (a short gap each); the node a start is headed to stays at rest until the pulse arrives. After the tab was
  away, or with more than fourteen waiting, the map shows where things stand and plays nothing.
- **30b.10 The chat's map costs the chat page 21 lines.** Its state, its panel and its toggle are in
  `chat/chat-map.tsx`; it is built in the browser from the turn's own steps, which the chat already has.
  Only how full the session is comes from the server (`?thread=`). What a chat runs on is read from a
  `run_meta` field when one exists and left out otherwise (model settings are built in a separate lane).
- **30b.11 Only the key sits over the map.** A selected node's details first opened as a glass card in the
  map's corner, and covered nodes. They open in the feed's column now (under the map when stacked), so
  selecting someone never hides anyone else. The key stays in the lower-left, and gives way to a small
  button where it would cover a label.
- **30b.12 The composition is centred, and the panel is as tall as it needs.** The layout places everything,
  then moves it so the margins match left and right and above and below, and answers with the height that
  takes. Ports on one side only, or a crowded lower arc, no longer leave the map off-centre or cramped.
- **30b.13 Ports are pills, sub-agents are nodes.** A connection carries its name inside a pill, so nothing
  hangs beside it, and the pills on a side line up on one edge. A sub-agent has its own icon, dot and ring
  at a smaller size, and says its name when pointed at or focused, instead of being an anonymous dot.

## Phase 31 decisions (identity and roles, 2026-11-12)

Plan: `tasks/enhancement-2026-11-12.md`, Finding 3 and Phase 31. Numbered 31.x.

- **31.1 Rights are one pure map; the routes only ask it.** `server/src/tethr/rights.ts` takes who is asking
  and the thing and answers yes or no. `requireRight` in the routes and the Slack paths call it; nothing else
  decides. Agents keep being refused first, with the old wording, so the phase 30 guards stand.
- **31.2 An email links a sign-in only when core holds it, and never to an admin's seat.** Core doesn't verify
  emails (`requireEmailVerification: false`), so an email is a weak proof. It is enough to become an ordinary
  member whose row an admin already made with that email (and only for a sign-in that already has access to
  the company); an admin's seat is placed by hand, unless the sign-in already runs the instance. Names never
  link anything.
- **31.3 Core's roles cap tethr's.** Core's read-only membership stays read-only whatever the person's row
  says; an instance admin is an admin (they can already reset and edit the environment). A sign-in with access
  and no person only reads until an admin places it.
- **31.4 Money and outward cards belong to the agent's person, not to whoever was chatting.** An outward card
  runs on the company's connectors, so "the person whose chat it came from" is not enough: tethr's own outward
  cards are an admin's, an agent's are its person's. Money goes further: its person may approve only an amount
  tethr read and found inside the connection's approved budget, and the card records that when the gate makes
  it (the account was just read there). Team, budget, skill and memory cards are an admin's.
- **31.5 The run records the sender in a column, and in `run_meta` when it finishes.** Cards and questions are
  made mid-turn and need the sender then; `run_meta` is written once, at the end, and the cost meter expects it
  whole. So `requested_by_member_id` (migration 0103) is set when the turn is queued, and `run_meta.from` keeps
  the name as it was.
- **31.6 The reviewer stays an id; the name is kept beside it.** `reviewer` is read in many places ("auto:@tag",
  "<name> (Slack)", the approval row). The person's row and name go on the card (`meta.decidedBy`) and in the
  activity entry, and the app shows those.
- **31.7 Goals stay any member's; removing memory is an admin's.** The chat's `save_goal` already lets anyone
  on the team change a goal, so the route follows. Retiring or removing a note, tidying, and removing a skill
  are an admin's, as the brief says. The chat's own tools still act for whoever is speaking (Phase 33).
- **31.8 Slack's own email may link a member, never an admin.** Slack checks the emails of its workspace, so a
  member's Slack account links without a tap. An admin's seat keeps the admin-confirmed "That's me" flow, which
  links the admin who taps it. The pause command in Slack needs an admin now: before, anyone who could message
  the bot could pause every agent.
- **31.9 The app is told, it doesn't work it out.** The server marks every card with `decide { can, waitingOn }`
  and `/me` carries the rights as yes or no; the UI only hides, disables and words. The sign-in's id is never
  sent to the app.

## Phase 34 decisions (stores that survive, work that survives a restart)

Plan: `tasks/enhancement-2026-11-12.md`, Finding 5 and Phase 34 items 1 to 3. The owner's instance holds real
data in the store files, so every step had to roll out onto them without changing or losing any.

- **34.1 Move the unreadable file aside, don't copy it.** A rename is one step, keeps every byte, and leaves
  the path empty, so nothing can read the bad file again or write over it. A copy would leave the bad file
  in place for the next write to replace.
- **34.2 "Lost" is a file beside the store, not a flag in memory.** `<name>.lost` survives a restart and a
  later write, which a flag would not: the first write after a loss would otherwise make the store look
  healthy and end the safe values. It is not a key inside the store, so no store's shape changes.
- **34.3 An empty file is an empty store, not a lost one.** It holds nothing to keep, and treating it as
  unreadable would pause the agents on rollout if any store file happened to be empty. At boot an empty
  file whose mirror row holds something is restored like a missing one.
- **34.4 Safe values end per company, and only by a person.** Resume ends the pause; "Start over" ends one
  thread's taint; an instance admin's "carry on" ends the rest. A restore from the mirror ends them all.
- **34.5 The mirror keeps the parsed content, in one jsonb row per store.** That is what a later move of the
  stores into Postgres would read. Key order is not kept (jsonb), so a restored file is the same JSON, not
  the same bytes; no store depends on key order. A value Postgres can't hold as jsonb is logged and that
  store stays unmirrored.
- **34.6 While a restore is owed, the mirror row is left alone.** If the mirror couldn't be reached when a
  store was found unreadable, later writes must not replace the good row with the small stand-in.
- **34.7 The file wins over the mirror when both can be read.** The file is always written first, so it is
  never older. Boot refreshes the mirror from the files; it restores only what is missing, empty or
  unreadable.
- **34.8 The store list stays in `reset.ts`, in the same `pick(env, name)` lines.** Another lane adds a
  store there; keeping the lines as they were lets that merge cleanly, and the one list now also feeds the
  boot restore and the backup. A test fails when a defined store is missing from it.
- **34.9 Stores are hermetic under tests.** A store whose env var isn't set used to resolve to the real
  instance folder under tests (nine of them); with the new reader that could have moved a live file aside.
  Every store now gets a per-process temp file under tests.
- **34.10 Memory files are mirrored by folder, restored by file.** After each change tethr makes, a
  company's rows are made to match its folder (so a removed skill's row goes with it); at boot a file whose
  row exists and which is gone is written back. If removing a row fails and the disk is later lost, a
  removed skill could come back with everything else: accepted, and the next change repairs the rows.
- **34.11 The copy folder is never created.** A synced folder that isn't mounted would become a local
  folder of the same name and later collide with the real one. The status says the folder isn't there.
- **34.12 Only a person's own waiting message is run again.** A turn tethr started has a waiter (a task) or
  a prompt (a private turn, a study step) that died with the process; running it again would duplicate
  work core's own recovery retries, or run with nobody to report to. Those keep failing closed.
- **34.13 The Slack reply target is a table row, not a store entry.** It belongs to a run row, cascades with
  it, and is read with it at boot. The run table itself is not changed (another lane adds a column there).
- **34.14 "Send again" is claimed by rewriting the error text.** One conditional update makes it
  single-use without a new column; if the new turn can't start, the old text is put back.
- **34.15 Missed schedules: tethr only bounds what core already does.** Core fires one overdue run at its
  first tick. Running it from tethr at boot would start a turn before the server listens (its approval
  hook calls the server). So tethr moves on what must not run and leaves the rest due.
- **34.16 `prepareTethr` is awaited in `server/src/index.ts`.** `maybeAutoSeed` is not awaited, so a store
  could be read as missing, or the scheduler could tick, before the restore and the sorting finished.

## Phase 34 decisions, second half (health, alerts, the host)

Plan: `tasks/enhancement-2026-11-12.md`, Finding 5 and Phase 34 items 4 to 6. Another lane was changing the
chat routes, the notifier and the Integrations page at the same time, so the shared files were touched as
little as possible.

- **34.17 Health sentences are written for a public address.** The deep health route needs no sign-in (an
  outside pinger has none), so every check says counts and states only. The Health card shows the same
  sentences instead of a richer, signed-in version: one set of words, nothing to keep in step.
- **34.18 Any bad check is a 503; a warning never is.** The pinger is the one alarm that works when Slack
  doesn't, so a bad Slack connection or a stopped backup must reach it. The price: a pinger says "down" for
  things that are degraded, not down. Railway's and Docker's own checks stay on `/api/health`, so a
  degraded tethr never fails a deploy or restarts in a loop.
- **34.18a Out of usage is a warning, even when every brain is out.** It is the state Finding 2 says
  happens regularly on one subscription, it lifts by itself, and phase 32 already rings once per limit. As
  "bad" it would turn the pinger red and raise a second alert at every session limit. Signed out with no key
  is bad: only a person fixes that.
- **34.19 "Bad" needs three failures that are at least half the turns.** One failed turn in a busy half
  hour is a warning. A turn a usage limit stopped is the brains check's business, and one a restart cut off
  is not the chat failing: neither counts.
- **34.20 An alert can't carry content, by construction.** There is no `raiseAlert(title, body)` for
  callers: only builders that take a number, a check, a store's name or an error's class. `reportServerError`
  keeps its `message` parameter for the one old caller and writes it to the server log only.
- **34.21 Throttled per kind, and a held-back check waits.** "Once per kind per hour" would drop the second
  bad check of an hour for good if alerts fired on the change alone. So the watcher keeps what it hasn't
  announced and sends one post listing every lasting bad check when the hour is up. Server errors do lose
  the second one of an hour (logged, not posted): the post says so.
- **34.22 Three minutes bad before a check alerts.** A restart leaves Slack reconnecting and the first
  backup two minutes away; a network change drops Socket Mode for seconds. The page still shows bad at
  once; only the alert waits.
- **34.23 The bell rings for everyone at each company.** Notifications have no recipient in this lane (the
  other one adds them). When they do, alerts should go to admins only.
- **34.24 Slack text is made safe at the one place everything is posted.** Escaping at each call site would
  mean editing a dozen files (several in the other lane) and missing the next one. `postSlackMessage`
  escapes every `<...>` that isn't tethr's own markup, and is safe on text already escaped. A link under a
  label is refused for model text (`text (url)`): the address always shows.
- **34.25 Only decision words decide, and only in a short reply.** The brief asked that "ok" not approve.
  A bare "no" doesn't reject either (it is as likely an answer to a question), and a long message that opens
  with "approve" or "confirm" is a message: a card runs exactly what it shows, so a conditional approval
  must not approve. A card code (the audit's suggestion) was not added: it needs the card's Slack line,
  which is in the other lane's file.
- **34.26 The Events address fails closed.** With no signing secret nothing can be checked, so nothing is
  accepted. Local development never used that address (Socket Mode).
- **34.27 The log keeps a body's shape for every route, core's too.** Redacting by field name can't know
  that `value` holds a key or `text` holds a customer's words. Shapes keep what debugging a 400 needs (which
  fields, what kinds, how long). Core routes lose the values in their failed-request logs: accepted. It is
  one config line in core's logger; the rules live in tethr's file.
- **34.28 Size limits refuse; they never cut.** An answer's comment was cut at 2,000 characters without a
  word. The numbers are the ones already in use (40,000 for a queued edit, 4,000 for a card comment).
- **34.29 The image carries Playwright's own Chromium.** `documents.ts` calls `chromium.launch()` with no
  path, which finds only Playwright's download; Debian's `chromium` package would sit unused. It is installed
  outside `/paperclip` because that path is a volume. The CLI is pinned to the version the approval gate was
  checked against (2.1.252, confirmed to exist on the registry), not "latest": the gate's rules depend on
  how the CLI treats paths and hooks.
- **34.30 The backup schedule was left alone.** After a long sleep or a long time off, the backup check can
  read bad until the next backup runs (two minutes after a start; on waking, whenever the hourly timer
  fires, which was not measured). The three-minute rule covers a start. If a Mac that sleeps turns out to
  alert about backups every morning, make the backup run when the last one is over an hour old instead of
  on a fixed timer. Reworking the first half's scheduler was out of scope here.
- **34.31 The core-changes table names every file, wording changes included.** 45 of the 98 are only
  "Paperclip" → "tethr". They are listed by path anyway: a merge touches each, and "about 46 more" was how
  the table went stale.

## Phase 32 decisions (brains for a team, 2026-11-12)

Plan: `tasks/enhancement-2026-11-12.md`, Finding 2 and Phase 32; `tasks/phase-29.md`, "Logins", "Limits",
"Usage". Numbered 32.x. No migration and no core file changed. None of it was run against a real Claude account.

- **32.1 A brain is decided next to the model, in one pure function.** `resolveBrain(turn, world)` takes who
  sent the turn, what kind of work it is and what is set up, and answers a brain, a hold, or a refusal. The
  runner asks it once per turn (`pickTurnBrain`) and reads the turn back once (`turnEnded`); everything else
  lives in `brains.ts`, `logins.ts`, `limits.ts`, `usage.ts`.
- **32.2 Nothing changes until someone sets brains up.** With no company key, no added login and this Mac's
  login not named as one person's, every turn runs on this Mac's login, every person's chat included (as phase
  31 left it). The strict rule (your own login, else this Mac's when it is yours, else the key when allowed,
  else a refusal) starts with the first key or login. The brief asked both for the refusal and for an untouched
  install; an existing suite (a member writing in the chat) showed they conflict without this line.
- **32.3 A person's message in an agent's chat is the agent's work.** It runs on the brain agents' work runs
  on, as 29.1 did for the model, so the agent's conversation stays on one brain. A turn tethr starts in a
  person's chat (an approval's follow-up) stays on the brain that chat's conversation is on.
- **32.4 Background work never moves by itself.** Its brain out means it waits: only a person's message is
  passed to the next brain. An agent's work switching to someone's personal login, or onto the paid key,
  without anyone choosing it would be the wrong surprise.
- **32.5 "Switch" reruns a message only when nothing was done yet.** A turn that used a tool before the limit
  stopped it gets the card even under "switch to the next": running it again could do a thing twice. One
  rerun per message, checked by the runner (`retry`), so it can't loop.
- **32.6 A run names its brain only when it isn't this Mac's login.** `run_meta.brain` absent = this Mac's
  login, the same as a session with no `brain`. Every run before this phase reads right, and the exact
  `run_meta` existing tests assert didn't change.
- **32.7 The key's spend is summed from the runs, not kept in a file.** `run_meta.billedUsd` on each key turn,
  added up in Postgres for the month (and per person for their share). The stores outside the database are
  the fragile part of tethr (Finding 5); a spend count is a safety and belongs in the database.
- **32.8 Real cents with the small change carried.** Core's cost events hold whole cents; a Haiku turn costs
  a fraction of one. The remainder is carried per agent in memory to its next turn, so budgets bind on small
  turns too. A restart loses under a cent per agent.
- **32.9 Secrets are blanked by name, with one way out.** Every server setting whose name ends in `_KEY`,
  `_TOKEN`, `_SECRET`, `_CREDENTIALS` or `PASSWORD`, contains `DATABASE_URL`, or starts with a prefix of
  tethr's own connections is passed to the Claude process as an empty value. `TETHR_CHILD_ENV_KEEP` names
  exceptions (a cloud provider's own sign-in). `CLAUDE_CODE_OAUTH_TOKEN` is kept only for this Mac's login (a
  host that signs the CLI in that way), never for a login with a folder or a key turn.
- **32.10 A turn on the key uses the default Claude folder.** Skills and settings load as before; the key in
  `ANTHROPIC_API_KEY` is what bills. A folder of its own for key turns was weighed and left: it can't be
  proved without running the CLI. Listed for the spike.
- **32.11 Limits are read from words tethr knows, and a busy service isn't one.** Today's wording, the older
  ones, the per-model variants, an API key out of credit or at its Console limit, and the stream's refused
  limit events. "Overloaded" and rate limits are passing errors and never put a brain on hold. The stream's
  limit event shape and the per-model wording are from the docs and memory, not from a real limit hit.
- **32.12 A hold with no known reset rests an hour (a session) or six (a week, a model).** Then one turn finds
  out. Holds live in the logins store with the logins they are about; a new hold tells the admins once.
- **32.13 The company key's monthly limit is worked out, not stored.** It is a hold whenever the month's sum
  is at the limit, so raising the limit frees the key at once and a new month frees it by itself. Its own
  notices (80%, 100%) are its bell; the "is out" bell is for stored holds.
- **32.14 A login is forgotten, never deleted.** Removing one drops tethr's record and says how to sign its
  folder out. tethr never reads a credentials file: "Check" asks `claude auth status`, and the usage meters ask
  the CLI's own `/usage` panel with that login's folder (core's reader uses the server's own environment).
- **32.15 A member sees their own login and the key's totals.** Not other people's logins, not where work
  runs, not the breakdown by job. The Accounts card sits outside Integrations' admin-only fieldset so a member
  can link, check and unlink their own.

## Phase 33 decisions (your own chat, and connections with an owner, 2026-11-13)

- **33.1 The company's original chat goes with the first admin's seat.** The first admin keeps the chat whose
  thread id is the company id, with its history; everyone else's main chat is `stableThreadId("member:<id>")`.
  "First admin" is worked out each time (the earliest active admin), as phases 31 and 32 do, not pinned: if
  that person steps down or leaves, the next first admin holds the company chat, because it carries the
  company's cards (ideas, check-ins, lessons). A used `member:` chat is recorded so it stays its person's.
- **33.2 An admin gets no key to another person's own chat.** A main chat and an unshared side chat are their
  owner's alone. An admin decides a card from one on Needs you: the card, never the conversation. Agents'
  chats and tethr's own chats (Operations, Ideas) are open to admins.
- **33.3 An admin with no row on the team stands in for the first admin.** A single-user install before setup
  named anyone, and the sign-in that runs a hosted instance, must keep the same chat. The cost: an unplaced
  instance admin reads the first admin's chat. The Team page already lists unplaced sign-ins to place.
- **33.4 A thread tethr has no record of belongs to whoever's message started it, else the first admin.**
  Removing a side chat keeps whose it was, so reading it by id still asks. Nobody starts a chat by picking
  an id: an empty unknown thread is the first admin's.
- **33.5 Shared means read and write, never manage.** The team may open and write in a shared side chat;
  starting it over, removing it, its model and the share switch stay its owner's.
- **33.6 A waiting message is its sender's alone** (`canChangeMessage`; an admin lost it). Running a stopped
  message again (`canRunAgain`) stays the sender's or an admin's, in a chat they can write in.
- **33.7 Past conversations are searched per person.** A person's own chats are indexed under their own
  source; the first admin's and tethr's own stay under "tethr". A team of one searches everything, as before.
  Turns indexed before this stay under "tethr" (they were all the first admin's).
- **33.8 One notification row, a recipient and an "admins too" flag.** Not one row per reader. Read state is
  per person in `tethr_notification_reads`; the row's own `read_at` is kept for the user of an install that
  has named nobody. A notification about a card (`/queue/<id>`) finds its recipient by itself.
- **33.9 "Yours" on Needs you is what is put to you.** For a member that is what they may decide. An admin may
  decide everything, so theirs is what is put to them by name and what is put to the admins as a group;
  Everyone is a switch. The phase 31 `decide` shape is unchanged; `yours` sits beside it.
- **33.10 A turn tethr starts in a person's own chat is put to that chat's owner** (cards and questions), and
  tethr's own outward card through a person's own connection is that person's to decide.
- **33.11 A connector belongs to the login the turn runs on.** No per-connector owner is stored: whose it is
  follows from phase 32's login owner. The gate asks one function (`connectionRefusal`) in both paths.
- **33.12 A team of one is never refused.** With one person there is nobody to keep apart, so every call
  passes as before, and loans made then are kept silently for the day a second person joins.
- **33.13 A loan is by name, from one login, and giving a tool is a yes.** The person who makes an agent,
  approves its card or changes its tools lends it their own connections among them. Anyone else's stay
  refused until that person lends them. An agent borrows from one login at a time and runs there.
- **33.14 Company work uses the company's connection.** With a company entry switched on, a person's
  connector of that label is denied to agents and scheduled work (a deny rule and the gate); a person's own
  chat may still use their own.
- **33.15 The company's Stripe gets its own tool names.** The label's rules were written for the claude.ai
  connector's tool names; Stripe's own server names tools by what they do. Looking up reads; anything that
  makes, changes or cancels follows Spending. A person's connector keeps its rules untouched.
- **33.16 A note about one person never sits in the always-loaded set.** That file is the same in every
  chat. It comes with that person's own turns as its own block, and existing notes are never moved by tethr.
- **33.17 Not built: a member setting the mode of their own connections.** Modes stay per label and an
  admin's. Per-login modes need the mode lookup in both gate paths and the deny rules to know the login.
- **33.18 Not built: private uploads.** A file is refused for a chat its sender can't write in, but it lands
  in the shared folder, which every member's Drive page shows.

## Security audit fixes, 2026-11-13 (memory, decisions and the feed)

- **SF.1 (C1) A card a person answered is their turn, not their words.** A tap on a question, a finished
  checklist and a card comment run with source key `chat-card`. Everywhere the speaker matters they count as
  the person's (`isTethrPersonTurn`, `personTurnSql`); only a typed message (no source key) is evidence,
  because tethr wrote the card answer's words and they can quote the agent that asked. Chosen over a flag on
  the run so every existing "no source key" check stays the strict one by default.
- **SF.2 (C1) Evidence must be about the note it replaces.** A typed message backs a replacement only when it
  is about what both notes say, or states the newer note's figure where the older states another
  (`wordsBack`). A change recorded in the turn backs it only when it is about what the older note says
  (`aboutChange`, the rule the feed already used to mark notes). The seam returns the turn's changes from the
  feed by run (the database), replacing a yes/no kept in memory.
- **SF.3 (C1) A person's call stays theirs.** From an agent's chat, a person's note, a pinned note or a rule
  ("Rule:", "How we do it:", "Not for us:") is replaced only on a card; a recorded change never covers them
  anywhere. A decision note ("X's call") is not a rule, so the incident (a person and an agent cut a plan's
  figure in the agent's chat by typing it) still replaces at once. A replacement never inherits a pin.
- **SF.4 (C2) record_decision records a person's typed words, as the agent's record.** Every figure and
  meaning-carrying word of what/value must be in the message that started the turn (`notSaid`: grammar words
  skipped, plurals and tenses folded, "two" is 2). Strict on purpose: a label the agent invents is refused
  with the words it added. The feed row is the recording agent's, and its note drops "Go by this over
  anything said earlier".
- **SF.5 (C3) Asking to replace changes nothing until a yes.** No mark and no hold in every turn while the
  card waits (a different figure still marks, as any newer note would). Turned down or closed by a comment, it
  clears the newer note's mark and retires a newer note saved for it. At most 3 replacement cards per saver.
- **SF.6 (C4, Q1) The lower cap binds; the heal fills a connection once.** An agent is held to the lower of
  its own cap and the connection's approved budget. The boot heal fills only a connection the feed has never
  recorded a budget for (set or cleared): the feed is durable and append-only, so "an admin cleared it"
  survives restarts with no new marker store.
- **SF.7 (C5) Outside connector calls are names only in the feed.** The line is built from the connection,
  the tool name and the gate's class, never from the call's input; a public send says "to someone outside the
  company" instead of a masked address (so the feed needs nothing the hook didn't already log). The live map
  shows a decision and an outside action by kind.
- **SF.8 (C7) Titles and names that enter every chat are screened** with `injectionReason`: a task title or
  headline that fails shows as its identifier, an actor or approver name as its kind.
- **SF.9 Shared and personal notes never touch.** A shared note marks only shared notes, a personal note
  only that person's; the change feed never marks a personal note; neither replaces the other (phase 33).
- **SF.10 Open:** an agent's settings sheet sends its effective cap back on every save, and the route writes
  any cap it is given as the connection's budget. With the lower-cap rule, re-saving the sheet of an agent
  whose own cap is below the connection's lowers the connection's budget to it (a lowering, in the feed).
  The route should write the budget only when the cap changed (routes/tethr-team.ts, another builder's file).

## Security audit fixes, 2026-11-13 (brains, stores and health)

Findings B1 to B8, L1, L2 and Q4 to Q6, Q10 of the review of the team build. Tests:
`tethr-security-brains.test.ts`, with additions to `tethr-stores`, `tethr-health` and `tethr-brains`. No migration.

- **S.1 A limit is something the CLI says.** `turnEnded` reads limit and sign-in wording only from the CLI's own
  words (`events.ts cliWords`: an error result's text, a result's text when the model wrote nothing, the adapter's
  error line unless it quotes the model's answer, a crash) and the stream's refused limit event. The model's answer
  is never read for it, whatever it quotes. (B1)
- **S.2 A hold is capped at eight days; a reset time in the past or past 35 days out is not believed.** Eight days
  covers a week's limit and a day; after that one turn finds out. The cap also bounds anything a misread time could
  do. (B1)
- **S.3 "Set up" is sticky (B3).** The rule chosen: brains count as set up from the first key, added login or named
  Mac login, and that is remembered in the logins store (`setUpAt`) and never cleared. Before it, 32.2 holds (every
  chat on this Mac's login, a single-user install unchanged); after it, this Mac's login is its owner's (the first
  admin's unless named), whatever is unlinked or removed later. Considered and not taken: "in signed-in mode the
  Mac login is always the first admin's", which would break 32.2 for a signed-in install before setup. While the
  logins store is lost a person's message is refused (a plain sentence, no sign-in card), like the other fail-safe
  stores; company work keeps running.
- **S.4 A person's message on the company key follows the chat rules in every chat (B4).** In an agent's chat whose
  work runs on the key it is refused unless chats may use the key, and it counts toward the sender's share
  (`keySpendUsd` by member, any job). An admin is no exception: allowing chats on the key is the one switch.
- **S.5 The Claude process environment is blank-by-default (B5).** Core's adapter merges the server's whole
  environment under the turn's values, so an allowlist can't be passed; every server setting not on a known-safe
  list is passed as an empty value (`childMayKeep`). A cloud provider's settings now need `TETHR_CHILD_ENV_KEEP`.
- **S.6 One rule for sending a message again (B2, Q6, L1).** Send again, the limit card's retry and Try now go
  through `retry.ts sendAgain`: as the row's sender, the sender or an admin, in a chat they may write in, claimed
  once (`run_meta.sentAgain` or the cut-off error). Try now clears that brain's stored hold; a person's own share of
  the key has no Try now (it starts over with the month). Check on a login that answers signed in clears its holds.
  "Newest turn" stays a UI rule, as for the other card buttons.
- **S.7 A held follow-up is sent again, not dropped (Q4).** A turn tethr started in a chat that met a hold (not a
  task's turn: its task waits on its own; not scheduled work: it is skipped) is marked `runsWhenFree` and sent again
  once when its brain has room, unless a person wrote in that chat since. Chosen over only changing the words: an
  approved action should happen. A re-sent follow-up answers in the app; a Slack target it had is not kept.
- **S.8 Held work survives what the process forgot (Q5).** `recordHold` leaves other expired holds for
  `liftExpiredHolds`; the limit watch lifts once at boot and starts waiting work where no hold stands; the month it
  last saw is in the logins store.
- **S.9 Wipes and backups know which companies exist (B7).** A wipe removes the company's memory folder and mirror
  rows; the mirror and the archive copy only existing companies, and back everything up when the database can't
  say.
- **S.10 Hardening (B8).** Secret deny rules are built from the real instance and logins folders too; a backup copy
  folder a chat can read is refused; a key turn that stops or times out is billed from what streamed; boot recovers
  only runs opened before the process started.
- **S.11 Slack alerts are opt-in (L2, L3).** Health alerts ring the bell for the admins; posting them to Slack waits
  for an admin's switch on the Health card (`alertsToSlack` in Integrations; on if any company's admin turned it on,
  read from the file so a database outage still posts). Server errors follow the same switch: before this build
  they never left the bell.
- **S.12 A failing copy alerts once per outage (Q10).** `backup_copy_failed` goes out when a scheduled copy fails
  and again only after one has worked, on top of the hourly throttle.
- **S.13 The request log's message line drops a failed query's values (B6).** One line in core's logger; the rule
  is in `log-safety.ts requestErrorMessage`.

## Security audit fixes, 2026-11-13 (rights and routes)

Findings A1-A8, C6, Q2, Q8 and SF.10 of the 2026-11-13 review. Tests: `tethr-security-rights.test.ts`.

- **SA.1 A core-approved card is applied only for someone who may decide it (A1).** Core's approve route asks
  only for company access, so the boot repair no longer trusts an approved core row: it applies the card in
  the name of the person behind `decidedByUserId`, by tethr's own rights (`card-rights.ts`), and puts every
  other row back to pending. A local install's user and a sign-in that runs the instance count as an admin.
  Dropping the repair was weighed: it would strand cards a person really approved before the core Inbox was
  retired.
- **SA.2 The tools act for whoever is speaking (A2, C6).** `identity.ts speakerOfTurn` reads the run: the
  person whose own message started the turn, capped like their sign-in; nobody for a turn tethr started.
  What a route keeps for an admin (who an agent answers to, which agent owns a connection, new tools for an
  agent, a new agent's named person) applies at once only with an admin speaking; otherwise it's a
  `team_change` / `team_agent` card, which only an admin decides. A team of admins only (a single-user
  install) speaks as an admin, so nothing changes there. Someone who may not change an agent gets nothing
  done at once for them (pause, resume, skills, icon, model).
- **SA.3 An agent's person narrows its settings; only an admin widens them (A3).** The settings route refuses a
  non-admin new tools, a wider mode, kinds on their own, a bigger budget or more runs, with a plain sentence.
  The review also suggested capping an agent's mode at the company's mode for the connector; that was NOT
  done: it contradicts decision 69 (an agent's own settings may go past tethr's own, e.g. Google Ads is Read
  only for tethr by default while the paid ads agent asks or runs on its own) and broke that flow. With every
  way an agent's settings rise now an admin's, an agent above the company's mode is always an admin's choice.
- **SA.4 Money approved and not yet run counts against the budget (A4).** `checkSpend` takes what approved,
  unused cards for the connection commit (`grants.ts committedByApprovals`). The budget is checked again when
  an agent's person approves (`decideViews(..., { deciding })`) and when the approval is used
  (`spend/approved.ts approvalPastBudget`): a card no longer inside it waits again, for an admin, and the
  admins hear. An admin's approval is never re-checked.
- **SA.5 A Slack reply names its card (A5).** Every Slack approval prompt (the chat's thread line, the
  approver DM) carries a 4-digit code (`slack-codes.ts`), and "approve 4821" decides that card, by the
  replier's rights. A bare word decides nothing in the chat path (it lists the codes, titles only in a DM);
  in a classic engine thread it still decides an ordinary card made there, never a team or money card.
  Codes are not secret: rights decide.
- **SA.6 Only a verified email links a sign-in (A6).** `linkByEmail` needs `authUsers.emailVerified`. An
  instance admin may still take its own seat unverified (it holds every right anyway), so an authenticated
  single-user install links as before.
- **SA.7 No route lets an agent's key through (A7).** `personHasRight` is gone; the internal Drive's writes, the
  shared Drive's folder/move/archive, run-now, digest, propose, mirror backfill and `POST /route` ask
  `requireRight`. No tethr agent calls them (they run in the server); the terminal client uses a person's key.
- **SA.8 People's contacts and sign-in ids stay on the server (A8).** `/setup` and `/people` send emails,
  Slack IDs and the pending Slack claim to admins only (`slackLinked` for everyone). Runs drop
  `requestedByUserId`; cards and approvals show only a "<name> (Slack)" or "auto:@tag" reviewer
  (`card-rights.ts shownReviewer`); `/audit` is people-only and names people. In Slack, a read-only sign-in
  can't act, no rights answer is a no, and only a full member of tethr's own workspace links by email (no
  guests, bots, removed accounts or Slack Connect).
- **SA.9 A held task is never lost (Q2).** `team.holdTask` / `releaseHeld` change the list one at a time per
  agent on the list as it is then; a release removes only the tasks it dealt with.
- **SA.10 The feed never guesses a name (Q8).** `facts/who.ts personName` names a linked sign-in, the local
  user as the first admin, or "a person on the team"; routes pass the caller's own name.
- **SA.11 A re-saved sheet never rewrites a connection's budget (SF.10).** The agent settings route writes a cap
  to the connection's approved budget only when it differs from the cap the sheet showed (the agent's
  effective cap), and only for an admin; the sheet's mode buttons no longer send the cap back.

## Finishing-quality pass, 2026-11-15 (server)

Items Q3, Q7, Q9, Q11, Q13, L6, L8 and L9 of the 2026-11-13 review.

- **FQ.1 Scheduled work in a person's chat thinks like that chat (L8).** Check-ins and the daily review run in
  the main chat as job `scheduled`. They now take the chat's model and effort (`model-choice.ts rowJob`), so a
  `scheduled` row on another model no longer starts the main chat's session fresh every time; that row's model
  is for the routines in tethr's own Operations chat. Their login is still the `scheduled` row's ("Runs on"):
  moving check-ins onto the chat's own login would spend that admin's personal usage on background work, which
  is the admin's call, so a different login there still starts the session fresh. The run is still recorded as
  `scheduled` work, and the hold check before a check-in asks with the chat's model.
- **FQ.2 The agent that owns a connection may ask for its budget; lowering follows the speaker's rights (L9).**
  Phase 30 gave set_budget to tethr and leads, so a solo agent running its own ad account could never ask. Now
  the owner (`facts/owners.ts connectionOwner`) may: a raise or a first budget is still an admin's `spend` card.
  Lowering applied at once for anyone; with phase 31's rights it applies at once only when an admin is speaking,
  when no person is (tethr's or an agent's own work), or when the owner lowers its own connection. A member's
  message otherwise turns it into the same card, decided by an admin.
- **FQ.3 One "this month" (Q9).** The spend log and Jev's monthly cap counted UTC months while the company key
  used the setup time zone; all three use `limits.ts monthStart` / `nextMonthStart` in the setup zone now.
- **FQ.4 A recap names who spoke (Q7).** Earlier turns are labelled with the sender's name from the team list
  (screened like the "[From …]" line), tethr's system turns as "tethr's own note" and the answers as "tethr"
  (an agent's tag in its own chat). Which login a turn runs on is unchanged.
- **FQ.5 One word per thing (Q11).** Claude "login", "company key", "approved budget", "out of usage until
  <time>", "send again"; the default login is "This computer's login".
- **FQ.6 Notes dated like the feed.** Notes, targets and audits read "Nov 10" (another year: "Nov 10, 2025")
  through `facts/when.ts dayWords`, as the change feed does ("Nov 11, 2:00 am"), instead of "11/10".
- **FQ.7 A test suite waits for what it woke (Q13).** `__tests__/helpers/settle-background.ts` waits, first in
  `afterAll`, until no core heartbeat run is executing and no chat turn is running or queued in the process
  (`runner.ts turnsInFlightForTests`), so Postgres is never stopped under them.

## Security re-review fixes, 2026-11-15 (people and connections)

Findings R1-R9 of the re-review of phase 33 and the 2026-11-13 fixes. They matter once a second person signs
in; a single-user install behaves as before. Tests: `tethr-security-people.test.ts`.

- **SP.1 A lent connection works for what its lender asked (R1).** tethr records who asked for each task it
  hands an agent (`team.assign` → `connections/loans.ts recordTaskAsk`, with a print of the assignee, title and
  brief) and the gate's agent branch (`owners.ts agentRefusal`) lends a person's connection to a task only
  when its lender or the person the loan is for asked, and only while the task is still what they asked
  (core's issue routes let any member make, edit or reassign a task: such a task gets nothing). The agent's
  schedule (while its run carries the brief tethr set) and follow-ups tethr starts in its chat use it as
  before. **An admin's ask does not count**: phase 33 never lets an admin use another person's connection in
  their own turn, and an agent is not a way round that (an admin can still change the agent, which the feed
  records). `assign_task` from someone who may not change the agent is a new `team_task` card that the
  agent's person decides (`rights.ts AGENT_PERSON_CARD_KINDS`; never the asker, never auto-approved);
  approving hands the task over as the approver's ask. The ask is recorded right after the wake is queued
  (fail closed: until it lands, a lent connection is refused).
- **SP.2 Someone who may not change an agent gets nothing applied at once (R2).** Under Team "Automatic",
  `update_agent` from such a speaker is a `team_change` card for an admin, whatever it asks; pausing, skills,
  icon and model from them are still refused, as before.
- **SP.3 A loan is to an agent for a person (R3).** A loan records the agent (by id) and the person it answers
  to when it is lent (`LoanFor`); while the agent answers to someone else, or another agent holds the tag, it
  waits until the lender lends it again. A loan from before this is for its lender. Giving tools (making an
  agent, approving its card, changing its tools) lends the giver's connections only when the giver is the
  agent's person; the card says what approving would lend (`team-spec.ts lendsLine`, teams of several only).
  Taking a tool away or a rename drops the loan (`dropLoans`); an archived or deleted agent's loan is bound to
  its id, so a tag used again borrows nothing. Not done: an agent's person picked by position can still
  change when people join (it reaches the agent's chat), only the loan stops.
- **SP.4 An answer in someone else's chat runs for its owner (R4).** A question answered, a card commented on
  or a checklist finished in a chat the caller doesn't own (`own-chats.ts ownsChat`) is a turn tethr starts
  there (no sender: the owner's brain and connections, like any system turn), whose text names who answered
  and says the words are theirs; in the caller's own chat it stays their card turn. A person's own notes come
  only with their turns in a chat that is theirs alone (`privateTo`: not shared, not an agent's, not
  tethr's own; a team of one counts a shared chat as private).
- **SP.5 An agent's answer stays in its chat (R5).** A task worked in an agent's chat, or in tethr's Operations
  chat, gets a neutral line and a link to the turn (`tasks.ts chatTaskComment`), never the answer: a task is
  open to everyone. A lead's roll-up reads its sub-team's answers from the turns (`run_meta.taskIssueId`,
  `team-run.ts withChatResults`), so nothing is lost. `GET /runs` and `/agents/:agentId` give a core run's
  summary, log excerpt and error only to someone who may read its chat (the agent's, else Operations); an
  agent's key never. The classic routing engine's task comments are unchanged.
- **SP.6 A login moves only with its person's yes (R6).** An admin names a login's person once, while it has
  never been anyone's (`Login.namedAt`); after that only its own person (an admin) hands it on, and an admin
  may only clear it (then it stays nobody's). This Mac's login (`firstOwner`) and the company's original chat
  (a recorded main chat for the company id; `ChatWorld.originalOwnerId`) are pinned to the first admin on first
  look, so demoting that admin moves neither. Pinning this Mac's login is not naming it: brains don't count as
  set up by it. Left open: company work (ideas, check-ins, the daily review) still lands in the original chat,
  which a demoted admin keeps.
- **SP.7 Memory: a person's call changes at once only for an admin or its saver (R7).** The memory tool's remove
  and patch on a person's note, a pinned note or a rule apply at once only for an admin speaker, the note's
  saver (a person's note, by name) or the person it is about (`notes.ts mayChangeAtOnce`); anyone else, and a
  turn nobody spoke in, gets a `memory_change` card (remove becomes retire). Replacing such a note on a typed
  message needs that message typed by an admin or its saver (`TurnEvidence.typedBy`); `wordsBack` stays about
  words. Ordinary notes are unchanged. An agent keeps to its own notes, as before.
- **SP.8 Implied loans need a team of exactly one person (R8).** The boot's implied loans are recorded only
  when the team is one person, its admin; a company nobody is on yet waits.
- **SP.9 A chat's model is its owner's (R9).** A lighter model asked for on a stopped message sets the chat's
  model only for its owner or an admin; anyone else's runs that message once on it (`SendInput.model`).

## Phase 35 decisions (2026-11-17)

- **35A.1 Account-level URL options ride googleAds:mutate's `customerOperation`**, so they share the atomic
  batch with the rest (CustomerService's own endpoint validated too, not used).
- **35A.2 A tracking template starts with `{lpurl}` or stays on the company's domains.** Google accepts
  third-party trackers; tethr doesn't set one.
- **35A.3 Blank fields leave things as they are; taking something off is an explicit `clear`**, so a model
  that sends every field blank can't wipe an ad.
- **35A.4 `target_cpa` is Maximize conversions with a target:** Google refuses a standalone Target CPA on
  Search.
- **35A.5 `ads_query` and `ads_find_location` belong to the Google Ads connector** (Off refuses them);
  `google_ads_report` stays with Tethr tools, as before.
- **35A.6 Bids, bidding strategies, networks, schedules, locations and dates don't raise planned spend**,
  which stays the enabled campaigns' daily budgets × 30.4. Only budgets and turning a campaign on count.
- **35B.1 The "waiting on you" message says "Nothing waits on you in tethr right now." when empty** instead of
  disappearing, so a tapped notification never lands on nothing; the next new item replaces it.
- **35B.2 A card or question made in a person's own turn doesn't ping them on Slack:** they're looking at it.
  It joins their waiting list quietly.
- **35B.3 The waiting list goes to people on the team with a linked Slack ID**, by the rights Needs you uses.
  Slack IDs that were only on the overseer roster no longer get per-card messages.
- **35B.4 The report urgency check still runs for every report, and a hold still wins over Slack.**
- **35C.1 File links are buttons, not anchors**, so nothing navigates by itself; with no side panel they are
  plain text.
- **35C.2 The browser panel keeps its own website data** (macOS 14+ `forIdentifier`), apart from tethr's pages.
- **35C.3 The launcher's Slack presence posts default to off.**
- **35.1 In Slack, a tethr page link goes to tethr's public address, or is just its words without one;** a
  `files/…` link is its words (the file is attached or in tethr). A web link still shows its address.

## Phase 36 decisions (2026-12-01)

- **36P.1 The Claude Code `posthog` server is trusted by exact name as PostHog** (`CLAUDE_CODE_CONNECTOR_SERVERS`).
  No other server in a login's folder is. The blanket `mcp__posthog` deny from phase 18.2 is gone; Off denies both
  of PostHog's servers.
- **36P.2 "Missing" is asserted only for labels the turn could use** (not Off; an agent's own tools), so deny rules
  can't fake it.
- **36P.3 A connector that didn't load is met by evidence:** a later turn's startup line on that login closes its card
  and releases the waiting work. Needs raised without evidence, and blocked ones, still need a person's word. Cards
  made before this aren't auto-closed.
- **36P.4 One open card per connection and login.** "I've connected it" settles every agent waiting on it (a fact
  about the login); "carry on without it" only the agents the answerer may change.
- **36P.5 A lead's sub-task is asked by whoever asked the lead** (`askerOfAgentTurn`, the gate's own rule), so a
  sub-agent's work for its lead counts as that person's ask; edited, reassigned and Issues-page tasks still get
  nothing.
- **36L.1 tethr's own sign-in is "This computer's login" with a folder, not an added login.** An added login named
  as Mark's would take over his chats, fall back to his personal login when out, strand loans on `mac` and mark
  brains "set up". Keeping it `mac` moves everything that ran there, and nothing else.
- **36L.2 While on, `macLogin.configDir` is the folder**, so every existing path follows it; the two places that
  used `configDir === null` to mean this computer's login now test the id.
- **36L.3 A switch starts saved sessions on that login over**, and a session made after it records `inOwnFolder`, so
  it is never resumed in the wrong folder. A turn that crossed a switch neither holds nor signs out the new account.
- **36L.4 `TETHR_ASSISTANT_BILLING=api` doesn't apply in the own folder**; the classic engine's Claude Code backend
  uses the folder too.
- **36L.5 The default folder is read only when a person presses Check connectors or Switch back** (no model call);
  background work never reads it while the own folder is on.
- **36.1 A switch forgets what loaded on the old sign-in** (`forgetLoadedOnLogin`): the next turn is the evidence.
- **37.1 Asking about a checklist closes it**, like a comment closes an approval card: the agent answers and sends a
  new checklist if something still needs the person. The question goes in as a card answer (`chat-card`), like a comment.

## Security audit fixes, 2026-11-18 (the 2026-11-11 report's open items)

Mediums M2, M5, M7, M8, M9 and several lows of `tasks/security-audit-2026-11-11.md`. Tests:
`tethr-security-open.test.ts` (16), with changes to `tethr-autonomy` and `tethr-assistant-policy`. No migration,
no core file.

- **OI.1 (M9) Amounts are read the way each connection states them.** Mercury in dollars (an international wire
  adds Mercury's $15 fee); Stripe in the smallest currency unit, top-level amounts only, a refund with no amount
  can't be counted (it refunds the whole charge); anything else through the generic reader, which now adds up
  every amount in a call (arrays too) instead of taking the largest, finds `*_amount` names, never reads notes,
  labels or metadata, and asks when an amount sits deeper than it reads, a currency isn't US dollars, or the only
  figure is a bid. Overcounting asks; undercounting spends, so every doubt asks.
- **OI.2 (M9) One spending decision at a time per connection.** `withSpendLock` (spend/guard.ts) covers the
  hook's check through its record, and the tools endpoint's check, run and record for tethr's own tools (Google
  Ads), so the account read after one change sees it. In memory: tethr is one process per instance folder. An
  automatic spend whose record can't be written doesn't run.
- **OI.3 (M2) "Where other people can see it" is the Outside people setting, after private data.** A Slack
  channel post (not a direct message to one person), a Drive file put in a folder or copied, an event on a
  calendar that isn't the user's primary, and any spreadsheet write carry `sharedPlace`; once the chat is
  tainted, `decide` treats them as public, so they follow that connector's Outside people setting (Ask by
  default). Chosen over "every write asks once tainted", which would end autonomy for nearly every chat. Slack
  and Google Sheets now show an Outside people setting. Writes to tethr's own files/ (00 Tethr) are left alone:
  that folder is the company's own workspace, and its editors are already trusted (C2, H4).
- **OI.4 (M7) Standing text built to carry data out is refused, whoever wrote it.** The injection screen also
  refuses a Markdown image, an address with a blank or placeholder value, and an order to send things to an
  address; it now runs on Hermes too, for notes and skills. `skill_view` opens every learned skill with where it
  came from and that it never outranks tethr's rules, the gate or a person. **Not changed:** Sage still saves its
  skills on its own by default (Mark's choice, phase 26.6 rebuild) and agents' notes don't become cards; the
  Learning setting "asks first" is the switch for the stricter rule.
- **OI.5 (M5) The Command Center takes changes only as JSON from its own page.** A POST must be
  application/json (a cross-site page can't send that without asking first, and the server never answers) and,
  when the browser names an origin, its own. The built app bundles its own copy: rebuild it.
- **OI.6 (M8) No launcher in the shared folder.** The README says so; the existing `Open Tethr Command
  Center.command` in Mark's 00 Tethr stays there, his call (2026-11-18); it was never generated by code.
- **OI.7 Lows.** A web lookup that fails or answers nothing refuses the page. Settings that decide which
  programs run (NODE_OPTIONS, DYLD_*, LD_*, PATH, SHELL, PYTHON*, *_BIN, TETHR_PDFTOTEXT, TETHR_CHILD_ENV_KEEP,
  TETHR_HOOK_URL) are edited in the file only. The terminal client drops control characters from every answer.
  Deciding a card is serialized per card. The wipe needs one of the server's own database backups (its folder,
  its name, gzip or SQL), under an hour old. The classic Claude Code backend passes `--tools ""` and no server
  secrets. The desktop app hands only http, https and mailto links to macOS (local-only launcher, rebuild).

## Core changes (keep merge-safe)

Every core file touched, with reason. Everything else Tethr lives in new files.

| File | Change | Why |
|------|--------|-----|
| `ui/src/components/SidebarAgents.tsx` | Phase 35: a tethr agent's row opens its chat (`agentChatHref`), its active state follows the open chat, and its menu gains "Agent page" | Mark: "the agents on the side when I click on them should go right to chat interface" |
| `ui/src/components/MarkdownBody.tsx` | Phase 35: an optional `renderLink` prop for plain links (after the wiki, issue and mention branches) | tethr's links: app paths through the router, `files/…` in the side panel, other schemes as plain text |
| `packages/db/src/backup-lib.ts` | 2026-11-15: a generated column is written back as `GENERATED ALWAYS AS (...) STORED` and left out of the copied rows (the row copy names its columns instead of `SELECT *`) | every database backup failed from 2026-11-10, when migration 0099 added the generated `tethr_memory_notes.search` column ("column search is a generated column"); test in `backup-lib.test.ts`. Upstreamable. Still open, upstream's: `runDatabaseRestore` can't read the default engine's COPY blocks (psql can) |
| `packages/db/src/schema/index.ts` | + exports for `tethr_*` schema files | barrel is the only registration point |
| `ui/src/main.tsx` | Imports `tethr-theme.css`. 2026-11-08: the service worker registers in production only; in dev it's unregistered and its cache cleared (a request that failed during a dev-server restart made it serve hours-old source modules, e.g. the old intro) | app entry is the only place both happen |
| `packages/shared/src/index.ts` | + `export * from "./tethr.js"` (tethr's constants live in new `tethr*.ts` files; `constants.ts` itself was never changed, as this row once said it might be) | the package's one export point |
| `server/src/app.ts` | + mount line for `tethrRoutes` + `initTethr(db)` (adapter registration) | route registration point |
| `server/src/index.ts` | + 1 line `maybeAutoSeed(db)` at startup | seeding is a boot concern, not an app-construction concern (keeps API tests clean) |
| `server/src/adapters/index.ts` | **No change today** (checked 2026-11-13: the file matches upstream). tethr registers `tethr_llm` at start by calling core's own `registerServerAdapter` from `server/src/tethr/adapter.ts` | documented adapter seam |
| `ui/src/App.tsx` | + route entries for Tethr pages; Phase 15: `/inbox*` → redirect to `/queue` (Inbox retired — its Approve flipped the approvals row without calling `gating.decide`, so Tethr outputs never published/applied; Queue is the single approval surface) | route table |
| `ui/src/components/Sidebar.tsx` | + "Operate" nav section; Phase 12 de-dup: dropped overlapping core nav items (Runs→Routines, Costs→Budgets, Org→Company, Activity→the Tethr trail) per Mark — routes untouched, only nav links; Phase 15: Inbox nav item removed (see App.tsx row) | nav registration point |
| `ui/src/components/CommandPalette.tsx` | + page entries; Phase 15: Inbox entry removed | palette registration point |
| `ui/src/components/MobileBottomNav.tsx` | Phase 15: Inbox tab → Queue tab (same reason as the App.tsx inbox row). 2026-11-08 mobile pass: the five tabs are Chat · Growth · Queue · Drive · Issues (Home, Create and Agents stay in the drawer), since the chat is tethr's main screen and was missing from the phone bar | mobile nav registration point |
| `ui/src/components/Layout.tsx` | 2026-11-09 phone pass (Mark: "we don't need the bottom bar, the hamburger menu does just fine"): the phone bottom tabs are no longer rendered (import + render line removed) and the phone `main` bottom padding drops from 5rem (room for the tabs) to 1.5rem, both plus the safe area. The tabs' scroll-to-hide state and listener are left in place, unused, to keep the diff to three lines; `MobileBottomNav.tsx` stays as the parts bin. | phone shell |
| `ui/src/lib/company-routes.ts` | + Tethr route roots in `BOARD_ROUTE_ROOTS` | prefix resolver allowlist |
| `packages/db/src/migrations/meta/_journal.json` | + entries 0086–0104 | inherent to adding migrations |
| `server/src/services/companies.ts` | remove(): FK-order fix + routine/budget/tethr tables | pre-existing core bug (V1 log), now fixed + tested |
| `ui/src/components/BreadcrumbBar.tsx` | + `<TethrBell />` next to the theme toggle | global toolbar is the only bell mount point |
| `ui/src/styles/tethr-theme.css` | + routing-flow / stagger animation section | the brand layer is designed to be extended here |
| `ui/src/context/ThemeContext.tsx` | Smoked Glass reskin (2026-11-07): + `"system"` preference that follows `prefers-color-scheme` live; adds `preference`/`setPreference`, keeps `theme`/`setTheme`/`toggleTheme`; warm theme-color values | Mark: theme defaults to the device, with Day/Night overrides. The context is the only place the theme is resolved |
| `ui/index.html` | boot script: no stored choice (or `"system"`) → follow the OS instead of forcing dark; warm theme-color values | avoids a flash of the wrong theme before React mounts |
| `ui/src/components/BreadcrumbBar.tsx` | `ThemeToggleButton` now renders `TethrThemeSwitch` (Auto/Day/Night) | global toolbar is the only theme-control mount point |
| `ui/src/components/SidebarAccountMenu.tsx` (+ test mock) | theme item cycles Auto → Day → Night and shows the current choice | second theme control (mobile) |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/lib/company-routes.ts` | Phase 16 (2026-11-07): + `growth` route, + "Growth" nav item at the top of Operate, + `growth` in `BOARD_ROUTE_ROOTS` (one line each) | the growth board is the COO's home; same registration points as the other Tethr pages |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx`, `ui/src/lib/company-routes.ts` | Phase 17 (2026-11-07): Console renamed **Chat** (Mark's call) — `/chat` route (→ `TethrChat`), `/console` → redirect to `/chat`, nav + palette label "Chat" (nav item moved to the top group, above Dashboard), + `chat` in `BOARD_ROUTE_ROOTS` (one line each) | same registration points; the redirect keeps old links working |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CompanySettingsSidebar.tsx`, `ui/src/components/CommandPalette.tsx` | Phase 17 (2026-11-07): Memory moved off the main sidebar into Company → Settings (Mark: "for now, rework later") — route `company/settings/memory` (→ `TethrMemory`), `/memory` → redirect there, + one Settings-sidebar nav item, palette path updated (one line each) | Settings sidebar is the registration point for settings pages; the redirect keeps old links working |
| `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx` | Phase 18.4 (2026-11-07): nav + palette label "Providers" → "Integrations" (route `/tethr-settings` unchanged; one line each) | the page became the chat's connector/approval settings |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx`, `ui/src/lib/company-routes.ts` | Phase 19.2 (2026-11-07): + `environment` route (→ `TethrEnv`), "Environment" nav item under Integrations, palette entry, + `environment` in `BOARD_ROUTE_ROOTS` (one line each) | Mark asked for a Vercel-style screen to see and add .env settings; same registration points as the other Tethr pages |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx`, `ui/src/lib/company-routes.ts` | Phase 20 (2026-11-07): + `setup` route (→ `TethrSetup`), a "Set up tethr" sidebar item at the top that shows only until setup is complete (`TethrSetupNavItem`), palette entry, + `setup` in `BOARD_ROUTE_ROOTS` (one line each) | Mark asked for a proper from-scratch onboarding with real goals; same registration points as the other Tethr pages |
| `server/src/index.ts` | 2026-11-08: the startup import of `maybeAutoSeed` now comes from `./tethr/boot.js` instead of `./tethr/index.js` (same one line) | `tethr/index.ts` re-exports the whole engine, so importing it at startup loaded every Tethr table and broke core's `server-startup-feedback-export` test (it mocks `@paperclipai/db` with a partial list). `boot.ts` has no static imports beyond types |
| `ui/src/App.tsx`, `ui/src/pages/Auth.tsx` | 2026-11-08: + `<TethrStartupIntro />` beside `<OnboardingWizard />` (one line + import); the sign-in page calls `requestIntro()` when sign-in succeeds (one line + import) | Mark asked for a startup animation when signing in or opening the desktop app; App is the only root mount point, and the sign-in success handler is the only place that knows a sign-in just happened |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx`, `ui/src/lib/company-routes.ts` | Phase 26.5 (2026-11-09): + `learning` route (→ `TethrLearning`), a "Learning" nav item under Growth map, palette entry, + `learning` in `BOARD_ROUTE_ROOTS` (one line each) | the Learning page; same registration points as the other Tethr pages |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx`, `ui/src/lib/company-routes.ts` | Phase 26.9 (2026-11-09): + `growth-map` route (→ `TethrGrowthMap`), a "Growth map" nav item under Growth, palette entry, + `growth-map` in `BOARD_ROUTE_ROOTS` (one line each) | Mark asked for the growth map as its own screen; same registration points as the other Tethr pages |
| `ui/src/components/SidebarAgents.tsx` | Phase 18.1 follow-up (2026-11-07): the sidebar agent list also hides agents whose `pauseReason` starts with "archived" (the fresh-start archive), not just terminated ones (one line) | Mark still saw the 9 archived specialists in the sidebar; the Company page's Archived group is where they live now and where Restore is |
| `ui/src/App.tsx` | Phase 27 (2026-11-10): the two root redirects go to `chat` instead of `dashboard` (one word each), and `<TethrFirstRunToSetup />` sits beside `<TethrStartupIntro />` (one line + import) | the app opens on tethr's chat; a first run reaches setup from any page |
| `ui/src/components/SidebarAgents.tsx` | Phase 27: the list renders through `lib/tethr-agent-tree.ts` (a lead's sub-team nests under it and folds); `SidebarAgentItem` takes `depth` and `fold` | the only place the sidebar's agents are drawn; flat as before when nobody has a sub-team |
| `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx`, `ui/src/components/MobileBottomNav.tsx` | Phase 27: "Queue" → "Needs you" (the sidebar item is `<TethrNeedsYouNavItem />`, which carries the count) | one name for what waits on a person |
| `ui/src/components/Sidebar.tsx` | Phase 27 follow-up (2026-11-10): the "New Issue" button at the top is removed and "Needs you" moves up, right under Chat and above Dashboard | the chat is the main way in (Mark); New issue stays in the command palette and on the Issues page |
| `ui/src/components/Sidebar.tsx` | 2026-11-10 (Mark: "the work tabs aren't really needed… too many items on the sidebar"): the "Work" section (Issues, Routines, Goals) is gone (Workspaces keeps its own section, only when that experiment is on); those pages open from links at the top of Growth ("Goals", "All tasks", "Schedules"). Projects renders only when the company has an unarchived project (same query and key as `SidebarProjects`). Growth map's nav item is `TethrGrowthMapNavItem` ("level up" marker) | routes untouched, only nav links; the pages stay reachable from Growth and the command palette |
| `ui/src/components/SidebarAgents.tsx` | 2026-11-10: the row for tethr itself (`isTethrAgent`: `adapterConfig.agentTag === "@tethr"`) draws tethr's nebula mark instead of its `target` icon (one line + one import) | tethr shared the Paid Ads agent's icon; Mark: "the tethr… doesn't have an icon like the rest" |
| `ui/src/components/SidebarAccountMenu.tsx` | 2026-11-09: + `<DesktopTerminalButton />` beside the account button (the row becomes a flex row; the account button keeps the remaining width). The icon renders only inside the Tethr desktop app and only asks the app to show or hide its terminal panel | Mark asked for "a small icon at the bottom" to open a terminal inside the desktop app; the account row is the sidebar's bottom edge |
| `ui/src/components/SidebarAccountMenu.tsx` (+ test) | 2026-11-11: + `<TethrVersion />` (quiet mono "v1.02") between the account button and the terminal icon, and the account menu's version line reads `tethr v{TETHR_VERSION} · Paperclip {version}` (it showed Paperclip's 0.3.1 labelled as tethr's) | Mark: "a version number in the bottom left of the sidebar… start this at 1.02"; the version lives in `TETHR_VERSION` (packages/shared/src/tethr.ts) |
| `ui/src/components/Sidebar.tsx` (+ test), `ui/src/components/CommandPalette.tsx`, `ui/src/pages/Dashboard.tsx`, `ui/src/App.tsx` | 2026-11-11 (Mark, after a sidebar review: "you can reorganize how you recommended but please keep skills tab"; the growth map is "an overwhelming bunch of dots and content which is useless"): the sidebar is Chat · Needs you · Growth · Team · Drive, then Agents, **Knowledge** (Memory, Learning, Skills) and a folded **Settings** group (`<TethrSettingsNavGroup />`: Integrations, Budgets, Activity, Environment for instance admins only, Company settings). "Operate", "Company" and the Dashboard and Growth map items are gone from the sidebar (routes untouched; Dashboard stays in the palette). The Team item (`/company-view`, renamed from "Company") carries the live-run count Dashboard had. Palette: "Growth map" → "Growth", "Company" → "Team", Memory → `/memory`. App: `/memory` renders `TethrMemory` instead of redirecting to `/company/settings/memory` (under that path the shell swaps to the settings sidebar). Dashboard: the "Pending Approvals" card links to `/queue` instead of core `/approvals`, whose Approve skips tethr's gate (the same hole that retired the Inbox) | nav registration points; one line each in the palette, App and Dashboard |
| `ui/src/App.tsx`, `ui/src/components/Sidebar.tsx`, `ui/src/components/CommandPalette.tsx` | 2026-11-11, later the same day (Mark: "I still wanted the growth map but… more succinct… nested with skills"): `growth-map` renders `TethrSkills` (the growth map as a short list with each area's skills) instead of the galaxy; the sidebar's Knowledge → Skills is `<TethrSkillsNavItem />` (→ `/growth-map`, keeps the "level up" marker) instead of a link to core `/skills`; palette + "Skills" (one line each). Core `/skills` (Paperclip's internal skill library) is untouched and linked from the page's foot | same registration points as the other Tethr pages |
| `ui/src/components/Sidebar.tsx` (+ test), `ui/src/components/CommandPalette.tsx` | 2026-11-11 (Mark: "growth should be called analytics"): the `/growth` item is labelled "Analytics" with the ChartColumn icon (route unchanged; one line each) | same registration points |
| `ui/src/components/SidebarAccountMenu.tsx` | 2026-11-11: + `<RefreshButton />` between the version and the terminal icon (one line + import) | Mark asked for a refresh icon next to the version |
| `server/src/services/heartbeat.ts` | 2026-11-11: `finalizeAgentStatus`'s update gains `notInArray(agents.status, ["paused", "terminated"])` in its `where` (one line) | it read the status, then wrote "idle" at a run's end, so a pause landing in between (tethr pausing an agent mid-run) was silently undone; found by a test that flaked under load. Upstreamable |
| `server/src/middleware/private-hostname-guard.ts` | 2026-11-11: checks the Host header AND X-Forwarded-Host (each must be allowed) instead of believing X-Forwarded-Host over Host; exports `requestHostnames` / `isHostnameAllowed` | tethr security audit C3: a page on a rebound domain sent `X-Forwarded-Host: localhost` itself and got the whole API as the instance admin (local_trusted). Upstreamable |
| `server/src/middleware/board-mutation-guard.ts` | 2026-11-11: a `local_implicit` mutation is refused when `Sec-Fetch-Site: cross-site` or an Origin header names another site (`isCrossSiteLocalRequest`) | audit C3/M4: every loopback request is the admin, so a website could POST body-less or form requests. Native clients send neither header. Upstreamable |
| `server/src/realtime/live-events-ws.ts` + `server/src/index.ts` | 2026-11-11: the upgrade handler runs the same Host check and an Origin check (`upgradeAllowed`) when the private hostname guard is on; index.ts passes the allow set | audit C3: the live-events socket had no Host or Origin check. Upstreamable |
| `server/src/app.ts` | 2026-11-11: every response carries `Content-Security-Policy: img-src 'self' data: blob:; frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN` | audit H1 + M3: a Markdown image in model text fetched another site with data in its URL; any site could frame the app over Approve |
| `ui/src/components/MarkdownBody.tsx` | 2026-11-11: `img` is always overridden; an image from another site renders as "Image not loaded: …" (`SafeImg`, `lib/safe-image.ts`) | audit H1, same reason (defense in depth behind the CSP) |
| `server/src/index.ts` | 2026-11-12 (phase 34): + `await prepareTethr(db)` before `maybeAutoSeed`, and its name in the existing import from `./tethr/boot.js` | the stores must be restored from their mirror, and missed schedules sorted, before anything is served or core's scheduler ticks; `maybeAutoSeed` is not awaited. It returns at once under tests and never throws |
| `server/src/middleware/logger.ts` | 2026-11-12 (phase 34): the logger's `redact` option is `REQUEST_LOG_REDACTION` from `server/src/tethr/log-safety.ts` instead of the one path `req.headers.authorization` (one config line + its import) | security audit: a failed request logged its whole body (a refused key save kept the key) and the cookie header. The list and its rules live in tethr's file; upstream's logger keeps its shape. Upstreamable as a wider redaction list |
| `server/src/middleware/logger.ts` | 2026-11-13 (security audit fixes): `customErrorMessage` returns `requestErrorMessage(...)` from `server/src/tethr/log-safety.ts` (one line + its import) | security audit B6: the request log's one-line message was built from the raw error text, so a failed query's values ("params: …") reached the log even though the error fields were redacted. Same words, the values dropped. Upstreamable |
| `Dockerfile` | Phase 1: `ARG INSTALL_AGENT_CLIS` around the CLI install, and a `HEALTHCHECK` on `/api/health`. 2026-11-12 (phase 34): the Claude CLI is pinned (`ARG CLAUDE_CODE_VERSION`, was `@latest`); `ARG INSTALL_TETHR_DOC_TOOLS` adds poppler and Playwright's headless Chromium under `PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers` (outside the `/paperclip` volume). Not built or run | the chat is the Claude CLI, so a rebuild must not change it; PDFs need Chromium and `pdftotext` |
| `docker/docker-compose.yml` | 2026-05-16 ("add infra, draft 1", before the tethr build): builds `Dockerfile.local` (via `SCOUT_DOCKERFILE`), reads `../.env`, sets `PAPERCLIP_HOME`/`INSTANCE_ID`/`CONFIG` and `PAPERCLIP_MIGRATION_AUTO_APPLY`, renames the volume `scout-data`, and **gives `BETTER_AUTH_SECRET` a default (`paperclip-dev-secret`) where upstream refuses to start without one** | local compose convenience from the Scout era. The default secret makes this file unfit for anything reachable by others: set a real `BETTER_AUTH_SECRET`, or restore upstream's line at the next merge |
| `server/package.json`, `pnpm-lock.yaml` | + four server dependencies: `marked`, `docx`, `pptxgenjs`, `playwright` (and their lockfile entries) | the document renderers (phase 13 mirror, phase 22 `make_document`): Markdown, Word, PowerPoint, and Chromium for PDFs |
| `server/src/__tests__/board-mutation-guard.test.ts`, `server/src/__tests__/private-hostname-guard.test.ts` | 2026-11-11: + cases for the two guards' new rules (cross-site requests refused on a local install; Host and X-Forwarded-Host both checked) | tests for the audit's core changes in the rows above; they go upstream with them |
| `ui/public/favicon.svg`, `ui/public/favicon.ico`, `ui/public/favicon-16x16.png`, `ui/public/favicon-32x32.png`, `ui/public/apple-touch-icon.png`, `ui/public/android-chrome-192x192.png`, `ui/public/android-chrome-512x512.png`, `ui/public/site.webmanifest` | the icons are tethr's nebula mark (drawn by `scripts/tethr-icon/`); the manifest says tethr, with the Night ground as its colours | the app's own mark and name |
| `ui/src/components/Sidebar.test.tsx`, `ui/src/components/SidebarAccountMenu.test.tsx` | the tests behind the "(+ test)" notes in the Sidebar and SidebarAccountMenu rows above: the sidebar's order and groups; the theme item and the version line | they test core files this table already lists |
| `ui/src/context/BreadcrumbContext.tsx` | the browser tab's title ends with the product name from `ui/src/lib/brand.ts` instead of the literal "Paperclip" (one line + import) | the one place the tab title is built |
| `ui/src/pages/InviteLanding.test.tsx` | expects tethr's wording, and the mark as an inline `svg` where upstream had an `img` | follows the invite page's wording and tethr's mark |
| `ui/src/components/ActivityCharts.tsx` | reskin (2026-05-20): `data-tethr-chart-bar` on the four chart bars | a hook for the brand layer to style the bars; no behaviour change |
| `ui/src/components/CompanyPatternIcon.tsx` | reskin (2026-05-20): the dithered colour pattern (about 170 lines) is replaced by a monochrome placeholder; the colour prop is kept and unused | the brand is monochrome. **A real rewrite of a core component: expect a conflict here on a merge** |
| `ui/src/components/IssueLinkQuicklook.tsx`, `ui/src/components/IssueLinkQuicklook.test.tsx`, `ui/src/components/IssuesQuicklook.tsx` | reskin (2026-05-20): the issue quicklook opens on a click, not on hover (hover only warms the cache); the first click on a link opens it, the link inside navigates | hover popovers got in the way. **A behaviour change in core components: expect a conflict here on a merge** |
| `ui/src/adapters/codex-local/config-fields.tsx`, `ui/src/adapters/dynamic-loader.ts`, `ui/src/adapters/openclaw-gateway/config-fields.tsx`, `ui/src/components/AccountingModelCard.tsx`, `ui/src/components/CloudAccessGate.tsx`, `ui/src/components/ExecutionWorkspaceCloseDialog.tsx`, `ui/src/components/IssueChatThread.test.tsx`, `ui/src/components/IssueChatThread.tsx`, `ui/src/components/IssueChatThreadSystemNotice.test.tsx`, `ui/src/components/IssueRecoveryActionCard.tsx`, `ui/src/components/IssueRunLedger.tsx`, `ui/src/components/IssueScheduledRetryCard.tsx`, `ui/src/components/JsonSchemaForm.tsx`, `ui/src/components/OutputFeedbackButtons.tsx`, `ui/src/components/ProjectProperties.tsx`, `ui/src/components/RoutineHistoryTab.tsx`, `ui/src/components/RoutineVariablesEditor.tsx`, `ui/src/components/WorkspaceRuntimeControls.tsx`, `ui/src/components/agent-config-primitives.tsx`, `ui/src/context/BreadcrumbContext.test.tsx`, `ui/src/lib/issue-chat-messages.ts`, `ui/src/pages/AgentDetail.tsx`, `ui/src/pages/CliAuth.tsx`, `ui/src/pages/CompanyEnvironments.tsx`, `ui/src/pages/CompanyImport.tsx`, `ui/src/pages/CompanyInvites.test.tsx`, `ui/src/pages/CompanyInvites.tsx`, `ui/src/pages/CompanySettings.tsx`, `ui/src/pages/CompanySkills.tsx`, `ui/src/pages/DesignGuide.tsx`, `ui/src/pages/ExecutionWorkspaceDetail.tsx`, `ui/src/pages/InstanceGeneralSettings.tsx`, `ui/src/pages/InviteLanding.tsx`, `ui/src/pages/InviteUxLab.tsx`, `ui/src/pages/NewAgent.tsx`, `ui/src/pages/PluginManager.tsx`, `ui/src/pages/ProfileSettings.tsx`, `ui/src/pages/ProjectWorkspaceDetail.tsx`, `ui/src/pages/RoutineDetail.tsx`, `ui/src/pages/Routines.tsx`, `ui/src/pages/RunTranscriptUxLab.tsx`, `ui/src/pages/Secrets.tsx`, `ui/src/pages/SystemNoticeUxLab.tsx`, `ui/src/pages/secrets/ImportFromVaultDialog.test.tsx`, `ui/src/pages/secrets/ImportFromVaultDialog.tsx` | **wording only**: "Paperclip" → "tethr" in text people read (labels, help text, empty states, error messages) and in the tests that assert it. Nothing else differs in these 45 files (checked line by line, 2026-11-13) | the product is called tethr. Each is a small textual conflict at most on a merge; a later pass could move the name into `ui/src/lib/brand.ts` and shrink this row to nothing |
| `.gitignore` | + `.tethr-data/`, Terraform state files, the Command Center's built app, and the nested `tethr-site/` repository | local data and build output |
| `.env.example` | + Tethr vars (commented, blank) | 12-factor |
| `README.md` | + a 5-line fork banner above the upstream header pointing at `TETHR-ENGINEERING.md` + `CLAUDE.md` | an engineer landing on the repo has to be told this is a fork and where the map is; upstream's README body is untouched below it |
| `ui/src/App.tsx`, `ui/src/lib/company-routes.ts` | 2026-11-18: tethr's page names are one exported list, `TETHR_ROUTE_ROOTS` (spread into `BOARD_ROUTE_ROOTS`), and App.tsx sends each bare one to the company with `UnprefixedBoardRedirect` (one line + import). Before, `localhost:3100/chat` was read as a company called "CHAT" and landed on `/chat/chat`, Company not found | the same redirect core already uses for bare `/issues` and `/agents`; one list keeps the two places in step |

**Reconciled against upstream, 2026-11-13 (phase 34).** `git diff --diff-filter=M --name-only
$(git merge-base upstream/master HEAD) HEAD` lists **98 files the fork changed that exist upstream**
(merge-base `4c47eb46c`, 2026-05-15; the fork is 914 commits behind `upstream/master`). Every one of
the 98 is named in the table above; 70 were missing before this pass (45 of them wording only). No
upstream file is deleted or renamed. Everything else in the fork is new files. To check again, run
that command and look for each path in this section.

An earlier note here counted 12 modified files against `436dc2b7`, which was the fork's own reskin
commit, not upstream, so it left out everything the reskin had already changed.

Where a merge will hurt most, in order: `ui/src/components/Sidebar.tsx`, `SidebarAccountMenu.tsx`,
`SidebarAgents.tsx`, `App.tsx` and `CommandPalette.tsx` (rewritten nav), `CompanyPatternIcon.tsx` and
the two quicklook components (reskin rewrites), then the server files changed for the security
audit (small, and upstreamable).

## Assumptions

- "Task board" DoD item is satisfied by core Issues (hierarchical, statuses, assignees) —
  surfaced from Tethr nav; no parallel task system built.
- Core `Approvals`/`Activity`/`Costs` pages remain; Tethr's Queue/Audit/Budgets pages are
  the product surfaces over the same data + Tethr gating data.
- The bundle's `wandr-destination-brief` skill is missing upstream (flagged in bundle);
  Compass runs against a mock brief generator in the LLM provider — noted, not a blocker.
- Google Ads MCP / Chrome action layer are laptop-bound per handoff.md → Tailwind stays
  recommendation-only with hard spend gates in this build.
- Heartbeat cadences map 1:1 from manifest cron strings into core routines. They seed
  `active` (matching production-enabled workflows) except Sonar, which seeds `paused`
  exactly as in production since 2026-03-25. Active routines run the mock provider on
  their schedule — a live company, with gated work stopping in the Queue.
- Upstream bug observed (not fixed, to stay merge-safe): core company `remove()` deletes
  `heartbeat_runs` before `cost_events` and predates routines/budget-policy tables, so
  deleting a company with cost-linked runs fails on FK order. Tethr tables all cascade
  on company delete (migration 0087) so they never add to the problem.
- Pre-existing test failure (verified on baseline 436dc2b7 in a clean worktree):
  `server/src/__tests__/heartbeat-comment-wake-batching.test.ts` — two 90s-timeout
  cases fail before and after this build identically. Final state: server suite
  1814 passed / 2 pre-existing failures; Tethr suite 10/10; UI 987/987; shared+db green.
