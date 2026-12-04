# CLAUDE.md — Tethr on Paperclip

Guidance for Claude Code (and any agent) working in this repo. Read this first, every
session. It is the operating contract for the **Tethr buildout**; the phase-by-phase plan
lives in `docs/tethr-buildout/`.

---

## What this repo is

This is **Mark's fork of [Paperclip](https://github.com/paperclipai/paperclip)**, and
**Tethr is a product built inside it the way Chrome is built on Chromium** (see
`ARCHITECTURE-LOCAL.md`). Paperclip core is the engine — companies, agents, heartbeats,
routines (cron), approvals, budget policies, cost events, activity log, storage service.
Tethr is Wandr Health's marketing/distribution operator, layered on top **through the
engine's own seams**, never by forking the engine.

- `origin` = `github.com/Wandr-Health-Inc-Engineering/paperclip` (Wandr fork). Work branch: `mark-sandbox`; the buildout branch is `tethr-buildout` (off `mark-sandbox`).
- `upstream` = `github.com/paperclipai/paperclip` (the public project). We merge *from* it; we never push *to* it.
- Tethr V1 (12 phases) + V2 (6 phases) are **already built and complete** (2026-06-12). The buildout in `docs/tethr-buildout/` is deployment + live integrations + laptop migration on top of that — not a rebuild. Read `docs/tethr-buildout/00-current-state-and-gap-analysis.md` for what already exists.

### Layer map (from ARCHITECTURE-LOCAL.md)

```
Layer 3  Content   Wandr company (seeded): ONE agent — Tethr (@tethr), the coordinator
Layer 2  Tethr     server/src/tethr/** — routing, gating, drive, memory, notify, llm, seed, tools
Layer 1  Shell     ui/src/pages/tethr/** — Console, Company, Queue, Drive, Runs, Budgets, Audit, Memory, Settings, AgentPage
Layer 0  Paperclip untouched engine (heartbeats, routines, approvals, budgets, costs, storage)
```

**Phase 11 clean slate (2026-07-11, Mark's call — 12 agents were overwhelming to manage):**
the default org is now company **Wandr** (prefix `WD`) with a single agent, **Tethr**
(`@tethr`) — the orchestrator / AI chat / coordinator. Tag `@tethr` on Slack, DM the bot, or
use the Console chat: every request lands on Tethr (`@tethr.chat` answers directly,
`@tethr.plan` drafts internal briefs to the Drive). Specialists get re-added one at a time as
rows in Tethr's routing table. Seed: `seed/tethr-core.ts`. Router resolution:
`org.getRouterProfile` — `@tethr` first, `@helm` legacy fallback. Slack answers now post back
into the originating thread/DM.

The old **Wandr Growth** org (CEO → Helm → Atlas/Compass/Voyager/Sonar/Tailwind/Ledger/
Herald/Beacon + Sentry/Pulse, 22 subagents, 4 divisions) is **archived on first boot, never
deleted** — the parts bin for re-adds. Its seed stays in `seed/seed.ts`/`wandr-growth.ts`
(`POST /api/tethr/seed {"org":"growth"}`), its tests still run against it, and all tool/check
code (Sentry, Pulse, Google Ads, Keyword Planner) stays live and allowlisted.

### AI organization — the CEO + the conductor (phase 12, Mark's model 2026-07-12)

"Run like Paperclip intended" = an org, not one chatbot. Mark's shape (his exact call):

- **@tethr = the conductor (Jarvis).** `reportsTo: null`, a SEPARATE root — the
  communicator/manager between the human team and the agents, off to the side, NOT in the
  command chain. Its title/mission were reframed to "Conductor — the interface between the team
  and the agents." Still the router (`getRouterProfile`).
- **CEO (`@ceo`, codename "CEO") = head of the AGENT org.** `reportsTo: null` too (a second
  root, tier 0). Holds the mission, sets priorities, delegates; specialists report up to IT.
  Real agent (not the old hollow placeholder): `@ceo.plan` subagent drafts a priorities brief
  (internal → Drive), $25/mo hard-stop, daily 8 AM planning heartbeat **seeded PAUSED**.
  Seed: `seed/ceo.ts` `seedCeoAgent(db, companyId)` — additive + idempotent, run from
  `maybeAutoSeed` (fills the live org on boot) and the default `/seed` endpoint. It also adds a
  `@ceo` routing row to @tethr. Rendered in the tier-0 banner on the Company page (divisionId
  null; the banner's old hardcoded "placeholder" label is gone). Tests: `tethr-ceo.test.ts`.
- **Specialists** report to the CEO. Add one at a time, each seeded paused, each a row in
  @tethr's routing table. First one: **Radar** (@radar, market research) — born via the
  factory. (Journal, the blog writer, is deferred: Mark decided rerouting his existing
  Claude blog flow into Tethr isn't cost-efficient; the org does NET-NEW work instead.)
- **Factory tool grants are real (2026-07-13 fix).** A created agent's tools used to be
  dropped on the floor — `tethr_subagents` had no `tools` column and `toolsetForSubagent`
  read a static code allowlist that never listed factory agents, so every CEO-created agent
  got baseline-only (drive/memory/escalate) and could never fetch. Now: `tethr_subagents.tools`
  (migration **0093**, nullable jsonb) holds the authoritative grant; the factory persists
  `spec.tools` per subagent; `toolsetForSubagent` prefers the DB grant (NULL = fall back to the
  static allowlist for the built-in agents). `seed/backfill-tools.ts` heals pre-0093 factory
  agents (identified by their `tethr-factory` budget-policy author) with a read-only research
  default (`web_fetch,reddit_scan,cdc_scan,keyword_ideas`), run from `maybeAutoSeed` + `/seed`.
  Locked by `tethr-agent-tools.test.ts` + factory tests.
- **CDC is a 403 wall — use `cdc_scan`, not `web_fetch` on www.cdc.gov (2026-07-13).**
  `www.cdc.gov` (Akamai) 403s every server-side GET regardless of user-agent, so direct
  fetches always dead-ended. `web_fetch` now short-circuits known bot-walled hosts with an
  actionable redirect (no more "proceed with what you know" — that invited fabrication), and
  `cdc_scan` merges two *fetchable* feeds: CDC travel notices (`wwwnc.cdc.gov` RSS) + WHO
  Disease Outbreak News (`who.int` OData JSON), fixture fallback only if both fail.
- **Tinkr (`@tinkr`) = the org mechanic** (phase 12, Mark's spec — "Tinkr" no e). Modifies
  existing agents: rename / title+mission / budget / subagent spec / pause-resume /
  schedule. Reached ONLY via @tethr routing (no Tinkr Slack bot). Every change is staged by
  the `stage_org_change` tool (granted solely to `@tinkr.change`) as a gated `org_change`
  output (`org` sensitivity gates) → Queue + Slack → approving APPLIES it
  (`gating.approveOrgChange` → `org-changes.ts` `applyOrgChange`) and logs it in
  **`tethr_org_changes`** (migration 0092) with before/after. **Revert is git-style**: the
  Company-page change log's Revert button (`POST /org-changes/:id/revert`) stages the
  INVERSE change through the same gate; history is append-only. Guardrails: @tethr/@ceo/
  @tinkr can't be renamed/paused; $100/mo budget ceiling; no create/delete. Rename cascades
  tag everywhere (profile, subagent tags, adapterConfig, all routing tables). Seed:
  `seed/tinkr.ts` ($10/mo cap, no heartbeat, reports to CEO). Tests: `tethr-tinkr.test.ts`.
- **Patch (`@patch`) = the debug agent** (phase 12, Mark's spec 2026-07-13, name "Patch").
  Tag `@tethr` when something breaks; Tethr routes to Patch. It reads the failure log via the
  **`read_failures`** tool (recent `tethr_route_runs` where status=failed or error set — request +
  error + last hops; **DB only, no filesystem, company-scoped**; granted ONLY to `@patch.diagnose`),
  diagnoses the root cause, and writes a **Claude-Code-ready fix report** (what broke · likely
  file/cause · paste-ready prompt · any human step) into the shared workspace under `07 Debug/`
  (via the `[file-under: 07 Debug]` directive). Read-only — it never applies a fix. Reports are
  `internal` → auto-publish (no gate). Seed: `seed/patch.ts` (@patch reports to CEO, $10/mo cap,
  **no heartbeat**, on-request only; @tethr routing row for error/broke/failed/debug keywords).
  Wired into `maybeAutoSeed` + `/seed`. Tests: `tethr-patch.test.ts`. `KIND_BY_SUBAGENT_KEY.diagnose
  = "document"`.
- **Filer (`@filer`) = the file archivist** (phase 15, 2026-07-19). The ONLY way an agent can
  "delete" a file: ask @tethr ("delete the file …") → routes to `@filer.archive` → the
  **`stage_file_archive`** tool (granted solely to @filer.archive) validates and stages a gated
  **`drive_change`** output with the new **`destructive`** sensitivity → the human confirms in the
  Queue or by replying "approve"/"confirm" in the Slack thread → `gating.approveDriveChange` applies
  a SOFT archive (shared 00 Tethr → `99 Archive` via `fsArchive`; internal Drive → `/archive` via
  `archiveNode`) — **never a hard delete** (grep-proofed). `destructive` is gated AND structurally
  excluded from auto-approve (only `org` auto-approves), so a deletion can never happen without an
  explicit human yes. Validation (`drive-changes.ts`): root-confined, files-only, protected paths
  (99 Archive, /archive, root, root-level "00 " docs + the launcher), unique-basename fuzzy
  resolution in the shared store; apply re-validates — a vanished file closes the output
  `rejected` + `meta.applyError` (Queue never wedges) and Slack says so honestly. Seed:
  `seed/filer.ts` (reports to CEO, $10/mo hard-stop, no heartbeat) in `maybeAutoSeed` + `/seed`.
  Tests: `tethr-filer.test.ts` (11). No DB migration (kind/sensitivity are text columns).
- **Slack images (2026-07-13 fix):** every inbound Slack image is normalized through **sharp**
  (`fetchSlackImageAttachments` in slack.ts) — decode + EXIF-rotate + resize ≤1568px + re-encode
  JPEG — so iPhone HEIC and oversized photos work, and a non-image (a Slack login page returned
  when the bot lacks the `files:read` scope) throws in sharp and is dropped with an actionable log
  instead of 400-ing the whole request. Accepted mimetype widened to `image/*` (sharp is the
  gatekeeper). **Manual gate: the Slack app needs the `files:read` scope** or image downloads
  return HTML.
- **Slack formatting:** outbound answers pass through `toSlackMrkdwn` (slack.ts) — GFM
  headers/bold/tables/links → Slack mrkdwn (tables become labeled bullets). Never post raw
  `##`/`**`/pipes again. Since phase 34 a link is written `text (url)`, and `&`, `<`, `>` are
  escaped (see "Health, alerts and the host").

### Phase 16 — growth operations control plane (2026-11-07, Mark as COO)

**Identity:** Tethr is Wandr's **growth operations control plane** — its job right now is
**acquiring customers** (go-to-market + growth). Every recurring piece of growth work is a
workflow with an owner, a cadence, a deliverable and a gate; @tethr is the front door, @ceo sets
the weekly growth plan and delegates, specialists do the work as **tasks**, humans approve in the
**Queue**. Patient-data wall unchanged. Plan: `tasks/phase-16.md`.

**Delegation backbone (16a, built) — Tethr now rides Paperclip's tasks (issues):**
- **Agents work tasks.** A wake carrying `context.issueId` (assignment, delegated sub-task,
  roll-up, routine task) runs `executeTask` in `adapter.ts`: load the task (brief, comments,
  children) → claim it (`checkout`) → `routeRequest` at that agent with invocation `task` →
  comment the result → move it (`nextTaskStatus`: answer/published → `done`, gated → `in_review`,
  delegated/open children → `blocked`, failed → left to core recovery). No task id → the old
  standing heartbeat, unchanged. Digest/site_audit/pulse modes run as before and close their task.
- **Agents delegate.** `delegate_task` (tools/internal.ts), granted to `@ceo.plan` + `@tethr.plan`:
  creates a child task for an agent by tag and wakes it (core `createChild` +
  `queueIssueAssignmentWakeup`). From a Console/Slack run with no task, a **root task** owned by
  the delegator is created first. When the last child closes, `tasks.setStatus` wakes the
  parent's owner (`issue_children_completed`) → roll-up run with delegation OFF → root `done`.
  Limits (`TASK_LIMITS`): depth ≤ 2, ≤ 6 children per task, no self/unknown/paused targets.
  Delegated tasks carry `originId = "tethr:delegation"`. Delegators see the live agent roster in
  their system prompt.
- **Queue closes the loop.** Outputs made while working a task carry `meta.taskIssueId`;
  `gating.decide` (now a wrapper over `decideOutput`) moves the task by the output's FINAL status:
  approve → `done` (wakes parent), reject → `cancelled`, changes requested → stays `in_review`
  (revisions keep the link).
- **Why the wake helpers live in tasks.ts:** core wakes parents/dependents in the issue PATCH
  *route*, not the service — Tethr updates via the service, so `tasks.ts` mirrors those side
  effects. No core files edited.
- **Mock:** `parseDelegations` ("delegate X to @rank and Y to @tank") makes delegation
  deterministic offline. Tests: `tethr-tasks.test.ts` (8, incl. full end-to-end chains through
  core's real wake/run loop).
- **Explicit hand-offs go to the head of growth.** A request that names a hand-off ("delegate X
  to @rank and Y to @tank", `parseDelegations` in `delegation-parse.ts`) is routed `@tethr →
  @ceo` before planning/classification, so it becomes tracked tasks instead of one named
  specialist doing it inline. The CEO routing row also claims growth-plan / campaign / delegate
  phrasing (propagated to live orgs by `healTethrRoutingCopy`).

**Growth workflows + growth board (16, built):**
- `seed/growth-workflows.ts` — four recurring growth playbooks as core routines, **all seeded
  PAUSED with their schedule trigger disabled** (Mark switches each on from its routine page):
  Weekly growth plan (@ceo, Mon) · SEO + AI-search content engine (@ceo → delegates @rank +
  @tank, Tue) · Seasonal demand scan (@rank, monthly) · Weekly growth review (@tethr, Fri). The
  routine description IS the playbook — when it fires, core opens a task with that brief and the
  owner works it in task mode. Also reframes @ceo as **"Head of growth"** (title + mission), only
  where they're still the seeded defaults. Wired into `maybeAutoSeed` + `POST /tethr/seed`.
- **Growth board** — `GET /tethr/:companyId/growth` (`growth.ts` `growthBoard`) + page
  `ui/src/pages/tethr/TethrGrowth.tsx` at `/growth` (top of Operate nav): counts, "waiting on you"
  glass cards that deep-link to the Queue item, lanes (Working · Waiting on sub-tasks · Up next),
  done this week, and the workflows with on/paused state. Tests in `tethr-tasks.test.ts` (11).
- Verified live: "plan our spring-break malaria push: delegate keyword research to @rank and a
  GEO audit of the malaria page to @tank" → @tethr → @ceo → WD-2 (@rank) + WD-3 (@tank) worked
  and closed → @ceo roll-up closed WD-1, all visible on the board.
- **Next:** the memory layer (Phase 17: kinds, `remember` tool, relevance recall, editable Memory
  page); Hermes as an agent when Mark installs it (`hermes_local` adapter already in the fork).

### Fresh start — only @tethr (phase 18, 2026-11-07)

Mark's call, the first step of the chat-first Tethr v1 plan (each chat thread will drive one real
Claude Code session with his connectors — built separately under `server/src/tethr/assistant/**`).
The specialists were barely used (in the last 100 requests @tethr handled 35, each of the others
1–9; @ceo sat in an error state), so they are **archived, not deleted**, and Tethr starts fresh with
@tethr alone. Their code and seed functions stay in the repo as the parts bin.
- **Archive** (`seed/fresh-start.ts` `archiveSpecialists(db, companyId)`): finds @ceo @radar @remedy
  @cgo @rank @tank @tinkr @patch @filer by profile tag (@radar/@remedy/@cgo exist only in the DB,
  factory-made) → agent `status: "paused"`, `pauseReason: "archived: fresh start"` (**never
  terminated** — core refuses to resume a terminated agent); pauses their routines and disables
  those routines' triggers (the `archiveWandrGrowth` pattern), plus @tethr's own "Weekly growth
  review" (no default briefs); strips every @tethr routing row whose `to` is one of those tags.
  Idempotent ("ensure archived" — a specialist added later is merged in).
- **Stash = run-once marker:** what it changed (prior agent status/pauseReason/pausedAt, routine
  statuses, enabled triggers, removed routing rows + their index) is written to the instance-dir
  **`tethr-archive.json`** (`TETHR_ARCHIVE_FILE` overrides it for tests). `maybeAutoSeed` and
  `POST /tethr/seed` call `archiveSpecialistsOnce`: a company with any record (archived or
  restored) is never re-archived, so a restore survives restarts.
- **Restore** (`restoreSpecialists`): puts back exactly what was stashed — prior statuses (an agent
  someone had paused keeps its own reason), routine statuses, triggers re-enabled through the
  routine service (fresh `nextRunAt`), routing rows at their old positions. Anything a human
  changed since is left alone. The record flips to `restored`.
- **Routes (humans only — agents get 403):** `GET /tethr/:companyId/specialists/archive` (state),
  `POST …/specialists/archive`, `POST …/specialists/restore` (409 when nothing is archived). Both
  mutations write to the activity log.
- **No more auto-seeding them:** `maybeAutoSeed` and `POST /tethr/seed` run the specialist seeds
  (`seedCeoAgent`, `seedTinkrAgent`, `seedPatchAgent`, `seedFilerAgent`, `seedRankAgent`,
  `seedTankAgent`) and `seedGrowthWorkflows` only when **`TETHR_SEED_SPECIALISTS=true`** — and then
  skip the boot archive (opting in means you want them live). Their suites call the seed
  functions directly, unchanged. `healTethrRoutingCopy` re-adds the @ceo row only when one is
  already there, so it never undoes the strip.
- **Routing fallback:** `routing.ts` `runAgentStep` sends work aimed at a `paused`/`terminated`
  agent to @tethr (a `fallback → @tethr` hop; @tethr's own subagents classify it; the original
  chain keys are dropped). Orgs without @tethr (the legacy Wandr Growth org) keep the old
  behavior. With no @ceo row there's no explicit hand-off either, so a Slack/chat ask never
  reaches @ceo.
- **Company page:** archived agents leave the Organization/System sections and sit in a collapsed
  **Archived** group at the bottom (frost panel, chevron toggle, "Restore all" with an inline
  confirm). Classified by `pauseReason === "archived: fresh start"` (`TETHR_ARCHIVE_PAUSE_REASON`).
- **Cost fix (same phase):** `adapter.ts` reported a run's cost only in `resultJson.costUsd`, but
  core `heartbeat.updateRuntimeState` bills the TOP-LEVEL `result.costUsd` — so live heartbeat and
  task runs recorded $0. It now returns both.
- Tests: `tethr-fresh-start.test.ts` (12 — archive idempotent, routines/triggers off, rows
  stripped, heal doesn't re-add @ceo, restore exact, fallback to @tethr, no @ceo hand-off,
  top-level cost).

## Where the Tethr layer lives (all additive)

- `server/src/tethr/**` — the whole L2 engine: `routing.ts`, `worker.ts`, `gating.ts`, `drive.ts`, `org.ts`, `memory.ts`, `notify.ts`, `digest.ts`, `state.ts`, `export.ts`, `adapter.ts`, `index.ts`, plus `llm/` (mock ↔ claude), `tools/` (allowlisted registry), `seed/` (`wandr-growth.ts`).
- `server/src/routes/tethr.ts` — the Tethr REST surface. (`routes/health.ts` = the existing `/health` + `/api/health` health endpoints — reuse, don't add another.)
- `ui/src/pages/tethr/**` + `ui/src/components/tethr/**` — the 10 pages.
- `packages/db/src/schema/tethr_*.ts` — 8 tables (`tethr_divisions`, `tethr_agent_profiles`, `tethr_subagents`, `tethr_route_runs`, `tethr_outputs`, `tethr_drive*`, `tethr_memories`, `tethr_notifications`; later `tethr_goal_metrics`, `tethr_members`, `tethr_ideas`, `tethr_decisions`, `tethr_inbox_items`, `tethr_lessons`, `tethr_memory_notes`, `tethr_changes`, `tethr_notification_reads`). Migrations through **0107** (0105 and 0106 unused).

## Merge-safe rule (non-negotiable)

**Add files; don't edit core.** New Tethr behavior goes in the paths above. If a core
(non-`tethr`) file *must* change, keep it a one-liner and **log it in `DECISIONS.md`**
under "Core changes (keep merge-safe)". As of 2026-06-12: 12 core files / ~231 lines
touched; the one substantive fix (company `remove()` FK ordering) is upstreamable. Keep
that list short.

## How to run

```bash
pnpm install        # once
pnpm dev            # server :3100 + UI :5173, embedded Postgres, auto-migrate, auto-seed
```

**DB tests as root:** embedded Postgres won't start as root, so the DB-backed Tethr suites
silently skip. Run them as a regular user: `useradd -m tester`, make
`server/node_modules/.vite-temp` and `.vite` writable, then
`su tester -c "cd server && HOME=/home/tester npx vitest run src/__tests__/tethr"`.

**Cloud container / running as root:** embedded Postgres refuses to init as root. Use the
system one instead: `service postgresql start`, set the `postgres` password, `createdb paperclip`,
then `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/paperclip PAPERCLIP_MIGRATION_AUTO_APPLY=true pnpm dev:once`.

First boot auto-seeds an unnamed starter company, **"Your company"** (`TETHR_STARTER_COMPANY_NAME`
in packages/shared, prefix `WD`, no description; setup step 1 names it, and the seed finds it again
by its prefix, never by name), with one agent, **Tethr**
(`@tethr`), with `chat` + `plan` subagents, an Operations division, budgets ($100/mo company
line, $25/mo Tethr cap, hard-stop on) and a Drive README; any existing "Wandr Growth" org is
archived (recoverable), never deleted; the specialists stay archived (phase 18 fresh start). No Docker / external DB / API key needed: embedded
Postgres + deterministic **mock LLM** out of the box. Docker path: `make compose-up` (Postgres 17 + server + bundled
UI on :3100). Re-seed (idempotent, instance admins only; a local curl in local_trusted mode is the admin): `curl -X POST http://localhost:3100/api/tethr/seed -d '{}' -H 'content-type: application/json'`.

**Dev env is loaded from the Paperclip instance dir, not repo `.env`:**
`~/.paperclip/instances/default/.env` (holds `TETHR_BUNDLE_PATH`, `TETHR_LIVE_FETCH`, etc.).

### Env knobs (`.env.example` lists all)

| Var | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | swaps every agent from mock → live Claude (`llm/claude.ts`, plain fetch) |
| `TETHR_CLAUDE_MODEL` | the "work" model — chat answers, plans, drafts, vision (default `claude-sonnet-5`) |
| `TETHR_CLAUDE_FAST_MODEL` | the cheap routing model — classify/plan hops (default `claude-haiku-4-5`) |
| `TETHR_LIVE_FETCH=true` | enables real read-only CDC/web fetches via allowlisted tools (Reddit falls back to fixtures — blocks unauth) |
| `TETHR_AUTO_REVISE=false` | turn off auto-revision on "request changes" |
| `TETHR_BUNDLE_PATH` | path to the `/tethr` spec bundle; seeder imports real agent markdown (else vendored specs) |
| `TETHR_AUTOSEED=false` | skip auto-seed at startup |
| `TETHR_COMPANY_API_KEY` | the company's own Anthropic API key (phase 32): work an admin moves onto it in Integrations runs and is billed there. Blank = everything runs on this computer's Claude login |
| `TETHR_CHILD_ENV_KEEP` | names of server settings a chat turn's Claude process may still see (every key, token, secret and password is blanked for it by default) |
| `TETHR_SEED_SPECIALISTS=true` | seed the archived specialists (CEO/Tinkr/Patch/Filer/Rank/Tank) + growth workflows on boot and `/seed` again, and skip the fresh-start archive (default off: only @tethr, phase 18) |
| `TETHR_BACKUP_COPY_DIR` | a folder that syncs elsewhere: each hour the newest database backup and the newest archive of tethr's own files are copied there (phase 34). Empty = backups stay on this computer |
| `DATABASE_URL` | external Postgres instead of embedded (cloud) |
| `PAPERCLIP_STORAGE_PROVIDER` / `PAPERCLIP_STORAGE_S3_*` | `local_disk` (default) → `s3` for cloud file bytes |
| `PAPERCLIP_MIGRATION_AUTO_APPLY=true` | run migrations on boot (deploy) |

Cloud swap details: **`MIGRATION-NOTES.md`** (DB / storage / LLM / notifier / secrets are
all one env var or one small provider each — no caller changes).

## How to test

```bash
cd server && npx vitest run src/__tests__/tethr.test.ts    # the Tethr suite
pnpm test                                                   # full suite (run after every phase)
node scripts/tethr-e2e.mjs                                  # browser e2e of the Sonar loop (dev stack must be up)
node scripts/tethr-screenshots.mjs                          # 32-capture screenshot deliverable → ~/Desktop/tethr-screenshots/
```

**Known pre-existing failure (NOT ours, do not "fix"):** `heartbeat-comment-wake-batching`
×2 fails on the fork baseline. Everything in the Tethr suite must stay green.

## Deploy (Railway)

**Rewritten 2026-11-12 (phase 34): see "Health, alerts and the host", `RUNBOOK.md` ("Hosts") and
`MIGRATION-NOTES.md`.** Never deployed; the image was not built or run by any build.

Config-as-code: **`railway.toml`** (repo root) builds the root `Dockerfile` (multi-stage;
`production` stage serves UI + API on :3100), healthcheck `/api/health`. One managed Postgres.
Deploy = `railway up` after the one-time `railway login/init/add` (the account-linked steps are
gates **A1** and **C6l** in `MANUAL-STEPS.md`).

- **The chat is the Claude CLI in the image**, pinned by `CLAUDE_CODE_VERSION`. On a server it runs
  on the company key (`TETHR_COMPANY_API_KEY`, phase 32); a subscription login would need an
  interactive sign-in inside the container. `ANTHROPIC_API_KEY` is the classic engine's.
- **Env vars live as Railway service variables** (never in git): `DATABASE_URL`
  (`${{Postgres.DATABASE_URL}}`, internal → no sslmode), `PAPERCLIP_MIGRATION_AUTO_APPLY=true`,
  `BETTER_AUTH_SECRET`, `PAPERCLIP_PUBLIC_URL`, `TETHR_COMPANY_API_KEY`, the Slack tokens.
- **Railway URL:** _(set after first deploy — update here)_.
- **A Volume at `/paperclip` is required.** Railway wipes the container FS on redeploy. Postgres
  keeps the data and a copy of tethr's stores (written back at boot); the keys in `.env`, the
  chat's files, the Claude CLI's sessions and the backups live on the Volume.
- **First-run auth:** the image defaults to `authenticated`/`private`: the first visit creates
  the admin sign-in. Teammates: MANUAL-STEPS C6g.

## Slack (#tethr)

Both directions run through `server/src/tethr/`, gated on env so local dev stays offline.

**One channel: `#tethr` (`C0BGK29482J`, private — the bot must be invited).** Consolidated
2026-07-24 (Mark's call): everything Tethr says in Slack lands here — agent recommendations,
gated-approval nudges, overseer DMs' channel posts, the weekly spend digest, and the desktop
launcher's server up/down posts. `#scout` (`C0AE02FJR5Y`) is retired as a Tethr target; older
docs/phase files below still say "#scout" where they describe the loop's *shape* — the channel
id is the only thing that moved. The env knob keeps its name (`SLACK_SCOUT_CHANNEL`) so existing
deploys don't break; the code default is `DEFAULT_TETHR_CHANNEL` in `slack.ts`.

- **Outbound:** the `Notifier` `slack` channel (`notify.ts`) posts real `chat.postMessage`
  when `SLACK_BOT_TOKEN` is set, else logs. Default channel **#tethr** `C0BGK29482J` (override
  `SLACK_SCOUT_CHANNEL`). Attach Block Kit via a notification's `slackBlocks`.
- **Recommendation format** (`recommendation.ts`): `buildRecommendation()` → `{ text, body,
  blocks }`. The standard agent post — what's wrong / why it matters / affected
  URL·page·**file path (plain text, copy-safe for @Cursor)** / codename / severity, footer
  "Reply in-thread and tag @Cursor to fix." Black/white, no emoji. Reused by Phases 4 & 8.
- **Inbound (two transports, one handler):** a tagged/DM'd/link message → `interpretSlackEvent`
  → `routeInboundKickoff` → **Helm** (the router) — same entry point as the Console chat. A **DM**
  (`channel_type:"im"`) treats any text as a request; a channel needs a mention/link. Transports:
  (1) **Events API** `POST /api/tethr/slack/events` (signature-verified, for cloud/public URL);
  (2) **Socket Mode** (`startSlackSocketMode`, boot via `initTethr`→`maybeAutoSeed`) — outbound
  WebSocket via `SLACK_APP_TOKEN`, **no public URL**, the local-first path. Node ≥ 22 (global
  WebSocket). `../scout` was absent → built fresh. **Local run guide: `LOCAL.md`.**
- **Env:** `SLACK_BOT_TOKEN` (send/recv), `SLACK_APP_TOKEN` (Socket Mode/local),
  `SLACK_SIGNING_SECRET` (Events API only), optional `SLACK_SCOUT_CHANNEL`, `TETHR_SLACK_COMPANY_ID`.
  Cloud Slack app: gate **A2** in `MANUAL-STEPS.md`; local: `LOCAL.md`.
- **Thread approvals are approver-only (2026-11-07 fix).** Replying "approve"/"reject" in a Slack
  thread decides its pending gated item ONLY when the sender's Slack member id is on the overseer
  roster (Settings → overseers) or in `TETHR_SLACK_APPROVER_IDS` (`U123:Mark,U456`); anyone else
  gets "decide it in the Queue" and nothing is applied. The approval is logged as "<name> (Slack)"
  (was a hard-coded "mark (Slack)" for any replier). `resolveSlackApprover` in slack.ts; locked by
  `tethr-slack.test.ts` + `tethr-tinkr.test.ts`. **Manual step:** set the three Slack IDs in Settings
  (MANUAL-STEPS C6a) or Slack thread approvals are refused.
- **Manual outbound test:** `SLACK_BOT_TOKEN=… node scripts/tethr-slack-send.mjs` (gate A3).

## Terminal client — CLI (phase 14, 2026-07-14)

A third way to reach Tethr besides Console + Slack, for terminal-native engineers:
**`scripts/tethr-cli.mjs`** — a single-file, **zero-dependency** Node ≥20 client (plain `fetch`
+ `node:readline`). One-shot (`node scripts/tethr-cli.mjs "what bugs do I need to fix?"`) or REPL
(no args). Routes through the SAME REST surface the Console uses (`POST /route` → poll
`/route-runs/:id`), streams hops live, renders the answer with a light markdown→ANSI pass.
REPL commands: `/queue`, `/approve <n|id>`, `/reject <n|id>`, `/agents`, `/status`, `/runs`,
`/new`, `/help`, `/exit`. Thread continuity in-session (keeps `threadId`). **Zero server/engine/
UI changes, no deps, no migrations** (merge-safe). Auto-finds the local port (`:3100`/`:5173`)
when `TETHR_URL` is unset. **No npm package** — the single zero-dep file with a `#!/usr/bin/env
node` shebang IS the executable; `scripts/tethr-cli-install.sh` symlinks it onto PATH as `tethr`
(the run-directly guard is realpath-aware so it fires through the symlink). Pure formatters
locked by `server/src/__tests__/tethr-cli.test.ts` (18).
- **Security:** adds no new privilege (same surface as the UI). `TETHR_TOKEN` is env-only, never
  printed/logged; **nothing is written to disk** (thread state in memory only); `/approve`/`/reject`
  need an explicit id/index and echo the item (no bulk mutation); errors strip headers. The real
  boundary is network reach — server binds loopback by default; remote access = **Tailscale**
  (recommended) or `authenticated` mode + board API key; the CLI prints a warning on any
  non-loopback `TETHR_URL`. `medical/public/spend/pr` stay hard-gated regardless of caller.
  Full run + remote-access guide: **`LOCAL.md` §6**.

## Folder Command Center — local 00 Tethr viewer (phase 14, 2026-07-15)

A double-clickable local app to read + organize the **00 Tethr** Google Drive folder WITHOUT
opening the Tethr web app — modeled on Mark's Wandr Social Command Center (local server + static
UI, operates directly on the synced folder). **`scripts/tethr-command-center/`**: `server.mjs`
(zero-dep Node http server over `TETHR_MIRROR_DIR`), `public/` (vanilla JS UI — folder tree +
Markdown reader with an inlined safe MD→HTML renderer + new-folder/rename/move/archive),
`start.command` (launcher → opens `http://localhost:4848`). **Independent of the Tethr server/DB**
— pure fs. **Safety = fsdrive parity:** loopback-only bind, every path confined to the 00 Tethr
root (traversal stripped), archive = soft-move to `99 Archive` (never hard-delete), names
sanitized, single-writer port guard, MD content HTML-escaped before render. Verified live: tree,
MD/table/front-matter render, create/rename/archive, traversal blocked. Merge-safe (new files
only). Run/README: `scripts/tethr-command-center/README.md`.

**Native macOS app (phase 14, 2026-07-16, Mark's ask — "standalone lightweight app… hybrid
preview + finder window holding the Tethr aesthetic").** A real `Tethr Command Center.app` that
opens in **its own window, no browser**. `macapp/main.swift` (~200 lines, AppKit + WebKit, zero
deps) puts a `WKWebView` in an `NSWindow` (transparent black titlebar, `.topbar` inset 34px so the
traffic lights clear the app's own top bar), boots the SAME `server.mjs` as a hidden child on a
**private freePort()** (not 4848 — no collision), polls it, then loads. **Adds no privilege** (same
loopback server, just wrapped). **Child lifecycle is leak-proof:** stopped on quit; Swift traps
SIGTERM/SIGINT to kill it; and the server self-exits if the parent app vanishes (SIGKILL/crash) via
the new `TETHR_CC_PARENT_PID` liveness watch in server.mjs (guarded → inert for the browser path).
`build-app.sh` compiles (`swiftc`, needs Xcode CLT), bundles server+UI into Resources
(self-contained → draggable to /Applications), renders an on-brand `.icns` via `make-icon.swift`
(CoreGraphics, best-effort), ad-hoc-signs + clears quarantine. Built app is **gitignored**
(`scripts/tethr-command-center/build/`). Node ≥20 still required at run time (auto-finds
Homebrew/nvm/Volta). The **00 Tethr** Drive launcher (`Open Tethr Command Center.command`) opens the
`.app` if built, else the browser version. Verified live: boots, serves the real tree (200), clean
titlebar chrome (screenshotted), SIGTERM+SIGKILL both clean up the child.

## Claude subscription backend — run the org on Claude Pro/Max (phase 14, 2026-07-15)

A third LLM backend besides mock + API key: **`server/src/tethr/llm/claude-code.ts`**
(`ClaudeCodeProvider`) drives the local **Claude Code CLI** headless
(`claude -p --output-format json --system-prompt … --allowedTools "" --model …`), which is
authenticated with the operator's **personal Claude Pro/Max subscription** — so @tethr and the
org bill to the subscription, not per-token API. **Flip:** set `TETHR_LLM_BACKEND=claude-code`
(+ optional `TETHR_CLAUDE_CODE_MODEL`/`_FAST_MODEL`, default work=sonnet/fast=haiku) and restart.
Selection is in `llm/index.ts` (`getTethrLlmBackend`, `tethrLiveAvailable`); status exposes
`llm.backend`. classify/generate/plan/proposeAgent are single-shot; **runAgentic uses a text-only
`ACTION <name> {json}` protocol** (the CLI won't call Tethr's tools natively, and its own tool
machinery hijacks "tool" framing — so the model writes an ACTION line, Tethr executes it via
`callTool`, feeds the result back; read-only allowlist unchanged). **Tradeoffs:** per-call
latency + a few thousand tokens of Claude Code overhead → hits subscription rate limits faster
(pair with the throttle); cost is subscription-metered so no marginal dollars (token usage +
`total_cost_usd` still reported for the usage gauge). Flipping the whole instance to subscription
billing is a **go-live decision (Mark's flip)**, like setting the API key. Verified live in
isolation (classify/generate/runAgentic all run on the subscription). Merge-safe: new provider +
selection wiring only.

## Company page: System vs Organization divider (phase 14, 2026-07-15)

**Replaced 2026-11-11** by the Team page (see "Team page, Analytics, no Explore"); kept here as history.
The Company page (`ui/src/pages/tethr/TethrCompany.tsx`) now splits the roster into two
labeled, divider-separated sections: **Organization** (the mission org — the @ceo tier-0 banner,
its specialists like @radar, and divisions) and **System · infrastructure** (the tooling that
runs the org — @tethr conductor, @tinkr mechanic, @patch debug — beside the command chain, not in
it). `SYSTEM_ORDER = ["@tethr","@tinkr","@patch","@filer"]` classifies by `profile.tag`; system agents are
excluded from ceoReports + divisions and rendered in their own 3-card section, and a division that
only existed to host a system agent (Operations/@tethr) is dropped (`orgDivisions` filter). Pure
UI grouping — no API/schema change. Verified live.

## Token-saving strategies (phase 14, 2026-07-15)

Implemented cost/token reductions across both LLM backends (researched via the claude-api skill):
- **Prompt caching on the API provider** (`llm/claude.ts`, GA `cache_control:{type:"ephemeral"}`, no
  beta header). Cached ONLY where a prefix repeats: **`runAgentic`** caches system+tools (one
  breakpoint) + a moving message-tail breakpoint so each tool-loop turn re-reads the growing history
  at ~0.1× instead of full price; **`generate`/`proposeAgent`** cache the agent's stable identity
  system prompt across its calls. Classify/plan are NOT cached (one-shot + per-request-varying → the
  1.25× write would never be read). Helpers `systemParam`/`markMessagePrefixCache`; kill switch
  `TETHR_CLAUDE_CACHE=false`.
- **Claude Code backend auto-caches** (verified: `cache_creation`/`cache_read` in the CLI JSON) — the
  lever there is overhead, so `claude-code.ts` passes **`--strict-mcp-config`** (loads no MCP servers:
  cuts ~16k tokens of MCP-tool context per call, verified 15945→0, and isolates the provider from the
  operator's personal MCP config) + `--exclude-dynamic-system-prompt-sections`.
- **Model tiering** (both backends): cheap **Haiku** for classify/plan hops, **Sonnet** for
  generate/agentic work (env: `TETHR_CLAUDE_MODEL`/`_FAST_MODEL`, `TETHR_CLAUDE_CODE_MODEL`/`_FAST_MODEL`;
  bump work→opus for quality). **runAgentic turn caps** (CLI default 5, API 8) bound loop spend.
- The **usage throttle** (below) is the hard cost ceiling when subscription usage runs high.

## Usage throttle — global pause/resume (phase 14, 2026-07-15)

The kill switch for subscription usage: a per-company **"agents paused"** flag that stops ALL
LLM work — heartbeats AND routed requests (Console/Slack/CLI/API) — until resumed.
**`server/src/tethr/throttle.ts`**: persistent instance-dir JSON (`tethr-paused.json`, same
pattern as the overseer roster) — `isAgentsPaused` (fast sync hot-path check), `getThrottleState`,
`setThrottle`. Checked at two choke points: `routing.ts` routeRequest (right after `onStarted` —
records the run as done with `PAUSED_MESSAGE`, no LLM call) and `adapter.ts` execute top (heartbeat
skips before any mode). Control surfaces: **Slack** — `pause`/`resume` commands in `commands.ts`
(aliases "pause agents"/"resume agents"/"throttle"…), dispatched in `slack.ts` `routeInboundKickoff`
BEFORE the LLM so it works even at your limit; **UI** — a toggle on the Providers page
(`TethrSettings.tsx` `ThrottleCard`, inverts to black when paused) + a global **"● AGENTS PAUSED"**
pill by the bell (`TethrBell.tsx`, polls every 30s, click → Providers); **REST** — `GET`/`POST
/tethr/:companyId/throttle`. Verified live: pause blocks a route with no LLM call, UI inverts, pill
appears, resume clears. Merge-safe: new module + additive hooks (no core edits). Budget-change and
compliance gates are unaffected.

## Chat (formerly the Console) — one ongoing chat + side chats (phase 17, 2026-11-07)

Mark's model (after using Claude's chat-style products): the Console is a chat, ChatGPT/
Hermes-like. **One ONGOING main chat with @tethr** that everything goes into by default, plus
**side chats** he opens on purpose for a focused task or side project. "Don't rework
everything yet" — the app shell and other pages are unchanged; only the Console route was rebuilt.
**Renamed "Chat"** (Mark: "I don't like that it's called console"): route `/chat`
(`ui/src/pages/tethr/TethrChat.tsx`, export `TethrChat`), `/console` redirects there, nav/palette
label "Chat". Run records still store `invocationSource: "console"` (data, unchanged).
- **Main chat = a normal routing thread whose `threadId` is the company id** — stable across
  devices, no storage (a run id can never equal a company id; routing only reads `threadId` to
  load the last 5 turns, trimmed, as context, so cost doesn't grow with the chat).
- **Side chats** = ordinary threads (threadId = first run id) listed in the instance-dir
  `tethr-chats.json` (`server/src/tethr/chats.ts`, `TETHR_CHATS_FILE` test override). Old
  one-off Console requests are NOT listed (they stay in Activity). Closing a side chat only
  drops it from the list.
- **Routes:** `GET /tethr/:companyId/chats` (main + side chats with run counts/last activity),
  `POST /chats {request}` (opens a side chat with its first message), `DELETE /chats/:threadId`
  (main can't be removed), `GET /chats/:threadId/runs?limit=` (newest runs oldest-first, each
  with its outputs). `routing.listThreadRuns` / `threadStats` back them.
- **UI** (`TethrChat.tsx`) — **one area, no panel-in-a-panel (Mark's call):** the conversation
  sits directly on the page and scrolls (fading) to the top. A **sidebar icon** at the top-left
  (badge = side-chat count) slides out a glass drawer: the main chat pinned on top ("tethr ·
  Your ongoing chat · always here", pin icon, no remove), then **Team** (phase 23: each agent's
  own chat, below), then side chats (hover X removes one from the list) and New. Beside the icon a chip names where you are: **"tethr ONGOING"** in the
  main chat (Mark, 2026-11-08: "it should be clear it's the main ongoing chat you can't delete"),
  or a side chat's title with a back-to-tethr button. The empty main chat says it's the ongoing
  chat; its suggestions are company-neutral. Messages:
  yours on the right; reply = route chips expandable to the full RouteFlow, status + time, the
  answer as Markdown, filed outputs as links. Pill composer at the bottom (Enter sends). URL: `/chat` = the ongoing chat,
  `?chat=<threadId>` = side, `?chat=new` = a side chat being started. **Gated outputs render as
  inline approval cards (Mark's pick) calling the same `outputs/:id/decide` endpoint as the
  Queue** — same gate, the Queue still lists everything. (The bell's "ask tethr" was removed
  2026-11-10; a notification opens its card instead.) Locked by `tethr-chats.test.ts`.

## Chat on a real Claude session (phase 18, 2026-11-07) — the v1 core

Approved plan: each Chat thread drives ONE Claude Code session (resumed per thread) with
Mark's claude.ai connectors, instead of Tethr's multi-agent routing (which averaged 35s/reply,
remembered nothing Mark said, and could only read). Spike findings: `tasks/phase-18-0-spike.md`.
- **Runner** `server/src/tethr/assistant/runner.ts` (`getAssistantRunner(db).send/stop`) calls
  core's claude-local adapter `execute()` directly (`getServerAdapter("claude_local")`):
  `promptTemplate:"{{context.tethrPrompt}}"` (no work-loop contract), persona via
  `instructionsFilePath` (static — changing it forces fresh sessions), one Tethr skill via
  `paperclipRuntimeSkills` (keeps Paperclip's curl skill out), `dangerouslySkipPermissions:false`,
  extraArgs `--settings <per-turn> --permission-mode dontAsk --include-partial-messages --tools
  <builtins>`. One row in `tethr_route_runs` per turn (`invocationSource:"chat"`, statuses
  queued/running/done/failed/stopped; text streams into `resultText`, tool steps into `hops` —
  no raw tool results stored). One turn per thread, ≤2 concurrent. Checks throttle + budget
  block before each turn; records tokens via `costService.createEvent` (heartbeatRunId null;
  subscription = 0¢). Session per thread in `tethr-chats.json` (`sessions`); rotates past ~150k
  context tokens.
- **Two env must-haves (verified; since phase 32 the whole child env is built by `brains.ts turnEnv`, see
  "Brains for a team"):** `ANTHROPIC_API_KEY: ""` in the child env (the instance
  .env holds an old API key; without blanking it the CLI fails "Invalid API key" instead of using
  Mark's subscription login; opt out with `TETHR_ASSISTANT_BILLING=api`), and
  `MCP_CONNECTION_NONBLOCKING: "false"` (otherwise a RESUMED turn starts before claude.ai
  connectors reconnect, Claude Code marks their tools "removed", and the model says the connector
  is down). Never pass `--strict-mcp-config` (it drops the connectors) or `--bare` (drops hooks).
- **Workspace** `assistant/workspace.ts`: `00 Tethr/tethr/` (Drive-synced; fallback instance
  dir): generated `CLAUDE.md` (rewritten only if it carries the marker) + `@Memory.md` (long-term
  memory Claude edits on "remember…"; edits are seen on resume) + `files/` for deliverables.
- **Approval gate** (`assistant/gate.ts` + `policy.ts` + `POST /tethr/hooks/:phase`): a
  PreToolUse/PostToolUse hook script (content-addressed in the instance dir) forwards every tool
  call with a per-turn bearer token; pre **fails closed**. `classify()` → read / draft / write /
  public (email or invite outside `internalAddresses`) / money (Stripe writes, all Mercury) /
  medical / builtin / workspace / shell / blocked; `decide()` by connector mode off/read/ask/auto
  (money/public/medical always ask). Built-in reads only inside 00 Tethr; writes only inside the
  workspace; `CLAUDE.md` protected; Bash off unless `shell:"ask"`. Deny messages start
  "Tethr approval gate:" and the persona says they're genuine (otherwise the model treats them as
  injections).
- **Smooth streaming (2026-11-08, Mark: "the text comes out in clunks"):** the runner flushes
  `resultText` every 250ms and the chat polls every 500ms, so text lands in bursts.
  `components/tethr/StreamingMarkdown.tsx` reveals it word by word, trailing the stream by ~0.7s
  (`lib/tethr-stream.ts`: `targetRate`, `smoothRate`, `revealEnd` cuts at word ends and holds back
  bare list/heading markers, `closeOpenMarkdown` closes an open fence/inline code/bold). Each new
  word fades up from a soft blur: a rehype plugin wraps words in `span.tethr-w`; the components are
  module-level so react-markdown's positional keys keep old words mounted and only new ones play
  the fade (core `MarkdownBody` builds its components per render, which remounts everything, so
  it's used only once the reveal has caught up). A turn already finished on load shows whole. The
  chat follows the growing answer with a ResizeObserver. Tests: `ui/src/lib/tethr-stream.test.ts`.
- **Approvals (phase 18.3)** `assistant/grants.ts` + `hook-handler.ts`: an "ask" call becomes a
  gated Tethr output kind **`external_action`** (sensitivity `external`, or `public`/`spend`/
  `medical`; both are text columns → no migration) with `routeRunId` = the turn (inline chat
  card) → Queue item + Slack DM like any gated output. `gating.decide` approve →
  `approveExternalAction`: status `approved`, a ONE-TIME grant (thread + sha256 of the canonical
  tool input, 24h) and a wake: a note with the exact call + a system turn ("Mark approved: …").
  The gate consumes the grant atomically (`consumeGrant`, `for update skip locked`) → the call
  runs once; PostToolUse closes the card `published`. Reject → note for the next turn, no wake.
  Same call again needs a new approval; a changed input never rides on one. Default mode is now
  **ask** (approval required); Auto per connector in Integrations (money/public/medical still ask).
  Persona: never self-confirm — make the call and let the gate ask; "Notes from Tethr" /
  "[From Tethr, not Mark]" are genuine. Auto-revise is skipped for `external_action`.
- **Integrations page (phase 18.4)** `TethrSettings.tsx` (route `/tethr-settings`, nav "Integrations"): per-connector
  Off/Read/Ask/Auto (`KNOWN_CONNECTORS` + tools seen on real turns; headless init doesn't list
  claude.ai connectors, so no probe), scope notes (Gmail/Slack/Drive), default mode, inside-Wandr
  addresses, shell Off/Ask, chat model + engine, throttle + overseers; old provider cards folded
  under "Classic engine". `GET|PUT /tethr/:companyId/integrations` (`sanitizeIntegrationsPatch`:
  Mercury never Auto; people only).
- **Config** `server/src/tethr/integrations.ts` → instance-dir `tethr-integrations.json`:
  defaultMode (ask), per-connector mode + scope (Mercury/Canva/Figma off), internal
  addresses, shell, `assistant{engine session|routing, model}`, discovered tool names (from real
  turns). `GET|POST /tethr/:companyId/chat-engine` is the rollback switch.
- **Routes:** `POST /tethr/:companyId/chats/:threadId/messages`, `POST /chats` (side chat via the
  runner), `POST /chat-turns/:runId/stop`, `POST /chats/:threadId/reset`. UI `TethrChat.tsx`
  `SessionTurn`: streaming answer (`StreamingMarkdown`, below), then (while it runs) one "background task" pill at the foot
  of the turn (`Working`: nebula, what it's doing, elapsed, "N steps" that opens the list, Stop),
  and after it a one-line steps summary under the answer (`StepsSummary`). Steps never list
  above the answer, so the text doesn't jump (Mark, 2026-11-08). File chips; approval cards have
  Approve / Reject / **Comment** (`CardReply`; since 2026-11-11 a comment CLOSES the card, see
  "A comment closes the card" under phase 27). Older routing-engine turns keep `Turn`.
- **Side panel + Memory page (phase 18.5)** — files open in the chat like Claude artifacts:
  `ui/src/components/tethr/OutputPanel.tsx` is an opaque (`tethr-window`) right slide-out (~600px /
  52%; full-width sheet on phones; Esc/X closes; Drive link) that reuses the Drive's `PreviewBody` +
  `fsSource(c,"mirror")`. File hops are stored relative to 00 Tethr (`tethr/files/x.md`); the chat
  lists a thread's files (`panelFilesOf` in TethrChat.tsx, version = latest run+step so a re-edit
  refreshes) and **auto-opens a file that lands while you watch** (not on page load; Memory.md edits
  only show a chip). The conversation pads right so nothing hides under the panel.
  **Memory page** (`TethrMemory.tsx`, Company → Settings → Memory) now reads/edits **Memory.md**
  (the chat's real memory; preview ↔ edit, Save). `GET|PUT /tethr/:companyId/assistant/memory`
  (`readMemoryFile`/`writeMemoryFile` in workspace.ts): a save must echo the file's mtime — if
  Claude edited it meanwhile → 409 with the newer content, and the UI offers "Load tethr's version"
  / "Keep mine". Atomic write, people only, activity-logged. The old `tethr_memories` log is folded
  under "Older agent log". Verified live: checklist file → panel auto-opened + file in Drive;
  "remember …" → Memory.md edited → a NEW side chat recalled it with no tool call; editor save +
  stale-save 409.
- **Security hardening (phase 18.6, after a full review)** — keep these invariants:
  - **The chat writes ONLY `files/**` and `Memory.md`** in its workspace (`workspaceWriteRefusal`
    in policy.ts): never a dot path, `CLAUDE*.md` or `.mcp.json` (case-insensitive). Verified
    live: a hook in `<workspace>/.claude/settings.json` RUNS under `claude -p` (no trust dialog),
    so a planted settings file = shell on Mark's Mac. Because the workspace is in a SHARED Drive
    folder, `ensureWorkspace` also sweeps `.claude`/`.mcp.json`/`CLAUDE.local.md` (root) and nested
    `CLAUDE.md` (under files/) into `<assistantHome>/quarantine/<ts>/` before every turn (activity
    `tethr_workspace_quarantined`). `--setting-sources user` would block project hooks but ALSO
    stops CLAUDE.md (memory) loading, so it's not used. External `@` imports (outside the
    workspace) don't load under `-p` (tested), so Memory.md can't pull in other local files.
  - **Web pages after connector data ask:** once a thread's session uses any connector it's
    "tainted" (`chats.ts` `tainted`, persisted); then `WebFetch` to a host outside
    `internalAddresses` domains is an approval card (a URL can carry data out). `POST
    /chats/:threadId/reset` clears it with the session.
  - **Always ask:** money, public (incl. a Gmail reply/forward with no explicit recipients),
    medical, and the new **destructive** class (Drive trash/update, Gmail trash, Calendar delete,
    Sheets clear, Docs delete, delete/trash/remove verbs) — sensitivity `destructive`.
  - **Approval cards show exactly what runs:** every input field, full text, rendered as PLAIN
    text in the chat card and the Queue (never Markdown); calls over 30k chars are refused.
    A failed approved call records `grant.status: "failed"`, not "Sent".
  - **Only a person drives the chat:** messages / side chats / stop / reset / chat-engine
    require a user actor (agents get 403).
  - **Stores:** every instance-dir JSON write goes through `tethr/atomic.ts` (`writeAtomic`,
    random temp names; `serialize` per-file read-modify-write). Turn setup errors fail the turn
    (never stuck "running"); session rotation uses the LAST call's prompt size (the result usage
    is summed over the turn).
- Tests: `tethr-assistant-policy` (16), `-events` (7), `-runner` (8, embedded PG, fake execute),
  `-gate` (13: hold → approve → run once → done; no replay; expiry; reject; auto vs always-ask;
  full plain-text card; size cap; web taint; failed send), `-memory` (4), `tethr-atomic` (3),
  `tethr-integrations` (6).

## Tethr tools in the chat — Jev list scoring (phase 19, 2026-11-07)

Mark's pick for **Jev** (TypeSafe AI's decision model: yes/no probabilities, pick-from-list,
0–N scores; it never writes text; ~$0.042 per million input tokens, output free) is **scoring
growth lists**. The chat's Claude session gets Tethr's own tools as an MCP server named
**`tethr`** (plan: `tasks/phase-19.md`):
- **Bridge:** each turn passes `--mcp-config <file>` (per-turn, mode 0600, deleted after the turn;
  it holds the turn's hook token). The config points at a zero-dependency stdio bridge script,
  `assistant/tools-bridge.ts` `BRIDGE_SOURCE`, content-addressed in the instance dir like the hook
  script.
- **Server side:** the bridge forwards `tools/list` and `tools/call` to
  `POST /api/tethr/assistant/tools/:op`, which uses hook-token auth. The work runs in the server,
  so the TypeSafe and Google Ads keys never reach the Claude process.
- **Never use `--strict-mcp-config`:** it would drop Mark's claude.ai connectors.
- **Tools** (`assistant/tethr-tools.ts`):
  - **`keyword_ideas`**: Keyword Planner volumes; `save_as` writes a CSV of every idea.
  - **`score_list`**:
    - Takes `items` or `from_file` (a CSV, JSON or line file in `files/`, root-confined), plus up
      to 8 criteria: `score` levels (worst first), `yes_no` (`want: no` when yes is bad), or
      `choice`.
    - Sends one Jev request per item, 8 at a time, retrying 429/529. A weighted 0–100 composite
      ranks the list, and answers Jev was unsure of are flagged "check".
    - Writes every row to a CSV (text that a spreadsheet would run as a formula gets a leading
      `'`).
    - At most 500 items per call. A `from_file` list over the limit scores its first 500 rows,
      with a note.
    - A bad key (401) or a malformed question (422) stops the run early.
- Jev client: `server/src/tethr/jev.ts` (raw fetch).
- **Gate:**
  - Connector **"Tethr tools"** (server `tethr`) is class `read`: allowed unless set Off in
    Integrations.
  - Off adds the deny rule `mcp__tethr`, skips the bridge, and the endpoint refuses too.
  - These tools don't taint the thread. Unknown `mcp__tethr__*` tools are blocked.
  - Items go to TypeSafe's servers; Jev doesn't train on them, but keep patient data out.
- **UI:**
  - A tool call with `save_as` becomes a file hop, so the CSV is a chip and opens in the side
    panel.
  - CSVs now render as a table in the panel and the Drive (`filePreview.tsx` `CsvTable`, first
    500 rows).
  - Integrations shows whether Jev is connected.
- **Env:** `TYPESAFE_API_KEY` (blank = score_list says so and Claude scores the list itself),
  `TETHR_JEV_MODEL` (default `jev-latest`), `TYPESAFE_API_URL`. The key is Mark's to add
  (MANUAL-STEPS C6c).
- **Verified live against a local stand-in Jev:**
  - real Google keyword ideas (518), then score_list from the file
  - the CSV chip opens as a table
  - a 518-row file scores its first 500 in a 16s resumed turn
  - The model name in the result shows when scores came from the stand-in; Claude flagged the
    identical stand-in scores instead of presenting them.
- Tests: `tethr-jev.test.ts` (18). Jev itself has NOT been called for real: there's no key yet.

**Chat polish + attachments (phase 19.1, Mark's notes):**
- **Type scale:** chat answers use `.tethr-chat-md` (`tethr-theme.css`, unlayered). Upstream's unlayered
  `.paperclip-markdown` (15px, 600-weight headings) beat Tailwind's `text-[14px]`, so answers ran a
  size larger than the bubble and composer. Now everything reads at 14px, inline code at 0.86em
  (weight 400), and headings step up only slightly at weight 500.
- **Composer:** paperclip, text and send arrow are all 36px tall with a 20px line, so their centers
  line up. The hint row lines up with the text start and the arrow's right edge.
- **Attach:**
  - The paperclip button, drag-and-drop or a pasted screenshot upload each file straight away
    (`POST /tethr/:companyId/chats/attachments`, multer, people only, 20 MB, 6 per message).
  - Types: images, PDFs and text only, since Claude's Read can't open Office files.
  - Uploads go to `<workspace>/files/uploads/<date>/` (safe names, never overwrite, Claude config
    names refused) and sync to Drive.
  - The message carries trailing `[Attached file: files/uploads/…]` lines that Claude opens with
    Read (`assistant/attachments.ts`).
  - Send routes validate that each path is a real upload. The runs route splits the markers into
    `attachments` (with `panelPath`), and the bubble shows chips that open in the side panel.
  - Verified live: an attached CSV was read and answered in 8s. Tests:
    `tethr-attachments.test.ts` (5).

**Environment page (phase 19.2, Mark: "like Vercel"):** `/environment` (`TethrEnv.tsx`, nav under
Integrations) edits the instance `.env` (`resolvePaperclipEnvPath()`, i.e.
`~/.paperclip/instances/default/.env`; `TETHR_ENV_FILE` overrides it in tests) through
`server/src/tethr/env-file.ts`.
- **Who can use it:** instance admins only (board actor with `isInstanceAdmin`); agents and plain
  members get 403.
- **Values:** `GET /tethr/:companyId/env` lists names and status only, never values. A value comes
  back only from `POST /env/reveal` (`Cache-Control: no-store`). The activity log records key
  names, never values.
- **Writes:**
  - `PUT /env` and `DELETE /env/:key` keep every other line and comment.
  - A later duplicate of the edited key is dropped, since it would win.
  - Values are quoted so dotenv reads them back exactly; values spanning several lines are
    read-only here.
  - The file is written atomically and set to mode 600.
  - Saving also sets `process.env`, so settings read on demand apply immediately. Boot-time ones
    need a restart, and rows show when the running server's value differs from the file.
- **Page:** "core" keys (`PAPERCLIP_*`, `BETTER_AUTH_*`, `DATABASE_URL`…) ask before changing.
  Pasting `KEY=value` lines adds them in bulk. "Other settings tethr understands" lists the keys in
  `.env.example` that aren't set yet, with their comment notes.
- **Chat hardening that came with it:** the chat's `WebFetch` is blocked for loopback and
  private-network hosts (`isPrivateHost` in policy.ts). In local_trusted mode the Tethr API
  answers loopback requests as Mark, so a fetched page there would read his data.
- Tests: `tethr-env.test.ts` (7). Verified live: added and removed a dummy key, and the real .env
  came back byte-identical.

## Model and effort everywhere, and a cost meter (phase 29.1, 2026-11-12)

Mark ran out of usage on one Claude login: every turn (main chat, side chats, every agent, scheduled runs,
the Slack idea check, Sage's rooms) ran on one setting, Sonnet at the default effort. Now each turn asks one
place what to run on, a person can choose per chat, per agent and per kind of work, and every run records
what it used. Claude only: no other engines, no logins, no limit handling (phases 32 and 29.3). Plan:
`tasks/phase-29.md` 29.1; DECISIONS E1-E9. Migration **0102** (`tethr_route_runs.run_meta`, nullable jsonb).
- **One place decides** (`server/src/tethr/assistant/model-choice.ts`): `resolveModelChoice` returns
  `{ model, effort, why }`. Effort is `auto` (nothing is sent: the model's own default) or
  `low | medium | high | xhigh | max`. Each part (the model, the effort) takes the first setting that names
  it: the chat's own pick → the agent's own setting, else its lead's → the row for this kind of work → the
  chat default. `why` says which setting won for each part. **Nothing else reads the model setting**
  (`adapter.ts` and `team-run.ts` ask `choiceForJob` / `choiceForTurn` for their run labels).
- **Kinds of work** (`job`, `turnJob`): `chat`, `agents`, `scheduled`, `quick`, `study_plan`,
  `study_research`, `study_apply`. A study step is `study_<room>` and a private turn is `quick` by how they
  enter the runner (`sendStudyTurn`, `sendPrivate`); a caller names only `scheduled` (`rhythm.ts`,
  `team-brain.ts`) through `SendInput.job`; every other turn in an agent's chat is `agents` (a person's
  message there too, so the agent's session keeps one model), everything else is `chat`.
- **The lists live in `packages/shared/src/tethr-models.ts`** (re-exported from `tethr.ts`): `TETHR_MODELS`
  (haiku, sonnet, opus, fable, in tier order), `TETHR_EFFORTS`, `TETHR_MODEL_JOBS` + labels, the default rows,
  `isTethrModelId` (letters, digits, dots, dashes, never a leading dash, an optional `[1m]`),
  `tethrModelTier`, `tethrModelLabel`, `tethrChoiceWords` ("Sonnet · Auto"), `TethrRunMeta`. A person may
  type any model id; tethr and leads pick from the list only.
- **Settings** (`integrations.ts` `assistant`): `model`, `effort` (default `auto`) and `jobs` (a row per kind
  of work, each part optional). Out of the box every kind follows the chat **except `quick`: Haiku, low
  effort** (the one behaviour change for an existing install). A default row isn't written to the file; a
  saved empty row (`quick: {}`, sent as `null`) means "same as chat". The chat has no row: it is the default.
- **Per chat** (`chats.ts` `choices`, `getChoice` / `setChoice`): `GET|PUT
  /tethr/:c/chats/:threadId/model-choice` (`routes/tethr-model.ts`; PUT is people only, null clears, an
  agent's chat answers 409: its setting is the agent's).
- **Sessions:** a saved session records its `model`. A turn on another model doesn't resume it
  (`sessionFitsChoice`): it starts a fresh session with the recap, the same path as a changed instructions
  fingerprint. **Effort never resets a session.** A session saved before this counts as made with the chat
  default. **Scheduled work in a person's chat thinks like that chat** (`model-choice.ts rowJob`, `isPersonsChat`):
  check-ins and the daily review run in the main chat as job `scheduled`, but take the main chat's model and
  effort (its own pick, else the default), so they never start its session fresh; the `scheduled` row's model and
  effort are for the routines in tethr's own Operations chat. The row's **Runs on** still decides their login (a
  different login than the chat's session does start it fresh: whose usage pays is the admin's call), and the
  run is still recorded as `scheduled` work. `team-brain.ts` asks `workHold` with the chat's model.
- **Agents:** `model` / `effort` on a team agent (`adapterConfig`, null = follow; a sub-agent may have its
  own), in `TeamAgent`, `TeamPatch`, `TeamAgentSpec`, `PUT /team/:tag/settings` (a person: any id) and
  `create_agent` / `update_agent` (listed names). **tethr's tier rule** (`aboveChatLimits`, `splitByLimits`):
  at or below the chat's model tier and effort up to High applies at once; a heavier model or `xhigh`/`max`
  is a `team_change` card with sensitivity **`spend`** (never auto-approved), and a new agent that asks for
  one is a card even when new agents are Automatic. A model with no known tier counts as heavier. `GET /team`
  and the settings sheet carry `modelChoice { own, now, follows }`; `team_list` prints "Thinks on: …".
- **What a run ran on** (`assistant/run-meta.ts`): `run_meta = { model (asked), modelId (reported), effort,
  job, tokens { input, cacheWrite, cacheRead, output }, apiUsd }`. The four counts come from tethr's own
  parser (`events.ts`: the result event's usage, else the per-call sums of a stopped turn, else the adapter's
  three counts); **core's adapter reports no cache writes, and no core file changed.**
- **Prices** (`llm/pricing.ts`): per million tokens, input / 5-minute cache write / cache read / output:
  Haiku 5.5 0.10 / 0.125 / 0.01 / 0.50 (a prompt over 100k: 0.50 / 0.625 / 0.05 / 2.50, decided by the turn's
  largest prompt), Sonnet 5 2 / 2.50 / 0.20 / 10, Sonnet 5.5 2 / 2.50 / 0.10 / 10, Opus 5.5 4 / 5 / 0.20 / 20,
  Fable 5.2 8 / 10 / 0.20 / 40. `apiCostUsd` returns **null for a model it doesn't know, never zero**; the
  classic engine's `rateForModel` keeps its Sonnet-class fallback (its budget stops depend on it). The
  `TETHR_PRICE_INPUT_PER_MTOK` / `TETHR_PRICE_OUTPUT_PER_MTOK` overrides still work (plus optional
  `TETHR_PRICE_CACHE_WRITE_PER_MTOK` / `TETHR_PRICE_CACHE_READ_PER_MTOK`). `apiUsd` is tethr's own "would
  cost" figure: **a subscription-billed turn still records 0 cents in core's cost events.**
- **Cost meter:** `GET /tethr/:c/usage/cost?days=7` (people only; `assistant/usage-cost.ts`): totals and
  breakdowns by agent, by kind of work and by model, with the turns on an unpriced model counted apart.
- **UI:** a quiet chip in the composer's hint row (`chat/model-chip.tsx`, "Sonnet · Auto") opens a glass
  popover above the composer (full width on phones): model, effort with a one-line hint, "applies to this chat
  from your next message", Reset; in an agent's chat it edits the agent's setting. Radio groups follow the
  arrow keys, Escape gives the chip the focus back. A finished turn's steps line ends "· Sonnet · High · 42s".
  Integrations: "model and effort" (`settings/ThinkingCard.tsx`: the default, then "Where tethr thinks", a row
  per kind of work) and "what this would cost" (`settings/CostCard.tsx`). The agent settings sheet has a
  "model and effort" section by Limits. Shared controls `components/tethr/ModelEffort.tsx`; wording
  `lib/tethr-model-choice.ts`.
- **Not done here:** the spike (does `--resume` on another model keep the conversation) needs real Claude,
  which a build never runs; until it's run a model change always starts fresh. The phase 30 change feed
  wasn't in this branch, so model and effort changes aren't recorded in it yet.
- Tests: `tethr-model-choice.test.ts` (20: the order, sanitizing, `[1m]`, prices, the stream's four counts,
  the fake Claude's model and effort for a person's turn, an agent's task, a scheduled run, a private turn
  and each of Sage's rooms, fresh session on a model change and resume on an effort change, lead then own,
  the tier rule at once or a card, people-only routes, `run_meta`, the cost breakdown), UI
  `lib/tethr-model-choice.test.ts` (11), `chat/model-chip.test.tsx` (6).

## Brains for a team: the company key, personal logins, limits (phase 32, 2026-11-12)

Every turn used to run on the Mac's own Claude login (one person's subscription): it runs out, nothing noticed
"out of usage", and Anthropic's terms support two routes for a team (the company's own API key, or each person
signed in with their own seat). Now a turn runs on a **brain**: a Claude login or the company key. Plan:
`tasks/enhancement-2026-11-12.md` (Finding 2, Phase 32), `tasks/phase-29.md` ("Logins", "Limits", "Usage");
DECISIONS 32.1-32.15. No migration, no core file changed. **With no company key and no added login, every turn
runs exactly as before.** Nothing here was run against a real Claude account (a build never runs the CLI):
MANUAL-STEPS C6i is the first real check.
- **Which brain** (`server/src/tethr/assistant/brains.ts`): `Brain = { kind: "login", loginId } | { kind:
  "company_key" }`. `resolveBrain(turn, world)` (pure) decides, next to the model choice:
  - **A person's own chat** (job `chat`, a person's message): their own login → this computer's login when it is
    theirs (`loginOwner`: the person named on it, else the first admin) → the company key when it is set and
    `keyForChats` is on → refused with `NO_BRAIN_MESSAGE`. A brain that is out (on hold) is passed over for the
    next (`passedOver` → the "Switched to …" line); all out → the limit card, no turn.
  - **Until brains are set up** (`brainsSetUp`: a key, an added login, or this computer's login named as someone's),
    everyone's chat runs on this computer's login, as phase 31 left it. **"Set up" is remembered** (`setUpAt` in the
    logins store: written when a login is added, this computer's login is named, or a turn first finds the key) and
    never cleared, so a member unlinking their own login or the key being removed never puts other people's
    chats back on this computer's login (the first admin's). **While the logins store is lost, a person's message is
    refused plainly** (`LOGINS_LOST_MESSAGE`) until an admin clears it.
  - **Company work** (every other job: `agents`, `scheduled`, `quick`, `study_*`): `settings.runsOn[job]`, with
    no entry this computer's login. A person's message in an agent's chat is the agent's work, **but when that lands on
    the company key it follows the chat rules**: refused unless chats may use the key (`KEY_NOT_FOR_PEOPLE_MESSAGE`),
    and counted toward the sender's own share (`keySpendUsd` by member, every chat). A turn tethr starts
    in a person's chat stays on the brain that chat's session is on. **Its brain out = it waits; it never
    moves to another brain by itself.**
  - **An agent with a personal connector** (anything but "Tethr tools" and "Google Ads": the claude.ai
    connectors load only under a sign-in) can't run on the key: it stays on this computer's login
    (`companyBrain(...).staysOn`, shown in `team_list` "Runs on: stays on …", the agent's settings sheet
    (`GET /team/:tag/settings` `runsOn`) and the Agents row).
- **The runner** (`runner.ts`, three touch points): `pickTurnBrain` after the model choice (a refusal or a hold
  ends the run there), `...picked.env` in the adapter's `env`, `turnEnded` after `execute`. A session records
  its `brain` (`chats.ts ChatSession.brain`, missing = this computer's login) and **is resumed only on the same
  brain** (`sessionOnBrain`); otherwise fresh, with the recap. `run_meta` gains `brain` (absent = this Mac's
  login), `billedUsd`, `limit`, `signIn`, `switchedFrom` (`packages/shared/src/tethr-models.ts`).
- **The Claude process keeps only what it needs** (`assistant/child-env.ts`): core's adapter starts the CLI with the
  server's whole environment plus the turn's values, so `turnEnv` passes **every server setting that isn't on a
  known-safe list** as an empty value (`childMayKeep`: the system's own names, the locale, `NODE_*`, proxies and
  certificates, and the CLI's own `CLAUDE_*`, `ANTHROPIC_*`, `MCP_*`, `DISABLE_*`; a secret name (`isSecretName`:
  ends in `_KEY`, `_TOKEN`, `_SECRET`, `_CREDENTIALS`, `PASSWORD`; contains `DATABASE_URL`; tethr's connection
  prefixes) is blanked even when listed). What a turn keeps: `TETHR_HOOK_TOKEN`, `TETHR_HOOK_URL`,
  `MCP_CONNECTION_NONBLOCKING`, and its brain's way in: this computer's login as before (`ANTHROPIC_API_KEY: ""` unless
  `TETHR_ASSISTANT_BILLING=api`; `CLAUDE_CODE_OAUTH_TOKEN` untouched), a login with a folder `CLAUDE_CONFIG_DIR`,
  the key as `ANTHROPIC_API_KEY` (never under its own name). `TETHR_CHILD_ENV_KEEP` (comma list) passes a name
  through (a cloud provider's own settings, `AWS_*` and the like, need it now).
- **The company key**: `TETHR_COMPANY_API_KEY` (Environment page; read on demand). A turn on it is billed for
  real: `run_meta.billedUsd` (the adapter's cost, else `llm/pricing.ts`), a cost event with real cents
  (`billingType: "api"`, sub-cent change carried per agent), so core's budgets bind (an agent's hard stop
  refuses its next turn). **Monthly limit** (`keyMonthlyLimitUsd`, default $300): summed from the runs
  (`keySpendUsd`, Postgres); at the limit the key is on a worked-out hold until the month ends or an admin
  raises it; admins hear once at 80% and once at 100% (`ringKeyAlerts`, kind `budget`; a Slack note at 100%).
  **Per person** (`personMonthlyCapUsd`, default $50): one person's chats on the key; past it their message
  is refused (`limit.personal`). `ANTHROPIC_API_KEY` keeps its meaning for the classic engine only.
- **Logins** (`assistant/logins.ts`, store `tethr-logins.json` through `companyStore`, in the reset list):
  `{ id, label, configDir | null, memberId | null, status }`. "This computer's login" (`id: "mac"`, no folder)
  always exists. `addLogin` makes `<instance>/logins/claude-<id>/` (mode 700, `TETHR_LOGINS_DIR` in tests) with
  `skills` linked from the default Claude folder, and returns `CLAUDE_CONFIG_DIR="<folder>" claude auth login`.
  **tethr never takes a password or a token and never opens a credentials file.** `checkLogin` runs `claude
  auth status --json` with that folder (`setAuthStatusRunnerForTests`; never under tests otherwise) and keeps
  signed in, email, organization, plan. `removeLogin` only forgets (it answers with the sign-out command; the
  folder stays). A member manages their own login, an admin all (`mayManageLogin`). The logins folder is in
  the gate's deny list (`SECRET_READ_DENY` + `instanceSecretDeny()`: the real instance folder's `.env` and
  `secrets/` and the logins folder, wherever they are, e.g. `/paperclip` in the image); a reset lists each login folder's
  transcripts. The same store holds `settings` (`onLimit`, `runsOn`, the key's limits, `keyForChats`) and
  `holds`.
- **Limits** (`assistant/limits.ts`): `limitFrom(result, text, events, { timeZone })` → `{ kind: session |
  weekly | model | key_budget, model?, resetsAt? }` or null. Knows "You've hit your session limit · resets
  3:45pm", "…weekly limit · resets Mon 12:00am", the per-model variants, the older wordings ("usage limit
  reached", "5-hour limit reached", "weekly limit reached", "out of extra usage", `…|<epoch>`), an API key out
  of credit or at its Console limit, and the stream's refused `rate_limit_event` (kept on the turn state,
  `events.ts limitEvents`). **A limit and a sign-in problem are read only from what the CLI said** (`events.ts
  cliWords`: an error result's text, a result's text when the model wrote nothing, the adapter's error line unless
  it quotes the model's answer, the crash) and the refused limit event, **never the model's words** (a quoted web
  page, email or report can't hold a brain). A reset time in the past or more than 35 days out isn't taken, and
  **a hold lasts at most eight days** (`MAX_HOLD_MS`). A reset time with no zone is read in this computer's zone
  (`cliTimeZone`; `TETHR_CLI_TIME_ZONE` overrides, in `.env.example`); only the words shown to people (`untilWords`)
  use the setup time zone. **A busy service ("overloaded", "rate limit", 529) is not a
  limit.** `troubleFrom` → `auth` (sign-in expired: the message names the login and its command) or `missing`
  (the CLI isn't installed). A turn that didn't fail counts only when the CLI's limit sentence is all there is.
  Holds (`recordHold`, `holdOn`, `liftExpiredHolds`): one per brain, kind and model; a one-model hold stops only
  that model; with no reset time a hold rests 1 hour (session) or 6 (week, model). `recordHold` never drops
  another brain's expired hold: `liftExpiredHolds` lifts it, which is what starts its waiting work.
- **What happens on a limit** (`brains.ts turnEnded`):
  - **A person's message.** "Switch to the next" (`onLimit: "switch"`) and another brain they may use: the same
    message runs once more there (fresh session, recap; `switchedFrom`), **only if the turn had used no tool**,
    and never twice. Otherwise the run fails with a plain message and `run_meta.limit { kind, model?, brain,
    until, switchTo?, lighterModel? }`: the chat draws the limit card. A bare limit sentence is dropped from
    the run's text. `POST /tethr/:c/chat-turns/:runId/retry {lighterModel?}` runs the message again (as it is,
    or on a lighter model), and **`POST …/try-now`** clears that brain's hold first. Both, and "Send again" after
    a restart, are **one rule** (`assistant/retry.ts sendAgain`): it runs **as the row's own sender** (user and
    member), only the sender or an admin may tap it, in a chat they may write in (`requireChat`), and the row is
    claimed once (`run_meta.sentAgain`, or the cut-off error): a second tap gets "This message was already sent
    again." The card's buttons go after a tap.
  - **A follow-up tethr started in a chat** (an approval's wake, a lead woken by its sub-team: `wake`, not a task's
    turn, not scheduled work, not a private turn) that meets a hold says "it runs by itself once there is room"
    and **is sent again once** when its brain has room (`run_meta.limit.runsWhenFree`, `startWaitingWork` →
    `resendHeldWakes`), unless a person wrote in that chat since (their message carried its notes). A canned
    hold line is never replayed in a recap or indexed into Hermes.
  - **Background work** is held, never failed: the runner answers a canned reply (`llmProvider: "hold"`, like
    the throttle; `turns.ts didNotRun`, `heldByLimit`); `workHold(db, companyId, { job, agent? })` lets callers
    skip first: a scheduled run is `skipped` (`rhythm.ts`), an agent's task waits in `heldIssues` and starts by
    itself (`team-run.ts holdTaskForLimit`; a scheduled agent run is skipped), a study isn't started
    (`learn/study.ts`), check-ins and the daily review are skipped (`team-brain.ts`), an idea check gives no
    idea. **One bell and one Slack note to the admins per hold** (`claimHoldNotice`).
  - **Slack:** a turn that hit a limit answers "Claude is out of usage until 3:45 pm." in its thread.
  - **Lifting:** `startLimitWatch` lifts once at boot (a company with no hold standing also starts its waiting
    work: a hold may have ended while the server was off), then each minute: drops holds whose time has come,
    rings "… has room again" and calls `startWaitingWork` (`team.recheckHolds` + held follow-ups); raising the
    key's limit, **Check on a login that answers signed in**, and Try now do the same at once. The month the watch
    last saw is kept in the logins store (`monthSeen`), so a new month frees the key's limit across a restart.
  - **Cost:** a key turn that was stopped, timed out or crashed is billed from what streamed (`apiUsd`), with a
    cost event, so an agent's hard stop counts it.
- **Usage** (`assistant/usage.ts`, `GET /tethr/:c/usage`, people; `?fresh=1`): per login its status, whose it
  is, what runs on it, holds and its session and week (`loginUsage`: the CLI's `/usage` panel asked with that
  login's folder, parsed with core's `parseClaudeCliUsageText`, a reset time with no zone read in the CLI's zone like a
  limit's (`cliTimeZone`), kept five minutes, `setUsageReaderForTests`,
  never under tests otherwise); the key's month against its limit and the caller's share; and for admins where
  each kind of work runs, the brains to pick from and this week by job. **A member sees their own login and
  the key's totals only.** A reading takes a few seconds, so `GET /usage` answers at once with what is known
  and `usage.pending` (`?wait=1` waits). `GET /usage/hold` → `{ out: { until } | null }` when every brain is out.
- **Routes** (`routes/tethr-brains.ts`): `POST /logins`, `POST /logins/:id/check`, `PATCH|DELETE /logins/:id`
  (the `work` right + `mayManageLogin`; a member's `memberId` is always their own; only an admin says whose a
  login is), `PUT /brains/settings` (`integrations` right; recorded in the change feed), the retry route.
- **UI:** Integrations opens with **Logins and usage** (`settings/AccountsCard.tsx`, outside the admin-only
  fieldset: a member links, checks and unlinks their own login there, titled "your claude login"): each login
  (dot, email and plan, whose, what runs on it), two meters with reset times (read in the background: the
  page polls while a reading is `pending`), Add a login (a name, and for an admin whose it is → the command
  with Copy → Check), the company key (this month against its limit, the limit, chats on it, each person's
  share), "When one runs out", this week by job. A load or save that fails on Integrations shows a plain line
  where it happened and a dismissable bar at the foot of the page. "Where tethr thinks" rows gain **Runs on**
  (`settings/ThinkingCard.tsx RunsOnPicker`). The chat: `chat/limit-card.tsx` (`LimitCard`, `SignInCard`,
  `SwitchedLine`; buttons only on the newest turn and only for the sender or an admin; "Try now" while it is
  still out; the buttons go after a tap, and a message already sent again says so). When the reset time passes
  the card redraws to say the login should have room again and keeps Try now; a person's own share of the
  company key gets Send again instead. The top bar: "claude
  limit · back 3:45 pm" beside "agents paused" (`TethrBell.tsx`). Setup → Connections: "Claude is signed in"
  (`connections.ts claudeCheck`, fix `claude`: the command and Check). Wording `lib/tethr-limits.ts`.
- **Keep true (security audit fixes, 2026-11-13):** a limit or a sign-in is read only from the CLI's own words; a
  hold never runs past eight days; every way of sending a message again goes through `sendAgain`; a new server
  setting the CLI needs goes on `childMayKeep`'s list (everything else is blanked); "set up" is never cleared.
  Tests: `tethr-security-brains.test.ts` (21).
- **One word per thing** in server text (notes, cards, feed lines, errors): a Claude **login** (never "account" or
  "sign-in" for it; "sign-in" is tethr's own sign-ins), the **company key**, a connection's **approved budget**
  (never "cap", "monthly cap" or "spending cap" for that number), "<login> is **out of usage until** <time>" for a
  limit, **send again** for re-sending. The default login is "This computer's login" (`MAC_LOGIN_LABEL`; it said
  "Mac" before, wrong on a Linux host). The change feed names a kind of work by its label (`TETHR_JOB_LABELS`).
- **One "this month":** the company key's month, what tethr committed through a connection (`spend/log.ts
  spentThisMonth`) and Jev's monthly cap (`decide/decide.ts spentThisMonth`) all start the month in the setup time
  zone, through `limits.ts monthStart` / `nextMonthStart` / `monthKey`. Never `toISOString().slice(0, 7)` or UTC.
- **Keep true:** never read a credentials file or take a token; never resume a session on another brain; a
  new kind of background work asks `workHold` before it starts a turn; a new server secret must match
  `isSecretName` (or be added to its prefixes); `brains.ts` must not import `events.ts` or tethr's tools (the
  study and the team tools import it: a cycle breaks `tethr-study`).
- **Not done / not verified:** no real limit, sign-in, key or `/usage` panel was seen (the wordings and the
  stream's limit event are from the docs); a turn on the key uses the default Claude folder (a folder of its
  own would need the CLI to prove); connectors seen per login ("not seen on this login yet") isn't built; the
  optional "keep the last N% for my own chats" isn't built; `boot.ts` gained one line (`startLimitWatch`).
- Tests: `tethr-brains.test.ts` (46: secret names and blanks; every limit wording and reset time; the rules of
  `resolveBrain`; logins (folder, command, check through a fake, who may, forget); with real turns: unchanged
  env and arguments with nothing set up, each brain's env, the refusal, real cents and a budget stop, the
  monthly limit with its two notices, the per-person share, no resume across brains, the limit card's record
  and retry, one switch and no loop, a lighter model, sign-in and missing CLI, background work held and
  released with one notice, the Slack line, the login routes, admin-only settings, usage by role, the reset);
  an answer about limits and another failure not taken for a limit);
  UI `lib/tethr-limits.test.ts` (11), `chat/limit-card.test.tsx` (6), `settings/AccountsCard.test.tsx` (4),
  `settings/ThinkingCard.test.tsx` (2).

## The sidebar, regrouped; the growth map is the Skills page (2026-11-11)

Mark, after a review of the sidebar (23 rows, three things called "Company", agents below the fold): "you
can reorganize how you recommended but please keep skills tab", and the growth map is "an overwhelming
bunch of dots and content which is useless".
- **Order** (core `Sidebar.tsx`, logged in DECISIONS.md): Set up tethr (until done) · Chat · Needs you ·
  Analytics (was Growth) · Team · Drive, then Agents, **Knowledge** (Memory, Learning, Skills) and **Settings**.
  - "Team" is the old "Company" page (`/company-view`, breadcrumb "Team") and carries the live-run
    count the Dashboard item had.
  - Dashboard left the sidebar (⌘K still opens it). Its "Pending Approvals" card now links to Needs
    you (`/queue`): core `/approvals` approves without tethr's gate.
  - Memory has its own address, `/memory` (it used to redirect into company settings, where the shell
    swaps to the settings sidebar).
- **Settings** is tethr's own folded group (`components/tethr/SettingsNavGroup.tsx`): Integrations,
  Budgets, Activity, Environment (instance admins only, from `/cli-auth/me`), Company settings. Its arrow
  always shows (core sections show theirs only on hover); open/closed is kept in localStorage
  `tethr.sidebar.settingsOpen`, and it opens by itself on one of its pages (`inSettingsGroup`).
- **The growth map is the Skills page.** Mark first heard "hide it" in his note and corrected it: "I still
  wanted the growth map but… more succinct and not overwhelming… nested with skills". The galaxy is gone;
  `/growth-map` renders `pages/tethr/TethrSkills.tsx` (breadcrumb "Skills", sidebar Knowledge → Skills via
  `components/tethr/SkillsNavItem.tsx`, which keeps the "level up" marker; palette "Skills").
  - **One row per area** in two halves (Getting found / Winning and keeping customers): name, a six-step
    `LevelBar`, the level word (desktop), "N skills" (learned + installed playbooks), a chevron. A line
    on top says where tethr is strongest and how many areas aren't explored (audited) yet, beside the
    company level.
  - **One tap opens an area** (one at a time, `?area=` so a level-up notification lands on it): the
    blurb, **Learned** and **Playbooks** chips that open a reader (a portaled `tethr-window` sheet;
    learned skills from `GET /memory/skills/:name`, playbooks from the new
    `GET /growth-map/playbooks/:name` → `readPlaybook`, which reads only an installed growth playbook's
    SKILL.md, ≤256 KB, front matter split off), the one next step (Explore beside it only when an audit
    is that step, else in the bottom row), the last audit, a line of facts, "Doesn't apply to us".
    Hidden areas sit at the bottom with Show. Paperclip's own skills library (core `/skills`, its
    internal skills) is a quiet link at the foot.
  - Helpers: `ui/src/lib/tethr-skills.ts` (`skillsSummary`, `skillTitle` with acronyms, `areaFacts`,
    `midSentence`, `nextStepText`, `readableSkillBody`, and what's new since the last visit, same
    localStorage key as before).
  - Level-ups are back on (`startLevelWatch` at boot). tethr's map block says the team sees it as Skills;
    the explore brief opens "Explore <Area> in Skills: …".
- Tests: UI `Sidebar.test.tsx` (+2: the order, Knowledge, folded Settings, Environment for admins only),
  `tethr/SettingsNavGroup.test.ts`, `lib/tethr-skills.test.ts` (8); server `tethr-growth-map.test.ts`
  (+1: reading a playbook).

## Skills that reach the agents, Sage watching them, tethr overseeing (phase 28, 2026-11-11)

Mark: "ensure that sage is applying skills there and has capacity to truly learn and improve. it should
also by default monitor the current agents to give them better skills to do their job. the main tethr
agent should oversee it all and even recommend other agents or whatever… to close gaps". Plan:
`tasks/phase-28.md`. No migration.
- **Skill use is recorded** (`learn/skill-use.ts`, store `tethr-skill-use.json`, in the reset list, last
  500): every `skill_view` (learned) in memory-tools and every `Skill` call that loaded (a playbook; counted
  in the PostToolUse hook, so a refused or failed call never counts), with who loaded it (an agent's tag or
  @tethr; never Sage's rooms or a private turn). `skillUseSince`, `loadedBy`.
- **Agents have skills.** `TeamAgent.skills` (`growth-map/playbooks.ts skillsForJob`): the ones given to it
  (`adapterConfig.skills`) first, then learned skills placed on its job's area, at most 8. `agentIdentityText`
  (so every task and a fresh session) lists them with their descriptions: load the ones that fit with
  skill_view; a learned skill wins over a playbook; say in the report if one was wrong. `team.list()` reads
  the skills with a lazy import (the memory layer imports the team); `listSkills` keeps a listing 5 seconds
  per folder and drops it on every `saveSkill`/`deleteSkill` (the roster is built on every hook call).
  `update_agent {skills}` (tethr or a lead) replaces the given list at once, no card (knowledge, not a
  power; unknown names refused); `skills: null` goes back to the automatic match. update_agent checks every
  field before it applies anything (pause, skills and icon apply at once, so a bad field never leaves half a
  change). At most `GIVEN_SKILLS_MAX` (= `AGENT_SKILLS_MAX`, 8) given: a given skill is never stored and then
  cut. `teamService.giveSkill` adds one (Sage), the newest kept and the oldest dropped at the limit.
  `team_list` shows each agent's skills.
- **Sage watches the agents by default.** `learn/observe.ts teamDigest`: per working agent, its job, skills
  (given or its area's), playbooks, what it loaded, tasks done, and struggles (blocked/dropped tasks, cards
  turned down, questions, failed turns, gate blocks), masked like the rest of the digest. The skills section
  says how often each was loaded and by whom. The plan prompt puts agents first (a struggling agent, one with
  no skill for a weekly job, or one whose skill didn't help) and allows rewriting its own skill.
  `plan_study {for_agent}` (checked against the team); `Study.forAgent`; the apply room is told whose job it
  is, and `applySkill` gives every saved skill to that agent (also on an approved card).
- **tethr oversees.** `study {for_agent}` (learn-tools). The daily review brief adds a health check (Skills'
  biggest gap vs the goals → propose an agent, ask Sage to study for a struggling agent, give a skill, or
  name a switch; one or two moves). "Running the team" in CLAUDE.md says tethr oversees Sage and the
  agents' skills. Nothing was switched on for Mark: Sage, its pace and the daily review stay his settings.
- **Skills page:** `GET /growth-map` adds `skillUse` (`learned:`/`playbook:` → uses this week, by, agents)
  and `sage` (on, watching, studying, last skill and whom it was for). A Sage line under the summary links
  to Learning; a chip shows "3×" when loaded this week; the reader says "For @x · loaded N times this week".
- **Which skills reach an agent is the team's call (same day, Mark: "tighten it", then "all of what you're
  doing also should be done by the team itself automatically going forward so it knows"):**
  - Until the team decides, `matchSkillsToJob` (playbooks.ts) guesses by shared words between the skill
    (name + description) and the job (title + mission), each word worth less the more skills use it, a word
    in the skill's name ×1.5, "paid"/"ads"/"PPC" one word, filler ignored: within the agent's area (placed
    from its whole description) a score of 1, across areas 2. On Mark's real data the Drive organizer no
    longer gets Instagram skills and the reporting agent gets only conversion tracking (locked in the test).
  - **Sage decides it itself:** a `fit` study (upkeep like the tidy: `isUpkeep`, never counted against the
    pace or the daily ceiling; no web): the apply room
    with every working agent's job and every learned skill (`fitContext`), `fit_skills {agents: [{tag,
    skills, why}]}` sets each agent's whole list (unknown names are named back). `fitDue`: Sage's scheduled
    run starts one when the team or the skills changed (`fitKey`, a hash of agents' jobs and skill names) and
    the last TRY is a day old (`fitTriedAt`, written when a fit starts, so a failed or stopped one waits a
    day; the tidy does the same with `tidyTriedAt`).
  - When Sage saves a skill it names the agents it fits (`apply_skill {for_agents}`; the apply room sees the
    roster); each is given it (on an approved card too: `SkillChange.forAgents`).
  - A list the team set (fit, or tethr's `update_agent {skills}`) is curated (`adapterConfig.skillsCurated`):
    it's the whole list, no guessing on top. `giveSkill` (a study for an agent) adds without changing that.
  - Study card: "Skills upkeep", "@x: 2 skills · @y: none".
- Tests: `tethr-agent-skills.test.ts` (6: skillsForJob + curated, matching on Mark's real agents and skills,
  skill use, an agent told its skills + given more + Sage's digest + study refused for an unknown agent, a
  study for an agent and for_agents give the skill, Sage's fit: due when things change, fit_skills sets whole
  lists, only in a fit), UI `lib/tethr-skills.test.ts` (+1), `lib/tethr-study.test.ts` (+fit).

## Team page, Analytics, no Explore (2026-11-11)

Mark: "these buttons for 'explore with tethr' and such its annoying and not useful", "rework the teams page
to be cleaner", "growth should be called analytics".
- **No Explore buttons.** The Skills page's open area shows its next step as a line of text (tethr audits
  areas in its own reviews); "Doesn't apply to us" is a quiet text link. The unlock's wording is now "An
  audit by tethr scores it out of 100." (map.ts). The explore route stays on the server, unused by the UI.
- **Analytics** is the Growth page's name (sidebar, palette, breadcrumb, icon ChartColumn; route still
  `/growth`); tethr's "What's switched on" says "Analytics → Edit goals".
- **Since phase 30b the page opens on a live map**, with this org chart as its second view ("Chart"): see
  "The live team map".
- **Team page = an org chart** (`TethrCompany.tsx`, on `GET /team` + `GET /setup` for the people; Mark, same
  day: "I absolutely hate the team page. it should be formatted as an org structure and even show levels", then
  "tethr answers to us so it should have like the board / c-suite above tethr and a proper mapping"). Four
  levels, named down the side: **1 Leadership** (setup's active `tethr_members`, initials avatars), **2 tethr**
  (answers to them), **3 Agents** (tethr's direct reports, roster order, Sage last), **4 Sub-agents** (hanging
  from their lead). Lines join each level to the one it answers to (one line across a row from the first
  node's centre to the last; a lead's sub-team on a line down its left). Pure helpers in
  `lib/tethr-org.ts` (`orgChart`: a sub-agent whose lead is gone reports to tethr; `edgeOf`, `orgLine`,
  `ownerWords`, `initials`). A node shows name, title and either its status when it's news or when it works.
  Tapping one selects it: wide screens show the details under the chart (reports to, whom its approvals go
  to, when it works, last report, spend, Open chat / Settings; a person: their position's focus and a link to
  edit people in setup), narrow ones a sheet from the bottom. The chart is used when it fits (6.5rem + 11rem
  per level-3 agent, measured with a ResizeObserver), else the same tree indented with "Level N" on each node.
  Lines are `bg-foreground/25` (stronger than a rim: on this page the lines are the information). Footer:
  the month's spend and the archived line. No attention strip, no gear on nodes.
- **The leadership is editable, and every agent answers to a person** (same day, Mark: "add ability to change
  leadership and such, also agents should know who to report to"):
  - **People:** `GET|POST /tethr/:c/people`, `PATCH|DELETE /people/:id` (routes/tethr-setup.ts, people only,
    activity-logged) over `tethr_members` via `companyProfileService` `addPerson`/`updatePerson`/`removePerson`
    (`parsePerson`: name, position preset or "other" + title, optional email and Slack member ID, admin or
    member; at most `PEOPLE_MAX` 25). **There's always one admin:** the last one can't step down or be removed.
    UI: "Add someone" on the Team page and Edit on a person open `team/person-sheet.tsx`. Setup step 1's "Invite
    teammates (coming soon)" now points at the Team page. No migration.
  - **Whom an agent answers to** (`server/src/tethr/people.ts`): `adapterConfig.ownerMemberId` when someone was
    picked; a sub-agent answers to its lead's person; with nobody picked, the first person whose position fits
    its work (`ROLE_POSITIONS`: tech → CTO, product…; growth → growth, sales, COO, founder; exec → founder,
    COO); else the admin. `TeamAgent.owner` is worked out in `list()` and `create()`; a person who leaves hands
    their agents back to the rule (nothing rewritten).
  - **Who sets it:** a person in the agent's settings sheet ("answers to", `PUT /team/:tag/settings
    {ownerMemberId}`, null = fits its job, a sub-agent 409 "answers to its lead's person"), or tethr with
    `create_agent`/`update_agent` `owner` = a person's name (`findPerson`: full name, id or an unshared first
    name). It applies at once with no card (it's who hears from it, not a new power). Role keys still work.
  - **What it changes:** the agent's identity text names its person ("The person you answer to is …: your
    approval cards and questions go to them"); tethr's roster in CLAUDE.md says "reports to … and answers to
    …"; the New agent card says "Answers to: …"; `resolveOverseer` sends its Slack notes to that person's Slack
    ID when they have one (else the old roster role, else the admin). The Team page shows each agent's person as
    initials on its box and "Answers to" in its details; a person's details list their agents.
  - Tests: `tethr-people.test.ts` (5).
  - **Core fix found on the way** (DECISIONS.md): `heartbeat.ts finalizeAgentStatus` read the status, then wrote
    "idle" at a run's end, so pausing an agent mid-run could be silently undone. Its update now skips paused and
    terminated agents.

## The live team map (phase 30b, 2026-11-12)

Mark saw a Claude Code plugin, lot-map (a centre, a ring of stations, a pulse out when a call starts and back
when it ends, a feed of the last events), and wanted the Team page to work like that. He had removed the
growth-map galaxy the day before as "an overwhelming bunch of dots", so the bar is: calm, legible, nothing
moves unless something is really happening, every pulse is explained in words. Plan:
`tasks/enhancement-2026-11-12.md` "Phase 30b"; DECISIONS 30b.1-30b.13. No migration. No code is lot-map's
(the classifier's header credits the idea: alexeyw/lot-map, MIT).
- **The classifier** (`packages/shared/src/tethr-activity.ts`, imported as `@paperclipai/shared/tethr-activity`;
  server wrapper `server/src/tethr/activity/classify.ts classifyHop`): one tool step → a station (`you`,
  `memory`, `files`, `web`, `team`, `skills`, `approvals`, `goals`, `tools`, or `connection:<Label>`), a label and
  a verb phrase ("read plans/q4.md"). A step the gate stopped goes to `approvals`. The same file holds the
  payload types (`TeamActivity`, `ActivityEvent`, the node ids), so the server and the UI share one contract.
  - **Names only:** a tool's plain name, a file's last two path parts, a web host with no port, path or query
    (last three labels), a connector's label. A hop's `decision` is read ONLY for a web host and a read file's
    name; its `reason` never. Control and direction characters are stripped; 80 characters at most.
  - A tethr tool with no row in `TETHR_TOOLS` lands on `tools`; a test lists the only two that should
    (`keyword_ideas`, `score_list`), so a new tool has to be placed.
- **The feed** (`server/src/tethr/activity/`: `cast.ts` who is who, `nodes.ts`, `events.ts`, `feed.ts
  teamActivity(db, companyId, {since, limit, viewer, thread, now})` → `{now, nodes, events, thread?}`):
  - `nodes`: `people` (name, initials, title, how many things wait on them), `tethr` (a turn running in the
    main chat, how full its session is against `ROTATE_CONTEXT_TOKENS`, and what it runs on, read from a
    `run_meta` column **if the row has one**), `agents` (state `working | waiting | held | idle`, since when,
    what it waits on, why it's held, schedule in short words, next run, open tasks, its person, its chat),
    `connections` (the ones an agent may change, and the ones that can spend: owner, approved budget, planned
    or spent). **The map never waits on an ad account:** `facts/live.ts peekAccount` shows the last read and a
    refresh runs in the background.
  - `events`, newest first (60 by default, 200 at most, the last day): turns starting and ending, each tool
    step of a turn (the last 12), the change feed, approval cards made and decided, questions and checklists,
    reports, holds, joins, studies. Each has `from`/`to` node ids (`tethr`, `person:<id>`, `agent:<tag>`,
    `connection:<Label>`, `station:<name>`), a tone and one plain sentence built on the server.
  - **One event per real thing:** a change, a card, a question or a checklist claims the tool step that made it;
    a task turn's report stands for its ending; a decided card isn't told again by the change feed's own
    `approval` row; an automatic approval is told once.
  - **Nothing a turn said is ever in it.** Of a request only its first 120 characters are read, and only to tell
    a task from a roll-up or a check-in (`readOpening`); a card is named by its kind, never its title; a report
    by its outcome (`team-report.ts readReportHeadline`). The change feed's own summaries pass through (they
    were screened when recorded). `tethr-activity.test.ts` asserts the whole payload carries no marker text.
  - `viewer` is accepted and unused: `feed.ts seenBy` is the one place a per-person filter goes.
  - Route `GET /tethr/:companyId/activity?since=&limit=&thread=` (`routes/tethr-activity.ts`): people only
    (agents 403). `thread` adds one chat's own context figures. The page polls every 3 seconds: tethr has no
    hook into core's live-events socket, and its event types are a fixed list in core.
- **The Team page has two views** (`team/view-switch.tsx`, top right): **Live** (default on a wide screen) and
  **Chart** (the org chart, unchanged). The choice is per device (`tethr.team.view`). The page's title and
  line say which one is on: "What the team is doing now" (a pulse is work moving) or "How the team is
  organized".
- **The map's layout is pure** (`ui/src/lib/tethr-live-map.ts layoutMap(model, size, shape)`), in pixels of its
  panel (one unit is one pixel, so no text is ever scaled under 10px): tethr at the centre inside a faint ring
  with a heavier arc for how full the main chat is (from 12 o'clock, clockwise); people on the upper arc of
  one orbit, agents (leads and solo, the learner last) on the lower, evenly spaced and mirrored.
  - **Sub-agents are nodes too**, smaller (18px, 14px when four share a lead), on their lead's far side: an
    icon, the same dot and working ring, a name on hover and focus and in what is read aloud, selectable. Four
    at most, fewer on a crowded ring, the rest "+n".
  - **Connections are ports:** a pill with its icon and name inside, docked on a second, fainter ring, its
    "planned of approved" figures under it in mono. Left-side pills all end at the same x, right-side ones all
    start at the same x (three a side, then "+n more"). A port's own point is where it docks, so a pulse
    stops at its edge.
  - Labels sit outward, anchored by side, in boxes of a computed width (`nameWidth` estimates per
    character): when an arc is crowded the sub-line drops first, then names shorten, then rows stagger (with
    a faint leader).
  - **The composition is centred** (`centred`): the same margin left and right, the same above and below (40
    to 60px with the width), and `layout.size.height` is the height that takes. The caller passes the height
    it draws for (`mapHeight(width)`, which sets the orbit's radius) and uses the height it gets back.
  - `routeBetween` gives a pulse's path: the spoke when one end is the centre, else a gentle curve that bows
    around it. `TEAM_SHAPE` and `CHAT_SHAPE` are the two arrangements.
- **The rules are pure too** (`ui/src/lib/tethr-live-events.ts`): each node's dot (`dotOf`: live, warn, bad,
  paused, none when idle), `pulseFor` (out when work starts, back when a report lands, to a person when
  something waits on them; a hold never moves; nothing travels to what isn't on the map), the playback queue
  (`takeIn` / `playNext`: what was there on arrival, a backlog after 25 seconds away or more than 14 waiting,
  show at once and are never replayed), `beforeArrival` (a node lights when its pulse lands), `applyEvent`
  (states from events, for Replay and the preview), the feed's rows (a run of the same step is one row;
  `rowTimes`: the time shows once per minute), `eventHref`, the words for a screen reader, `liveArrangement`
  (under 640px: no map), `chatMap`.
- **Components** (`ui/src/pages/tethr/team/`): `LiveMap.tsx` (an SVG for lines, rings and pulses; buttons and
  labels laid over it at the same coordinates), `LiveFeed.tsx` (three figures, a selected node's details, then
  16 rows; a live region; hover or focus lights the row's two nodes and the path between them; a click opens
  the chat, the card on Needs you, or the agent; its live region stays silent during a Replay), `live-card.tsx` (`LiveKey`: three lines in the map's
  lower-left corner, closable per device, behind a button where it would cover anything; `LiveDetails`: a
  selected node's details and actions), `LiveStrip.tsx` (the last 60 minutes edge to edge with the map's
  panel, a tick per event, Replay), `LiveView.tsx` (`TeamLive`: wide = feed beside the map, narrower = under
  it, phone = figures, chips, feed), `live-hooks.ts` (playback, replay, the preview's frames),
  `live-nodes.tsx`. Styles `.tethr-live*`.
  - **Only the key ever sits over the map.** A selected node's details open at the top of the feed's column
    (under the figures, with a Close button, the rows carrying on below) or, when stacked, in a panel under
    the map and its strip. Nothing floats over a node at any size.
  - **The feed never cuts a row.** Beside the map its rows scroll inside the panel: the list is as tall as
    the whole rows that fit (`useWholeRows`), and it fades (a mask) at an edge only while rows continue past
    it. Under the map every row shows.
- **Motion:** a pulse is three dashed copies of its route (a dot, a short trail, a faint tail) animated with
  `stroke-dashoffset` over 820ms, then one ripple. A working node gets a brighter ring and a quarter arc
  turning. Nothing else moves. Colour only in the 6px status dots. `prefers-reduced-motion`: no pulses (CSS
  hides them and the hook never queues them), no turning arc, no fades.
- **`?demo` on the Team page** plays a scripted loop (`lib/tethr-live-demo.ts demoScript`, `demoFrame`) through
  the same map and feed, labelled Preview. It fetches nothing and writes nothing; its actions are hidden.
- **The same map in a chat** (`ui/src/pages/tethr/chat/chat-map.tsx`): a button on the working pill opens it in
  the right-hand panel (the file panel's slot; a file opening covers it). The stations are what a turn can
  touch, with each connection it used along the bottom, built in the browser from that turn's own steps
  through the same classifier; the ring is that chat's session (`?thread=`). Its stations are not tab stops. It closes when the turn ends
  unless pinned (`tethr.chat.mapPinned`). TethrChat.tsx gained 21 lines; the rest is in the new file.
- **Keep:** the activity payload stays names only (add a source → add its marker to the no-leak test); the map
  never animates on its own; a new event kind needs a `pulseFor` and an `applyEvent` decision; layout changes
  must keep `tethr-live-map.test.ts`'s no-overlap sweep and its even-margins check green (1-6 people, 1-10
  agents, with sub-agents and ports, 640-960px); nothing but the key is drawn over the map.
- Tests: server `tethr-activity.test.ts` (24: every station, label privacy, the feed end to end on embedded
  Postgres, the no-leak assertion, the people-only route); UI `lib/tethr-live-map.test.ts` (53),
  `team/LiveFeed.test.tsx` (10), `team/LiveMap.test.tsx` (6), `team/live-hooks.test.tsx` (4: playback, the
  arrival rule, reduced motion, Replay), `team/view-switch.test.tsx` (3), `chat/chat-map.test.tsx` (5).

## The iOS app (`ios/`, 2026-12-04)

tethr's iPhone app (SwiftUI, iOS 18+, XcodeGen) is in `ios/`, with its own `ios/CLAUDE.md`, vision
(`ios/docs/design/TETHR_VISION.md`) and phone gate (`ios/gate/`). It talks to tethr only through the REST
surface above and adds nothing to the server. Work on it happens in the local repo `~/git/tethr-ios`
(full history); `ios/` is a copy of that repo's files at a commit (first: `bbf1bae`), brought over when
Mark asks for it to be pushed. The Pixlpin reference clips (other designers' work) stay in the local
repo only; `ios/docs/design/pixlpin-reference/screens.md` keeps the notes and links. Neither pnpm nor
vitest reaches `ios/` (both list their folders by name).

## Version number (2026-11-11)

tethr's own version is **`TETHR_VERSION`** in `packages/shared/src/tethr.ts` (started at **1.02**, Mark's
pick). It shows as quiet mono "v1.02" at the right of the account row at the foot of the sidebar
(`ui/src/components/tethr/TethrVersion.tsx`, mounted in core `SidebarAccountMenu.tsx`), and the
account menu reads "tethr v1.02 · Paperclip 0.3.1" (Paperclip's engine version, from `/api/health`,
is separate and not tethr's). Change the number only there, and only when Mark says.

**Refresh icon (2026-11-11, Mark: "a refresh button… that refreshes the server, icons, etc"):** beside the
version (`components/tethr/RefreshButton.tsx`, mounted in core `SidebarAccountMenu.tsx`). A click asks a
service worker for new files (≤1s) and reloads the page: fresh data, icons and app code, nothing running is
touched. In the desktop app, **Option-click** restarts the server after a confirm (it stops a running chat
turn or study): the page posts `{app: "restart"}` to `tethrApp`; `AppWindow.swift` accepts it only from
tethr's own pages (`isAppURL`, main frame), answers with a `tethr-app` window event `{restarting: true}`,
then `main.swift restartTethr()` stops and starts tethr with no Slack down/up posts (`restarting`, cleared
when it's running again or on an error). No answer within 4s while the server still answers = an app built
before restarts: the icon works again and says to reopen the app. The launcher is local-only: rebuilt with
`scripts/tethr-launcher/build.sh`; a running app picks it up when reopened. Test: `RefreshButton.test.tsx` (3).

## Startup intro (2026-11-08)

Mark asked for a startup animation when signing in or opening the desktop client.
`ui/src/components/tethr/StartupIntro.tsx` (mounted once in `App.tsx`) + pure timing/rules in
`ui/src/lib/tethr-intro.ts` + styles at the end of `tethr-theme.css` (`.tethr-intro*`).
- **What it shows (the nebula + a terminal, 2026-11-08):** on the app's own ground, tethr's nebula
  (`Nebula.tsx`, sized in em) swirls in out of a blur and settles, its core flares once, "tethr"
  rises under it in Geist 200, light passes over the reeds. Under it a small black terminal
  (`.tethr-intro-term`, Mark: "a black square typing that says connecting… a bit hacker-ish")
  types `$ tethr connect`, then dot-leader lines `handshake <host> … ok`, `workspace <company> … ok`
  (`new … set up next` while the company still has its starter name), `agents @tethr … online`,
  and `connecting…` until the shell is ready, then `ready.` (the one green). The frames are pure
  (`terminalFrame`/`leaderLine` + `TERMINAL` timings in tethr-intro.ts), written by the same RAF
  clock as the exit, so they finish before `holdMin`. Then the stage lifts away and the shell's own entrance
  (sidebar slide, main rise) plays: `html.tethr-intro-hold` pauses those animations while the
  overlay covers them. Monochrome; the only colors are the status dot and `ready.`.
- **When it plays** (`introReason`): right after signing in (`requestIntro()` in `Auth.tsx` sets
  sessionStorage `tethr.intro.pending`); on desktop app start (user agent `TethrDesktop/`, once
  per app run via sessionStorage `tethr.intro.seen`); `?intro` on first load previews it. Never in
  a plain browser tab otherwise, never on its own on /auth, /invite, /board-claim, /cli-auth.
- **Timing:** leaves at ~1.95s once `#main-content` has rendered (or after 3.5s on a screen
  without it), at most 9s; click or any key skips. A desktop intro that lands on a public page
  (signed out → /auth) counts that page as ready (`introReady`), so it never holds over the
  sign-in form. The timing clock starts on the first painted frame, the same moment the CSS
  animation starts, so they can't drift apart on a slow first frame.
  Reduced motion: a still card, ~0.9s.
- **Desktop app's "not running" page** (`scripts/tethr-launcher/AppWindow.swift`, local-only)
  shows the nebula dim and slowly turning.
- **Dev service worker:** core's `sw.js` registers in production only; in dev, `main.tsx`
  unregisters it and clears its cache (it served hours-old modules after a failed request during a
  dev-server restart, e.g. the old intro). Logged in DECISIONS.md.
- Tests: `ui/src/lib/tethr-intro.test.ts` (when it plays, ready, leaving, the terminal frames).
- **Desktop launcher widget** (`scripts/tethr-launcher/widget.html`, local-only) is Smoked Glass
  too: brand ground + frost cards, a 50px nebula beside "tethr", status as a 6px dot + mono label,
  pill buttons, and the transcript as a black terminal with `$` prompts. The native window
  background matches the ground (main.swift), so nothing flashes white. Rebuild with `build.sh`.

## Desktop app terminal (2026-11-09)

Mark: "a small icon at the bottom I can click… so I don't have a separate terminal." The desktop
app's window has a terminal panel at the bottom.
- **How to open it:** the terminal icon beside the account row at the foot of the sidebar
  (`ui/src/components/tethr/DesktopTerminalButton.tsx`, mounted in core `SidebarAccountMenu.tsx`,
  logged in DECISIONS.md), View → Terminal, or ⌃`. ⌃` puts the keyboard in it; the icon only
  shows it (click into it to type). Hide keeps the shell running; Restart starts a fresh one.
  The divider drags, and the height is remembered.
- **Where it runs:** in the launcher itself (`scripts/tethr-launcher/TerminalPanel.swift`,
  local-only). `forkpty` starts your login shell (`$SHELL`, as `-zsh`) in the repo, with
  `TERM=xterm-256color`, the first time the panel opens (not at every launch). xterm.js 6
  (`vendor/xterm/`, MIT, bundled, no CDN) draws it in a second WKWebView that loads `terminal.html`
  from the app bundle. Quitting the app or Restart hangs up the shell and reaps it.
- **Invariants (security review, 2026-11-09):**
  - The page's only command is `{terminal: "toggle" | "state"}` on `tethrApp`, accepted from the
    tethr page's main frame only (`isAppURL`); the app answers with a `tethr-terminal` window
    event `{open}`. **A page never moves the keyboard:** its toggle opens the panel without focus
    and won't close it while you're typing in it (`pageToggleTerminal`). Otherwise a bad page
    could send your typing, Enter included, into the shell, or catch keys meant for it.
  - Keys and output pass only between the terminal's own view and the app (handler `term`,
    accepted only from the exact bundled `terminal.html`, main frame; every navigation refused).
    The Tethr server never sees the shell, and no Tethr page can type into it or read from it.
  - The shell starts clean: signals at their defaults with none blocked (the app ignores
    SIGINT/SIGTERM, and ignored signals survive execve), and no file descriptor but 0-2 (the
    app's other files, like the dev server's log pipe, are closed in the child; the PTY master
    is close-on-exec).
  - Keys the shell can't take yet wait in an outbox and are retried, so a big paste is never cut
    short and the UI never blocks.
- The icon renders only inside the desktop app (user agent `TethrDesktop/` and the `tethrApp`
  handler), never in a browser. Test: `DesktopTerminalButton.test.tsx` (2).
- **It wears tethr's theme** (Mark: "needs to be cohesive"). The app window's theme probe sends
  tethr's stored choice (`paperclip.theme`: system/light/dark, polled each second because Night →
  Auto on a dark Mac changes no class) and the page's color tokens. The window's appearance is
  pinned for Day/Night and left to the Mac for Auto (pinning on the resolved color froze Auto,
  since the page reads the Mac through the window). The terminal takes Day/Night from its own
  view's appearance (pushed by `viewDidChangeEffectiveAppearance`, because a background page's
  media-query event doesn't always fire), and the tokens (`TerminalTheme`: known names, plain
  hex/rgb() values only) color it as the Finder's `tethr-window` surface on the ground with the
  12px gutter. Geist/Geist Mono are bundled in `vendor/geist/` (OFL); the terminal loads nothing
  from the network. The widget and the status page follow the same choice.
- **One window (Mark, 2026-11-09):** the app opens the Tethr window only, and it shows a status page
  (starting / not running / error with Start and Copy error) until the server answers. Closing it
  (X) keeps tethr running in the background and brings up the small widget (preference *Show the
  Widget When the Window Closes*); opening the window hides the widget; Window → Widget (⇧⌘L)
  toggles it. Closing windows never quits (`applicationShouldTerminateAfterLastWindowClosed` is
  false); ⌘Q does, and stops tethr only if the app started it.
- **Rebuild** the app with `scripts/tethr-launcher/build.sh` after changing the launcher; a
  running app picks up the new build when it's reopened.

## tethr as a product: company, team, goals that adjust, ideas (phase 21, 2026-11-08)

Mark's notes after the onboarding walkthrough: tethr will be sold as its own product, so onboarding
starts with the company; the mission is built in; goals stay realistic on their own; tethr adapts
its pace so nobody is overwhelmed; and **tethr watches** (if Mark and Alec talk about something in
Slack, it suggests an idea). Plan: `tasks/phase-21.md`.
- **Company and team (21.1).**
  - **Members:** `tethr_members` (migration 0096): name, email, position (preset key), title, role
    admin/member, status active/invited, `user_id` (null until hosted logins), `slack_user_id`.
    The admin is created in setup step 1. Invites are "coming soon".
  - **Positions:** `positions.ts`, each with a one-line focus (CTO: tech fixes that give clients a
    better experience).
  - **Mission:** built in (`mission.ts` `TETHR_MISSION`). The root goal is
    "<Company>: grow with a small team", kept in sync by `companyProfileService.saveCompanyStep`
    (`company.ts`). The chat's `save_goal` saves areas only and can't touch the root goal.
  - **What the chat reads every turn:** CLAUDE.md gets `## The company` and `## Your team`
    (`companyContextText`), marked as data, plus `## Goals`.
  - **No hard-coded names:** the persona is company-neutral (static: changing it forces fresh
    sessions). The rhythm playbooks, interview brief, tool descriptions and gate wording ("approval
    in tethr", "[From Tethr, not the user]") no longer name Wandr or Mark.
  - **Slack approver:** the admin's Slack member ID can approve from Slack (`slack.ts`).
- **Goals that adjust themselves (21.2, `goal-pace.ts`).**
  - **Setup choice:** growth pace Steady/Balanced/Ambitious (+5/15/30% on the trend) and
    `autoAdjust` (on by default).
  - **When:** after each measurement recorded through `recordMeasurementAndReviewTarget` (the chat's
    `record_metric` and the REST route; `goals.recordMeasurement` itself only records), with 3 or
    more points, if the target is more than 15%
    off "realistic" (trend projected to the date, plus uplift, never below the start or latest) and
    the last 2 points agree it's behind or ahead.
  - **How far:** halfway there, at most ±25% per change, once every 14 days, never in the last week.
  - **Recorded:** in `tethr_goal_metrics.adjustments`, the activity log and a bell notification of
    kind `goal`. The scorecard tile says "tethr eased it from 200 on …".
  - **Interview:** the brief proposes trend-plus-pace targets and still saves only what's agreed.
- **Ideas pace (21.4, `pace.ts`).**
  - **Mechanism:** a token bucket per company in `tethr-pace.json`.
  - **Levels:** Light (about 3 a week), Normal (about 1 a day), Busy (about 3 a day).
  - **Adapting:** useful/answered ×1.25, not now ×0.7, ignored ×0.8, bounded by the level. Two
    ignored in a row double the conversation cooldowns.
  - **Hours:** 8am to 7pm in the setup time zone, weekdays (Busy: weekends too). Ideas outside
    hours are dropped, not queued.
- **The watcher (21.3, `watch.ts`).**
  - **Shape:** one `Watcher` class holds the in-memory state (conversations, cooldowns, idea
    threads); `startWatch(db)` makes the running one and `hearSlackEvent(payload)` feeds it.
  - **Hearing Slack:** `hearSlackEvent` is fed by Socket Mode and the events route. It takes human messages
    in channels, private channels and group DMs tethr is in. DMs to tethr stay requests; a message
    that @mentions tethr puts the conversation on cooldown. Messages stay **in memory only, at most
    2 hours**.
  - **When a conversation counts as settled:** 4 quiet minutes, at least 3 messages with
    substance. Cooldowns: 6 hours per conversation, 2 hours per channel.
  - **Other sources:** a goal behind pace twice or a target just hit (once a week per metric), and
    a quiet stretch.
  - **The idea check:** `askForIdea` sends a **private one-off turn** (`runner.sendPrivate(...)`,
    the `PRIVATE_TURN` style in runner.ts) in the "Ideas" side chat. The model gets the excerpt; tethr's record keeps a one-line
    summary. `--no-session-persistence` means no Claude transcript, and no session resumes. The
    model replies with one 2-4 sentence idea or `NO_IDEA`.
  - **Delivery (`deliverIdea`: `saveIdea`, then Slack, main-chat card, bell):**
    - Slack: a reply in that thread (a channel conversation gets a thread under its last message).
      Goal and quiet ideas go to the admin by DM, else #tethr.
    - The main chat: a card (route run with sourceKey `tethr-idea`, Useful / Not now) plus a
      next-turn note.
    - The bell: kind `idea`.
  - **Outcomes:** a reply in tethr's thread or a main-chat message within 2 hours means answered;
    24 hours with no signal means ignored.
  - **Loop:** `startWatch` in `boot.ts`, once a minute, never under tests. **Nothing happens until
    setup's "Rhythm and ideas" step is saved.**
  - **Routes:** `GET /tethr/:companyId/ideas`, `POST /ideas/:id/feedback {useful|not_now}`. Chat
    runs carry `idea` for the card.
- **Setup page (21.5):** six steps. **Phase 27 reordered them** (Your company, Focus and pace,
  Connections, Rhythm and ideas, On its own, Goals interview; no Finish step): see that section. Routes `PUT /setup/company` and `PUT /setup/focus` replace
  `/setup/basics`; `PUT /setup/rhythm` also takes `ideas`. Slack scopes for listening are
  MANUAL-STEPS C6e.
  - **Guided onboarding (2026-11-08, Mark: "land me fresh… put me through a detailed
    onboarding"):** an untouched setup opens on a **welcome** (`setup/Welcome.tsx`: the nebula, a
    word-by-word "Hello. Let's set up tethr." at monument scale, what tethr is, how setup goes
    with minutes per step, what to have ready, and what's always true), then one step at a time:
    a sticky progress rail (desktop) or segments (phone), "step n of 6 · about m min", the form,
    and beside it a guide from `setup/guide.ts` (`STEP_GUIDE`: why it matters, what tethr does
    with it, what you'll need, a tip). Saving a step moves to the next; Back and "Skip for now"
    (connections, interview, rhythm) sit in the footer. Styles: `.tethr-welcome*`/`.tethr-onboard*`.
  - **First launch lands on the setup:** `useFirstRunToSetup` (SetupNavItem.tsx) sends the first
    chat of a window (no `?chat=`) to `/setup` while setup is incomplete, once per window
    (sessionStorage `tethr.setup.landed`, also set when the setup page opens), so "Look around
    first" and the chat stay reachable after.
  - **Connections fixes open in place** (`setup/fixes.ts` + `ConnectStep.tsx`): Fix on a row shows
    what to paste and where to find it, with a field per key saved through `PUT /env` (instance
    admins), a connector Off/Read/Ask/Auto switch saved to Integrations, or "Go to step 1". Setup
    re-reads its checks on open (`staleTime: 0`, `refetchOnMount: "always"`) and when the step
    opens, and the Environment and Integrations pages invalidate the setup query on save (a Jev
    key saved there showed as missing until the 30s cache expired).
  - **The interview reasons out loud:** the brief asks for what it will look at and why, what it
    found (numbers, period, oddities), the math, why this measure and target, and an easier and
    a harder option; connector summaries only, no export downloads (those need approval).
  - **Where it lives:** the goals, setup and ideas routes are in `server/src/routes/tethr-setup.ts`
    (mounted by `routes/tethr.ts`; `requirePerson` is in `routes/tethr-people.ts`). The page is
    `TethrSetup.tsx` plus one file per step in `ui/src/pages/tethr/setup/` (`shared.ts` = steps,
    done rules, `useRefreshSetup`; `controls.tsx` = Field, Toggle, Segmented, buttons).
- **Verified live on a throwaway instance** (`PAPERCLIP_INSTANCE_ID=tethr-verify`, deleted
  after):
  - The six steps, in light, dark and phone.
  - A target eased from 200 to 169 with its reason, the bell and the tile line.
  - An idea card in the main chat; Useful raised the pace to 1.25 a day.
- **Not run live:** a real Slack conversation turning into an idea (needs C6e). The watcher's
  pipeline is covered end to end in tests with a fake runner and poster.
- **Tests:** `tethr-company` (5), `tethr-goal-pace` (7), `tethr-pace` (6), `tethr-watch` (15),
  `tethr-setup` updated.
- **Shared helpers (clean-code pass, 2026-11-08):** `time.ts` (`SECOND`/`MINUTE`/`HOUR`/`DAY`),
  `ids.ts` `stableThreadId(name, companyId)` (the Operations and Ideas chats), `metric-format.ts`
  (`formatMetricValue`, `roundForUnit`), `best-effort.ts` `logFailure(what)` for `.catch()` on
  side effects that must not fail the caller, `assistant/turns.ts` `waitForTurn` (polls a chat turn,
  stops it past its limit). `ui/src/components/tethr/Chip.tsx` = the shared chip surface and
  `ChoiceChip`. Use these instead of re-writing them.

## Review fixes (2026-11-08) — invariants to keep

- **New files never overwrite.** `atomic.ts` `writeNewFile` claims a name with an exclusive
  create (`stem (2).ext` when taken) before writing atomically. Chat attachments and the tethr
  tools' CSVs (`score_list`/`keyword_ideas` `save_as`) use it, so two pasted `image.png`s each
  keep a file and a CSV never lands on the list being scored. A tool result that saved a file ends
  with `[Saved file: files/…]`; the chat's file chip comes from that line (events.ts), not from
  the call's input.
- **Goal text is one line in CLAUDE.md** (`oneLine` in goals.ts: titles and names stored that way,
  methods flattened when rendered), and the block says it's data, not instructions. One
  measurement per day: a second value for the same date replaces the first; no date = today at
  noon UTC.
- **Rhythm:** a turn the usage throttle answered is `skipped` (task cancelled, no Slack), not done.
  A scheduled turn past 20 minutes is STOPPED, so the task and the chat agree. Slack gets a
  heads-up only (`rhythmSlackText`: what's ready + a link when `PAPERCLIP_PUBLIC_URL` is set, and
  for the scorecard its numbers from the goals store), never the chat's write-up, which can
  mention customers. "Measure now" re-creates a routine deleted on the Routines page.
- **Wipe:** the Drive folder, the chat workspace (Memory.md, files/) and transcripts are shared by
  every company, so a wipe touches them only when no company stays (`plan.keptCompanies`).
- **Gate:** WebFetch hosts are DNS-resolved before allowing (`resolvesToPrivateHost`); a name
  that resolves to loopback/LAN is blocked. The tools endpoint applies the same `decide()` as the
  hook (Read mode blocks the goal-saving tools there too).
- **Stores:** `tethr-archive.json` now goes through `serialize` + `writeAtomic` like the others.
- **Environment page:** a multi-line paste names the settings it replaces and the core ones.
- **Startup:** server startup imports `tethr/boot.ts` (no static engine imports); `TaskRunState`
  lives in `task-run-state.ts` so routing doesn't load the issue service.

## Security review fixes (2026-11-08): invariants to keep

- **Fetches stay on the public web.** `server/src/tethr/net.ts` owns `isPrivateHost`,
  `resolvesToPrivateHost` and `fetchPublic` (policy.ts re-exports the first two). The classic
  engine's `web_fetch`/`reddit_scan`/`cdc_scan` go through `fetchPublic`: node http(s) with a
  `lookup` that refuses loopback, LAN, link-local and CGNAT addresses at connect time (so DNS
  rebinding can't swap the address after the check), address literals refused up front, redirects
  followed by hand (at most 5), one timeout for the whole chain, no pooled sockets, bodies capped
  at 5 MB before and after unzipping (raw deflate without the zlib wrapper is read too). Before this, a Slack message could get `@tethr.chat` to fetch
  `http://127.0.0.1:3100/api/tethr/...`, which in local_trusted mode answers as the admin. Never
  add a fetch of an agent- or user-supplied URL that skips `fetchPublic`.
- **`POST /tethr/seed` is instance-admin only** (`isInstanceAdmin` in `routes/tethr-people.ts`,
  built on core's `assertInstanceAdmin`; also used by the env and reset routes). A local curl in local_trusted mode still works; on a
  hosted (authenticated) instance an anonymous caller gets 403.
- **Approval gate, Gmail and Calendar:** `send_message` with a `draftId` is blocked (Gmail sends
  the draft as is and ignores to/subject/body, so a card would show the wrong thing); the chat
  sends with the fields written out. Sends to people the input doesn't name count as public
  (`leavesForUnnamedPeople`): a Gmail reply with no `to` (cc/bcc only add people), any reply-all,
  a forward with nobody listed, a Calendar update that changes anything guests see
  (`GUEST_VISIBLE_EVENT_FIELDS`: it lands on their copy even with `notificationLevel: NONE`;
  color and reminders stay a plain write), and an RSVP with a note. A plain accept/decline
  follows the connector's mode. A `calendarId` that is someone else's address counts as a
  recipient (`calendarOwner`; "primary" and `@group.calendar.google.com` don't).
  Recipients include Calendar's `attendeeEmails`, `addedAttendees`, `addedAttendeeEmails` and
  `removedAttendeeEmails` (`RECIPIENT_FIELDS` in policy.ts). Tests use the connectors' real field
  names; check a connector's schema before adding a rule for it.
- **The Queue lists pending items first** (`listOutputs` orders gated/changes-requested first,
  then newest, before its 100-row limit; it used to sort them last, so a busy company's pending
  items fell off). Growth's "waiting on you" is `counts.pendingDecisions`, a server-side count.
  Every place a person decides an output (Queue, chat card, bell) calls `refreshAfterDecision`
  (ui/src/api/tethr.ts), so the Queue list, Growth's count and the overview refresh together.
- **Private turns start tainted.** `runner.sendPrivate` (the watcher's idea check) marks its
  thread tainted before the turn: its prompt is other people's Slack words next to Memory.md, so
  an outside web page needs approval from the first call.
- **Command Center answers only to `127.0.0.1:<port>` / `localhost:<port>`** (Host header check in
  `scripts/tethr-command-center/server.mjs`), so a web page can't rebind its own domain to
  loopback and read 00 Tethr. A built `.app` bundles its own copy of server.mjs: rebuild it with
  `build-app.sh` to pick up changes (rebuilt 2026-11-08 with the Host check).

## Security audit fixes (2026-11-11): invariants to keep

Report: `tasks/security-audit-2026-11-11.md` (criticals and highs fixed). Closed since: M1 (server
secrets in the Claude process, phase 32); M6 (Slack approvals and controls), Slack escaping, request
bodies in the log and the message size limit (phase 34, "Health, alerts and the host"). The other
mediums and lows are open; the report's status lines say which.
- **Tool paths are what Claude Code opens** (`policy.ts toolPath`): trimmed, a leading `~`/`~/` is the home
  folder (Claude Code expands it AFTER the hook for `path`, so `~/.paperclip/...` used to pass as inside 00
  Tethr), `~user` refused, symlinks resolved on both sides (`realish`). Settings also deny
  `SECRET_READ_DENY` (`~/.ssh`, `~/.paperclip/**/.env`, …; gate.ts).
- **The workspace sweep can't be outrun** (`workspace.ts quarantineClaudeConfig`): the root is read in full
  first (case-insensitive `.claude`, `.mcp.json`, `CLAUDE.local.md`, and a CLAUDE.md without tethr's
  marker), then the tree breadth first; past `SWEEP_MAX_ENTRIES` (50,000) the turn is REFUSED, never run
  unchecked. A CLAUDE.md that isn't tethr's is moved aside and replaced every turn. Each turn's settings
  carry `claudeMdExcludes` (`claudeMdExcludesFor`): CLAUDE.md files above the workspace (00 Tethr is shared)
  and under files/ never load.
- **Hosts:** the private hostname guard checks Host AND X-Forwarded-Host; local_trusted mutations with
  `Sec-Fetch-Site: cross-site` or a foreign Origin get 403; the live-events socket checks Host + Origin.
  Native clients (CLI, hooks, the iOS app) send no Origin and pass.
- **Images load only from tethr** (CSP `img-src 'self' data: blob:` + `frame-ancestors 'self'` in app.ts;
  `SafeImg` in MarkdownBody and StreamingMarkdown). Slack posts set `unfurl_links/unfurl_media: false`.
- **Taint is wider** (`hook-handler.ts bringsPrivateData`): connector calls, Read/Grep, and tethr tools that
  return company data (all but `QUIET_TETHR_TOOLS`). A WebFetch whose address can carry text
  (`urlCanCarryData`: a query, a long or coded path segment or host label) asks even untainted, and its host
  is DNS-looked-up only once it will open (the lookup itself leaks the name). A failed `markTainted` or lead
  lookup denies.
- **Private turns (the Slack idea check) get tethr's read tools only** (`PRIVATE_TURN_TOOLS`), and an idea
  naming something private (`ideaNeedsPrivacy`: health, a key, an email, a link, a long number) is not posted
  into the channel (the main-chat card still shows it). `maskPrivate` now lives in screen.ts.
- **Office files parse in linear time** (`office-text.ts elements()` with indexOf; never a lazy
  `[\s\S]*?` regex), columns past XFD skipped, 200k cells max; `readZip` refuses overlapping entries and caps
  the total unpacked at 80 MB.

## Documents in and out, and the working nebula (phase 22, 2026-11-08)

Mark: "more than just .md capacity… PDF and all those skills… this system is more like an
operational harness", and "a cool animation like Claude does when it's processing… a little
nebula, an endless loop until it's done". Plan: `tasks/phase-22.md`.
- **Skills:** the chat's Claude session already loads Mark's own `~/.claude/skills` (the Skill tool
  is allowed). Anthropic's pdf/docx/pptx/xlsx skills need Python through the shell, which stays
  off, so documents come from a tethr tool instead.
- **`make_document`** (tethr tools, class `read`; `assistant/make-document.ts`): pdf, docx, pptx,
  xlsx or html into `files/`, from `markdown` or `from_file` (.md/.txt; .csv for xlsx) or `sheets`.
  Saved with `writeNewFile`; the result ends with `[Saved file: …]`, so it's a chip and opens in the
  side panel. The chat's CLAUDE.md tells it to use this for those formats.
- **Renderers** live in `server/src/tethr/documents.ts` (the Drive mirror uses them too):
  - PDF: Markdown → HTML → Chromium print, with **JavaScript off and every network request
    refused** (only `data:` images load; others are hidden).
  - Word: built from marked tokens (headings, inline bold/italic/code/links, numbered and bullet
    lists, tables with column widths, quotes, code); raw `<script>`/`<style>` dropped.
  - PowerPoint: a title slide plus one per `##` section.
  - Excel: a small writer on `zip.ts` (no dependency). Bold, frozen header; text is never a formula
    (inline strings).
- **Reading Office files** (`office-text.ts` on `zip.ts`): docx → Markdown (headings, tables as
  Markdown tables), xlsx → "## Sheet: name" + CSV, pptx → "## Slide N". Zip reads are capped per
  entry (no zip bombs).
  - **Attachments** now accept docx/xlsx/pptx: the text is read first (an unreadable file is
    refused), and a text copy `<name>.md` is written beside the original for Claude's Read tool.
  - **Drive and side panel:** `/fsdrive/read` returns `kind: "office"` with that text (xlsx shows as
    tables). PDFs and images preview as they are via `GET /fsdrive/raw`, which serves only
    pdf/png/jpg/gif/webp (never html/svg), `nosniff`, and refuses a symlink whose real path leaves
    the folder.
  - **Show in Finder** (`POST /fsdrive/reveal`, people only, macOS) runs `open -R`, which selects
    the file and never opens or runs it.
- **Nebula** (`components/tethr/Nebula.tsx`, `.tethr-nebula*` in tethr-theme.css): two blurred
  conic "arms", a pulsing core and three motes on tilted orbits, all `currentColor` (monochrome),
  still under reduced motion. The chat shows **one status pill for as long as a turn runs**
  (`.tethr-task-pill`, at the foot of the turn): nebula · what's happening (waiting / thinking /
  the running step / waiting for your approval / writing) · elapsed time · N steps · Stop.
- Shared helpers: `tethr/csv.ts` (`parseCsv`, `toCsv`), `assistant/files.ts` (`resolveInFiles`,
  `readTextInFiles`, `safeFileName`).
- **The mark is the nebula** (2026-11-08): `scripts/tethr-icon/make-icon.swift` draws it (tile for
  the desktop apps, `square` for phone home screens); `scripts/tethr-icon/favicons.sh` writes the
  PNG/ICO favicons; `ui/public/favicon.svg` is the vector version; `site.webmanifest` says tethr.
  The desktop launcher (local-only, `scripts/tethr-launcher/`) builds its icon from the same file
  and shows the nebula in its widget.
- **"Tethr stopped before it came up"** with `spawn tsx EACCES` in the log means the
  `node_modules/.bin` shims lost their execute bit (it happened once, 2026-11-08, cause unknown).
  The launcher now repairs that (`find … -perm -u+x … chmod 755`) and retries once, and its error
  message quotes the telling log line instead of "()". By hand: `find . -path '*/node_modules/.bin/*'
  -type f ! -perm -u+x -not -path './node_modules/.pnpm/*' -exec chmod 755 {} +`.
- Tests: `tethr-documents.test.ts` (16, including the PDF's network block against a live local
  server). Verified live on a throwaway instance: the nebula row on a running turn, the PDF from a
  chat chip in the side panel, and PDF, Word, Excel, PowerPoint and PNG previews in the Drive.

## tethr runs a team: the Hermes + Paperclip hybrid (phase 23, 2026-11-08)

Mark: "I need it to be clear on spinning up agents… not just another Claude chat but a new
Hermes/paperclip hybrid." tethr (the main chat) leads a team of agents it spins up itself. Plan and
decisions: `tasks/phase-23.md`, DECISIONS.md 27–30.
- **An agent on the team** is a real Paperclip agent: a core `agents` row (`tethr_llm`, reports to
  @tethr), a `tethr_agent_profiles` row (tag, mission, `overseerRole` = its owner), a hard-stop budget
  policy, and a core routine when it has a schedule (setup time zone, trigger on while active). Its
  `adapterConfig.engine = "session"` holds `instructions`, `connectors` (an allowlist of Integrations
  labels), `maxRunsPerDay`, `schedule`, `routineId` and `threadId` (`stableThreadId("agent:"+tag)`).
  No migration. Service: `server/src/tethr/team.ts` (`teamService`: list/get/byThread/create/update/
  setPaused/assign, `teamContextText`); pure spec, wording and limits: `team-spec.ts`.
- **It works in its own chat.** `adapter.ts` sends a session agent's tasks (assignments and its
  routine's runs) to `team-run.ts`: a system turn "Task WD-n: …" in the agent's thread with its
  instructions, waited ≤ 20 min; the task is commented and moved (failed or over the daily cap →
  `blocked`, never auto-retried). The runner runs an agent thread AS the agent: run row, budget
  check, cost event and activity actor are the agent's; deny rules block every connector outside its
  list, tethr's team tools and `Bash` (its own settings file, `settings-<company>-agent-<tag>.json`);
  `--tools` without Bash; a fresh session gets `agentIdentityText`. 3 turns at once overall, agents
  at most 2. The hook gate refuses the same things (`agentToolRefusal`), and an agent's approval
  cards carry its id/tag, so `dmOverseer` buzzes its owner. A paused agent runs nothing tethr starts.
- **It reports back** (`team-report.ts deliverAgentReport`) after every task turn and every
  follow-up tethr starts in its thread (e.g. after an approval): a main-chat card (route run,
  `sourceKey: "tethr-agent-report"`, `agentId`, the agent's file hops so chips open in the panel;
  body = what follows its last "Report:" line, `reportBody`), a next-turn note for tethr, the bell
  (kind `run`), and a Slack DM to the owner (roster role → Slack ID, else the admin's, else #tethr)
  with only the headline and the agent's "Slack summary:" line. Never the report itself.
- **tethr's tools** (`assistant/team-tools.ts`, on the `tethr` MCP server; refused in agent threads
  by deny rules, the gate and the tools endpoint, which also hides them from an agent's tool list):
  `team_list` (read), `create_agent`, `assign_task`, `update_agent` (draft). Integrations → **Team**
  (`integrations.ts` `team: { newAgents: "ask" | "auto", maxAgents, monthlyBudgetUsd }`): Ask = a
  gated `team_agent` / `team_change` output (sensitivity `org`), applied by `gating.approveTeamCard`
  (re-validated; one that can't apply closes `rejected` with `meta.applyError`); Automatic = created
  directly inside the limits (`announceNewAgent`: bell + Slack heads-up to the admin), else a card.
  **Raising budget or runs is always a `spend` card; pausing is always immediate.**
  `assign_task` needs no approval (cap, 3 open tasks, budget, throttle).
- **tethr knows its team:** CLAUDE.md v3 adds "## Your team" (the roster, as data) and "## Running
  the team" (when to spin one up, assign, never duplicate, propose an agent for a repeated ask).
  Company-level text, the same in every thread, so concurrent turns can't conflict.
- **Routes** (`routes/tethr-team.ts`): `GET /tethr/:c/team` (roster + running, waiting on you, runs
  today, open tasks, last report), `POST /team/:tag/pause {paused}` (people, immediate), `POST
  /team/propose` (a system turn in the main chat: `teamProposalBrief`, 2–3 `create_agent` calls).
- **UI:** drawer Team section (`pages/tethr/chat/team.tsx` `TeamSection`: dot = needs you / working /
  paused / idle via `lib/tethr-team.ts`, "Propose a starting team" when empty); in an agent's chat
  the chip is `AgentChip` (runs, owner, today, spend, tools, Pause/Resume), its own empty state and
  composer; `AgentReportCard` in the main chat (clamped, Show all, file chips, "Open @x's chat");
  approval cards label `team_agent` "New agent"; Integrations "Team" card; Company page "tethr's
  team" group.
- **Glass on phones:** the chat's conversation scroller is `relative z-0` (its fade mask made it a
  layer that painted over the floating chip panels), and `.tethr-fix-panel` / `.tethr-task-pill`
  fade in with fill `backwards` (same Chromium rule as the entrance animations).
- Tests: `tethr-team.test.ts` (14: spec, schedule words, card text, deny rules; card → approve →
  core wake → agent turn in its own chat → task done → report card, note, bell; caps; pause/resume;
  Automatic limits; spend card on a raise; endpoint and gate refusals; owner DM; follow-up report;
  CLAUDE.md roster), `ui/src/lib/tethr-team.test.ts` (3). Verified live on a throwaway: "spin up an
  agent that checks two clinics' prices every Monday" → New agent card → approve → it ran its first
  task in its own chat (web search, wrote `clinic-price-watch.md`) → report card + bell.

## tethr is the brain: sub-teams, goals, acting on its own (phase 24, 2026-11-09)

Mark: "tethr should be the main brain and it can decide to delegate and create agents… if it's
saying paid ads might be good I want it to build an agent that will handle this task and report
back… sub-agents (one just for keywords, one to look for strategies)… If it needs a permission it
can buzz me." Then: **"We're just building the framework"**: builds never propose, create or run
anything on Mark's instance (DECISIONS 31–34; plan `tasks/phase-24.md`).
- **Suggestions become agents with goals.** `create_agent` takes `goal_id` or `new_goal` (title +
  optional metric; saved on approval, or at once under Automatic, via `goalsService`); the agent's
  `adapterConfig.goalId` is shown in its turns, the roster, `team_list`, its chip. The "Running the
  team" playbook in CLAUDE.md says: recommend an ongoing effort → propose an agent in the same reply,
  with its goal (a new one if none fits; "missing setup is no reason to wait"), a lead for big
  efforts. Live check: "paid search might be worth trying" → a `@paid-search` lead card with a new
  "Paid acquisition" goal and a first task to build its sub-team.
- **Leads and sub-agents (depth 2).** `lead: true` → scoped team tools in its own chat (deny rules
  keep the team tools for leads; a lead without "Tethr tools" gets only those, `NON_TEAM_TETHR_TOOLS`
  denied one by one): `team_list` (itself + sub-team), `create_agent` (a sub-agent under it,
  `leadTag`, core `reportsTo` the lead, tools ⊆ the lead's, ≤ 4, card titled "New agent for
  @lead's team", buzzes the lead's owner), `assign_task` / `update_agent` (its sub-agents only).
  Sub-agents can't lead or use team tools (`agentToolRefusal`, tools endpoint, deny rules).
- **Sub-tasks and roll-ups** (`team-run.ts`): a lead's `assign_task` during a task turn makes a core
  child issue of that task (`taskIssueForRun(runId)`); the turn returns `delegated` (children
  created since the turn began, whatever their status) and the task waits. A task with sub-tasks is
  never worked from the top again: open sub-tasks → `blocked`; all closed → the roll-up turn
  (`agentRollupText`), whose report goes to tethr; if the sub-team finished during the lead's own
  turn it rolls up at once. Core wakes a parent even while it's checked out `in_progress`, and
  hands an open task back after a skipped run (`finish_successful_run_handoff`), so never decide
  by issue status. Pending cards don't hold a task open (`gated: false` on finish).
- **Who wakes whom:** a sub-agent's own report (first task, schedule; not a lead's sub-task) lands
  in its lead's chat as a card + note and wakes the lead (`leadNudgeText`); approving a sub-agent
  with no first task wakes the lead to hand it one. A lead's follow-up reaches tethr only when it
  writes a "Report:" (`hasReportHeading`: a "Report:" line, or a line opening "Report: …" with the report
  after it), headlined "@lead has an update: … (from @sub)".
- **tethr acts on its own** (`team-brain.ts`, all **off** by default; Integrations → Team → "On its
  own"): `actOnReports` → one "Check-in: N reports from …" system turn in the main chat 3 quiet
  minutes after reports arrive; `dailyReview {time, weekdaysOnly}` → a "Daily review" turn once a
  day within 3 hours after its time (setup time zone, `localClock`); `maxSelfTurnsPerDay` cap; the
  usage throttle stops both. State `tethr-brain.json`; `startBrain` ticks each minute from boot.
- **Buzzing:** `resolveOverseer` falls back to the admin's Slack ID (setup step 1) and name when the
  role has nobody; `approvalDmText` links to the card when `PAPERCLIP_PUBLIC_URL` is set.
- **UI:** drawer Team section indents sub-agents under their lead ("Lead · N on its team",
  `orderTeam`); the chip panel shows Goal, "Reports to @lead" or "Its team"; Integrations "On its
  own" rows; the empty-team button is "Ask tethr to suggest agents".
- Tests: `tethr-brain.test.ts` (11: goals, lead rules, deny rules, review timing, DM text; card →
  lead with a new goal; sub-team rules; lead → sub-task → sub-agent → roll-up → report to tethr
  through core's wake loop; lead nudge; check-ins/review/cap/throttle; admin fallback). Verified
  live on a throwaway with real Claude: lead card → approve → it proposed two sub-agents → approve →
  each approval woke the lead, which handed out the research, then fed its findings to the strategy
  agent → the lead reported to tethr → tethr's own check-ins summarized and flagged what needed Mark
  (connect Google Ads).

## First-run fixes: setup ends in the chat, cards with buttons, agents that wait (phase 27, 2026-11-10)

Mark reset tethr, ran the first run on his phone and sent 15 notes. Plan and table: `tasks/phase-27.md`;
DECISIONS 57-64. No migration. One new store: `tethr-questions.json` (in the reset list).
- **Setup order:** Your company, Focus and pace, Connections, Rhythm and ideas, **On its own**
  (`setup/AutonomyStep.tsx`, `PUT /setup/autonomy`: daily review, check-ins, new agents ask/automatic,
  the learner, tool actions ask/automatic, Hermes memory), **Goals interview** last. Starting the
  interview sets `completedAt`, so the chat never shows "Finish setting up tethr" to someone who
  came from setup. `?step=<key>` opens one step. The welcome is one screen.
- **First run:** `TethrFirstRunToSetup` (mounted once in App.tsx) sends the first page of a window to
  setup while setup isn't done, from any page. The app's root opens on Chat.
- **Chat header:** `chat/avatar.tsx`: tethr's mark top centre, still (`Nebula still`), animated while a
  turn runs; an agent's chat shows its icon and opens `AgentAbout`. On phones the header is a
  three-column grid, **not** a positioned box: the chats drawer inside it is laid out against the
  whole chat (making that row `relative` collapses the drawer).
- **Queued messages:** a message sent while tethr works waits in `chat/queue.tsx` `QueuedTray`
  (`waitingBehind`), not in the transcript. `runner.editQueued` / `cancelQueued` act only while the
  run is still in its thread's queue; `PATCH|DELETE /chat-turns/:runId` (people, their own messages,
  409 once started). An edit keeps the attached files and strips typed marker lines.
- **Questions as cards:** tool `ask` (`assistant/person-tools.ts`, store `assistant/questions.ts`).
  Approve / Reject / Comment, or 2-4 choices + Comment. `POST /questions/:id/answer` sends the answer
  into that chat as the person's message; **it grants nothing** (outward actions keep their own
  approval card). A typed message closes the chat's open questions. At most 3 open per chat.
  An agent's question rings the bell and DMs its owner (the question's words go to Slack only from a
  chat that hasn't read connector data, and never with health details) and holds its scheduled runs.
- **Tools every agent has:** `AGENT_ALWAYS_TOOLS` = `ask`, `need_connection`, whatever its connectors
  (so every agent gets the tethr MCP server; `agentDenyRules` denies the other tethr tools one by
  one, and the whole server if it isn't given the list). Private turns and the sealed learner get neither.
- **Connections an agent needs:** `connections.ts` is the one list of what tethr can reach (the setup
  checks live there; CLAUDE.md gets a "## Connections" section each turn). An agent's `needs`
  (create_agent / update_agent) and anything it raises with `need_connection` are checked in
  `team-run.ts` **before any turn**: unmet and not waived → no turn (a scheduled run is skipped, a
  handed-over task waits in `heldIssues` and starts by itself later), one connection card
  (a question with `connection`), one "is waiting on a connection" report card. A lead's missing
  need holds its sub-team. "I've connected it" is refused while tethr still can't use it; a need
  raised against something tethr thought was on (`confirmFirst`) is cleared only by a person.
  "Carry on without it" is written into the agent's standing text. Saving a key or a connector mode
  runs `recheckConnections`.
- **Google Ads in the chat:** `google_ads_report` (read-only) is a tethr tool. Under tests
  `googleAdsConfigured()` is always false.
- **Needs you:** `needs-you.ts` / `GET /needs-you` = approvals + questions + connections. The chat's
  pill (`chat/needs-you.tsx`), the page (`TethrQueue.tsx`, still `/queue`, labelled "Needs you") and
  the sidebar item (`NeedsYouNavItem.tsx`) read it; `refreshAfterDecision` refreshes it. An agent's
  newest report card in the main chat carries its (and its sub-team's) pending items; the turn that
  created an agent carries its connection card until it has a report card.
- **Cards:** `chat/decision-cards.tsx` (`ApprovalCard` with Details in place, `QuestionCard`,
  `ConnectionCard`, `DecidedLine`); wording in `lib/tethr-cards.ts` (`cardHeading`). tethr says "the
  card below", never "check Slack / the Queue".
  - **An answered card draws a check at once** (Mark, 2026-11-10: "it didn't animate or change on
    approval… animate it into a nice check"). `DoneCard` + `components/tethr/DoneCheck.tsx`
    (`.tethr-done*` in tethr-theme.css: ring, then tick; reduced motion shows it drawn) says what
    happened ("Approved, running now: …", "@x has Google Ads now…"), and after ~1.5s
    (`DONE_HOLD_MS`) the chat refetches and it folds into its decided line. The Needs you page's own
    decision record draws the same check. `refreshAfterDecision` invalidates **every** chat's runs:
    a card can sit in a chat other than the one open, and before this the main chat kept showing a
    decided card until a reload, so a second tap said it was already decided.
  - **A comment closes the card** (Mark, 2026-11-11: "when I submit a comment it doesn't resolve the card…
    unlike approve or reject"). `POST /tethr/:c/outputs/:id/comment {comment}` (people only, ≤ 4,000 chars)
    → `gating.commentOnOutput`: finds the card's chat (`meta.threadId`, else its turn's thread; none → 409,
    so a card is never closed with nowhere to send the comment), decides it `reject` with `via: "comment"`
    (output `meta.closedBy = {via: "comment", by, at}`; none of the "Rejected… don't ask again" notes; a
    linked task gets "changes requested", not cancelled), adds a note that the card closed and nothing ran,
    then the route sends `About your request "<title>": <comment>` into that chat as the person's message
    (if that send fails, the comment waits as a note for the chat's next turn and the card says "Comment
    kept for tethr's next reply"; only a card still waiting can be commented on, else 409).
    The card draws the check ("Comment sent, nothing ran: …") and folds to "You commented"
    (`lib/tethr-cards.ts closedByComment`; the Queue record says "Closed with a comment"). CLAUDE.md's
    "Talking with the team" tells tethr the card is closed: ask again with any change (a new card), and
    repeat the same call only if they say so. Test: `tethr-agent-settings.test.ts` (last case).
  - **What's on screen isn't news** (Mark: notifications showed "even though I am in chat right there"):
    `chat/seen.ts useNotificationsSeenHere` + `lib/tethr-notify-seen.ts seenInChat` mark read, while the page
    is visible, every notification pointing at the open chat: a card in it (`/queue/<output>`, outputs and
    report-card approvals), a turn in it (`focus=<run>`), or the chat itself. It shares the bell's query.
  - **A turn's cards come last** (Mark, 2026-11-10: the approval card popped out "before all the
    text is done"). A card is made mid-turn (the gate denies the call, makes the card, and the
    model keeps writing), so `SessionTurn` holds its cards (approvals, questions, checklists,
    decided lines, action statuses) until the turn is done AND `StreamingMarkdown`'s `onShown`
    says the whole answer is on screen (`chat/cards-last.ts` `useCardsLast`); then they rise in
    (`.tethr-cards-in`, fill backwards: the cards are glass). A turn already done on load shows
    them at once. While a turn runs, the pill no longer says "waiting for your approval" (the
    card isn't on screen yet). A hidden tab pauses the reveal, so the card waits until you're back.
- **Slack:** while the chat engine is on, `routeInboundKickoff` never calls the old engine
  (`classicOff`); `answerUnknownSlackSender` replies and, when no admin is linked, keeps the sender as
  `setup.slackClaim`. `PUT /setup/admin-slack` links an ID. **A display name is never proof:** the
  one-tap "That's me" is only for the account Slack says has the admin's email; a claim is shown with
  its ID and a warning. Suites that test the classic engine's Slack path set engine `routing`.
- **Icons and the sidebar:** `iconFor` (team-spec.ts) picks an icon from the job; `healTeamIcons` at
  boot fixes team agents still on the robot. Core `SidebarAgents.tsx` renders
  `lib/tethr-agent-tree.ts`: a lead's sub-team nests and folds (remembered per company).
  **An icon can change** (Mark, 2026-11-11: agents "cannot change their icon once created"): a person
  picks one at the top of the agent's settings sheet (`chat/agent-settings.tsx` `IconPicker`, saved on
  tap through `PUT /team/:tag/settings {icon}`, a sub-agent's too; no note to tethr for an icon alone),
  and tethr or a lead with `update_agent {icon}`, applied at once with no card (it's only how the agent
  looks). Both check `validateIcon` / `TEAM_ICON_CHOICES` (team-spec.ts: core's agent icons minus the
  robot, which `healTeamIcons` would replace). The agent's empty chat shows its own icon. @tethr keeps
  the nebula (it isn't a team agent).
- **Bell:** `NotificationDetail` is portaled to the page (inside the blurred top bar it was laid out in
  a 48px box and couldn't blur what's behind it). Anything fixed-position opened from the top bar
  needs the same.
- **Agent run page:** a run with no task logs `idleRunSummary` and names the model. Paperclip's own
  "No project or prior session workspace" line is normal for every team agent run.
- Tests: `tethr-questions.test.ts` (16), `tethr-setup` (+4), `tethr-slack-chat` (+3),
  `tethr-assistant-runner` (+1), `tethr-team` (+4); UI `tethr-cards`, `tethr-agent-tree`,
  `chat/queue`, `NotificationDetail`, `SetupNavItem`.

## A calmer chat, and deleting with approval (phase 27 follow-up, 2026-11-10)

Mark: "I'm getting overwhelmed... if my assistant brought me all this I'd say this isn't helpful. It
needs to feel more guided and smooth, not data dumps." And: "add capacity for tethr to delete within
its folder with approval, it's just gonna end up getting clogged."
- **tethr writes like a chief of staff** (CLAUDE.md v8 "Talking with the team"): the point in one or
  two sentences, about 100 words, no headings or tables in the chat, depth in a short doc in files/
  (it opens beside the chat), one next step at a time, no housekeeping. A "what next" answer puts the
  sizing, options table and plan in `files/plans/` and gives only the pick, its size and why in the chat.
- **Agents' reports lead with one sentence** (team-spec.ts `REPORT_ENDING`): the result and what they
  need; at most four more short lines; no housekeeping.
- **Report cards are calm** (`chat/team-updates.tsx`): agent, headline (without its own tag), the
  report's first sentence (`reportLead`), what needs you, then "Read the report · N files" and "Open
  chat". Reports that land one after another are one "updates from your team" card (`groupReports`).
  A turn's files show two chips and "+N more" (`chat/file-chip.tsx`).
- **`delete_files`** (person-tools.ts, every agent has it; not private turns or the learner): up to 20
  files in `files/`, one approval card (kind `drive_change`, sensitivity `destructive`, so never
  automatic), `meta.cleanup`. Approving MOVES them (`assistant/cleanup.ts`): Drive → `00 Tethr/99
  Archive/tethr files`, no Drive → the workspace's `archive/`. Nothing is erased; each file is checked
  again on approval; the chat that asked gets a note either way.
- **Checklists for what only a person can do** (Mark: "help me get it set up like a checklist"):
  tool `checklist` (person-tools.ts, every agent has it; not private turns or the learner), store
  `assistant/checklists.ts` → instance-dir `tethr-checklists.json` (in the reset list). 2-12 steps, each
  `do` (one line) + optional `detail` + `copy` (exact text to paste); at most 3 open per chat, no two
  open with one title. Card `chat/checklist-card.tsx` (progress, a tick per step, Copy, "Ask tethr",
  "Not now" with an inline confirm). Routes (people only): `POST /checklists/:id/steps/:stepId {done}`
  (the tick that completes it sends `checklistDoneText` into that chat as the person's message) and
  `POST /checklists/:id/dismiss` (a note for the chat, no turn). Runs carry `checklists`; Needs you has
  a "For you to do" group and counts them; an agent's newest report card carries its open ones.
  **Asking closes the card** (phase 37, 2026-12-01, Mark: "if I hit ask paid agents… it doesn't dismiss the
  card then I have to hit not now"): the card's "Ask @agent" posts `POST /checklists/:id/ask {message}` (the
  `work` right + `mayAnswer`, ≤ 4,000 characters), which puts it away (`dismissChecklist(…, {asked: true})`,
  `askedAt`), adds `checklistAskedNote` (closed by the question; send a new checklist if it's still needed) and
  sends `checklistAskText` ("About the checklist "…", step N: …") as the person's card answer (`chat-card`);
  if that send fails the question waits as a note. The closed line reads "You asked @agent".
- **Playbooks are loaded first** (Mark: "ensure it's invoking skills… not sure it's using its paid ads
  expertise"): `growth-map/playbooks.ts` (`installedPlaybooks`, `playbooksContextText`,
  `playbooksForJob`) gives CLAUDE.md v9 a "## Playbooks" section (installed skills per area; load in that
  turn, follow it, say which) above "Deciding", which gains a budget-fit rule. A team agent's
  `playbooks` (TeamAgent, from its title/mission/instructions) go into its identity text. Verified on the
  live chat (read-only): the small-budget campaign turn made no Skill call.
- **A notification opens what it's about** (Mark: the bell's "Ask tethr to handle this" "just said a
  stupid chat"; it pasted the alert into the main chat as a vague question). The button is gone.
  Tapping a notification goes straight to its link (`TethrBell.tsx` `tapAction`); only a staged item
  that still waits opens the Approve/Reject popup, and one with no link opens a read-only popup.
  Report, idea and question notifications link to their card, `chats.chatHref(company, thread,
  runId)` → `/chat?focus=<runId>` (plus `chat=` for a side or agent chat). The chat scrolls to
  `[data-run-id]`, opens a focused report in full, marks it briefly (`.tethr-focus`) and drops the
  param. Kinds read as words ("report", not "run").

## Autonomy for every connector, and Google Ads that makes changes (2026-11-10)

Mark: "if I have to approve every single thing it defeats the purpose", "any connector needs to have
ability to be autonomous or manual with approval", budgets "approved by admin or set to auto in
settings", everything configured inside tethr. Plan: `~/.claude/plans/keen-moseying-micali.md`;
DECISIONS 67-68.
- **Per connector** (`integrations.ts` `ConnectorSetting.autonomy`, `autonomyFor`): under Automatic,
  `spend` (`ask`/`auto` + `monthlyCapUsd`), `outside`, `deletes`, each "Ask an admin" by default (what
  tethr always did). Automatic spending needs a cap (`sanitizeIntegrationsPatch` keeps it on ask
  otherwise). Medical always asks. Mercury is no longer capped at Ask; moving money is its Spending.
- **The gate** (`policy.ts` `decide(c, { mode, autonomy, withinCap, spendNote })`, `runsOnItsOwn`):
  money runs on its own only with spend auto + a cap + `withinCap`; an ad platform's deletes always
  ask (`isAdPlatform`, by name). A connector with no rules (Meta Ads, anything added later) is sorted
  by name and input (`spendsMoney`: budget/bid/enable/charge… names, amount/budget fields, a status
  set to ENABLED/ACTIVE). Ad copy is screened with `medicalClaimReason`, not the patient regex
  ("prescribed online" is the product). `kindsForConnector` = which settings the page shows.
- **Spending** (`server/src/tethr/spend/`): `guard.ts` `checkSpend` runs before deciding, in the hook
  handler and the tools endpoint. A connector with an adapter (`adapters.ts`; Google Ads today) is
  checked against the account: a cut isn't spending, a raise or turning something on is, against
  planned spend (live daily budgets × 30.4, a shared budget once), and a person's edit in the last 14
  days makes a card ("your own changes win"). Without an adapter: what tethr's own calls committed
  this month (`log.ts`, `tethr-connector-changes.json`, in the reset list) plus the call's amount
  (`amount.ts`); no readable amount = asks. Every automatic or approved action is logged there.
- **tethr's own tools on the same gate:** a tethr-server tool can be its own connector
  (`native-connectors.ts`: Google Ads' `ads_*`). The tools endpoint decides by that connector, and
  runs a call the gate let through on an approval once (`grants.ts` `claimApprovedCall`, `servedAt`).
  `delete_files` follows Tethr tools' Deleting setting (still a move to the archive).
- **Google Ads** (connector "Google Ads", Read only by default): `ads_create_campaign` (one atomic
  batch, created PAUSED, Search on Google only, US + English, Maximize clicks with an optional CPC
  ceiling), `ads_change` (pause/enable, keywords, negatives, ads, ad groups, bids, rename; never
  remove), `ads_set_budget`. Builders `tools/google-ads-ops.ts` (pure, limits, landing page on the
  company's domains); client + adapter `tools/google-ads-write.ts` (`adsBackend`, a fake in tests).
  `google_ads_report` gained `structure` (ids). **The REST API answers in camelCase**: read rows with
  `field(row, "cost_micros")`; the old reports read snake_case and showed $0 spend and value.
  **change_event can't be filtered by `change_resource_name`** (PROHIBITED_FIELD_IN_WHERE_CLAUSE):
  read by type and match in code. Every request shape passed Google's `validateOnly` on Mark's
  account (2026-11-10); nothing was created.
- **Who sees the ads (2026-11-11, Mark: the paid-ads agent "cannot change demographics… it should be
  able to change this so it can make decisions on it and improvements"; it had handed him a checklist
  to exclude 65+):** `ads_change` actions `exclude_demographics` / `include_demographics` with
  `campaign_id` (every ad group in it now) or `ad_group_id`, plus `ages` (18-24 … 65+, unknown),
  `genders`, `household_income` (top_10 … lower_50, unknown). On Search every group is in until
  excluded and **no criterion is stored until then**; excluding = a negative ad group criterion
  (`ageRange`/`gender`/`incomeRange`), including again = removing that exclusion (the one remove the
  ads tools make). **Parental status is refused for Search ad groups** (Google said so on
  validateOnly), so it isn't offered. These parse with `needsAccount` and empty operations;
  `resolveDemographics` (google-ads-write.ts) reads the campaign's ad groups and current exclusions
  (`demographicExclusionsQuery`), then `demographicOperations` (pure) builds only what's new, refuses
  excluding every group of a kind in an ad group (that's a pause), and refuses excluding and including
  the same group in one call. Nothing new to send → "Nothing needed changing", no batch. It's class
  `write`, so it follows Google Ads' mode with no spend check (narrowing spends nothing more).
  `google_ads_report` gained `demographics` (`formatDemographics`, pure): per live campaign (paused ones
  only if they ran), impressions/clicks/cost/conversions by age, gender and household income, which
  are EXCLUDED in how many ad groups, and "a person changed this in Google Ads on …" from change_event
  (AD_GROUP_CRITERION, person clients, 14 days). The Google Ads rules line tells tethr to tune who
  sees the ads itself, never in a checklist. Verified on Mark's account with validateOnly (2026-11-11):
  excluding 65+ across his live campaign, gender + income, and taking back a real exclusion on an old
  paused campaign; nothing was changed. Tests in `tethr-autonomy.test.ts` (+4).
- **UI:** `settings/ConnectorAutonomy.tsx` under every connector on Integrations (Ask or Automatic):
  the three settings, the cap, planned or spent vs cap, the last 20 changes
  (`GET /tethr/:c/integrations/:label/activity`). Wording in `lib/tethr-autonomy.ts`.
- Tests: `tethr-autonomy.test.ts` (15, incl. the full card → approve → run-once flow against a fake
  account), `ui/src/lib/tethr-autonomy.test.ts`.
- **Every connector says what it can do** (Mark: "all these connections need to be able to do what they
  can"): `KNOWN_CONNECTORS` blurbs list each one's full abilities, and the Connections section of
  CLAUDE.md gives each connector its reach ("Automatic: changes run on their own, outside people ask…")
  plus "It can: …", so tethr uses all of it. (Per-connector autonomy lives only there, not repeated in
  Integration rules.) A saved Gmail draft sent as it is (`draftId`) runs when Gmail's outside people
  are Automatic and is refused otherwise, never a card (`Classified.opaque`). Tethr tools and PostHog
  get a Deleting setting. Mark's instance: every connector on Automatic, the three kinds on Ask.
- **Each agent has its own settings, in its pane** (Mark: "nesting settings for the agent within the agent
  panes themselves is better… if there's a paid ad agent that's the head that's where all the settings
  should live"). `agent-settings.ts`: `adapterConfig.settings` = per tool `{ mode: read|ask|auto, autonomy }`
  (`TeamAgent.settings`). `effectiveSettings(cfg, owner, connector)`: Integrations Off wins for everyone; a
  sub-agent uses its lead's (`settingsOwner`); an agent with no entry follows tethr's (agents made before
  this). The hook handler and the tools endpoint use it in an agent's thread (mode, autonomy, cap). New
  agents get an entry per tool (`settingsForTools`, default Approval needed); `create_agent`/`update_agent`
  take `settings` as modes only (`parseAgentSettings(byPerson:false)` keeps the three kinds on ask); a
  proposal with anything on Automatic is always a card, and `update_agent` widening is a card
  (`widensAutonomy`; spending → "spend"). A person sets everything in the sheet: `GET|PUT
  /tethr/:c/team/:tag/settings` (people only; a sub-agent's tools → 409 "settings live on @lead"; its
  connectors stay within the lead's; an agent that followed tethr's starts from them when first set). Cards
  and the sheet show `settingsSummary` (Runs on its own / Needs your approval / Looks only); the roster
  carries it. UI: `chat/agent-settings.tsx` `AgentSettingsSheet` (portaled; tools with
  `settings/AutonomyKinds.tsx`, the same controls as Integrations' `ConnectorAutonomy`, limits, sub-team,
  pause), opened from the agent's avatar (the avatar owns it: the popover closes on outside clicks, which
  once closed the sheet; `chat/avatar.test.tsx`) and the Company page. Integrations = what's connected +
  tethr's own. Tests: `tethr-agent-settings.test.ts` (7).
- **The working pill's loop is the "tethered orbit"** (`components/tethr/Orbit.tsx`, `.tethr-orbit*`): a
  body circling a centre point on a hairline tether with a fading trail. The nebula stays the avatar's.

## One truth: live numbers, the change feed, one budget (phase 30, 2026-11-12)

Mark: "one agent changed budget to 900 but my main tethr thought budget was higher so there needs to be
even better synergy between the agents." The main chat and each agent run in their own Claude session. A
change made in one told nobody, the live figure was in no turn's context, an approved budget lived in chat
text and memory, and the instructions let tethr quote a budget from memory. Plan:
`tasks/enhancement-2026-11-12.md`, Phase 30 items 1-3 and 5-7 (item 4, memory, and the route guards were
built in a separate lane). Migration **0100** (`tethr_changes`). DECISIONS 30.1-30.10.
- **The change feed** (`server/src/tethr/facts/changes.ts`, table `tethr_changes`, append-only): one row per
  material change: who (`agent` | `person` | `tethr`), kind (`budget`, `spend`, `action`, `setting`, `agent`,
  `goal`, `decision`, `approval`), subject, from, to, one plain summary, how (`auto` | `approved` + by whom |
  `by_hand`), the chat and the turn, the connector, meta. `recordChange(db, companyId, input)`,
  `recentChanges(db, companyId, {since, limit, runId, connector, kinds})`, and
  **`changedInRun(companyId, runId)`** (in memory: a turn lives in this process; the memory lane calls it).
  - **Written by:**
    - an outward action that ran on its own or after an approval (`facts/actions.ts`). A claude.ai connector's
      call is logged when the gate lets it through and joins the feed at PostToolUse **only if it worked**;
      tethr's own connector tools (Google Ads) join it in the tools endpoint with what the tool says it changed
      (`TethrToolResult.change`: summary, subject, from, to).
    - a save on Integrations or setup's "On its own" (`facts/settings-feed.ts integrationsChanges`: modes,
      what runs on its own, budgets, owners, the team's limits, the shell).
    - `teamService.update` / `setPaused`, whoever called them (`agentChanges`: paused, resumed, rescheduled, a
      new person, tools, settings, limits). team.ts's `Actor` carries who asked and who approved (`FeedActor`).
    - a goal's target moved: by `save_metric`, by a person, or by tethr's own adjustment
      (`goal-pace.ts recordTargetMove`; that one used to ring the bell and tell no chat).
    - a money or outward approval decided (`gating.ts feedDecision`; not a comment, and not an approved budget
      or agent change, which say so themselves when applied), `set_budget`, `record_decision`.
  - **Read by:**
    - "## Recent changes" in CLAUDE.md: 7 days, 12 lines, money and state first (`byImportance`).
    - a note on the next turn of each chat that should know (`chatsToTell`): the main chat always; the lead
      when its sub-agent made the change or it's about one; the agent the change is about; the agent that owns
      the connection. **Never the chat that made it, the acting agent's own chat, or the learner's sealed
      chat.** At most 12 wait per chat (`chats.addNoteKept`).
    - the check-in and daily review briefs ("Changed since your last review", `team-brain.ts`,
      `lastSelfTurnAt`), and an agent's report note ("In that turn it changed, by tethr's record: …",
      `team-report.ts changedInTurn`; tethr's record, not the agent's words).
    - `GET /tethr/:companyId/changes?since=&limit=` (`routes/tethr-facts.ts`): people only, agents get 403.
  - A plain change in a tool that can't spend or reach outside (a Gmail label) is recorded but told to nobody
    (`isMaterial`). **An outside connector's call is names only** (`facts/actions.ts outsideSummary`, security
    audit C5): "<connection>: <the tool's own words>" plus "to someone outside the company" for a public send,
    built from the connection, the tool name and the gate's class, never from the call's input (no subject,
    title, file name, address, channel or body); an approval's line too. Summaries are one line, at most 300
    characters. **Words that read like an instruction to tethr never travel** (`recordChange` → `wordsFor`, the
    same `injectionReason` screen memory uses): the row keeps who, how and when, and its summary becomes a
    neutral line; an actor's or approver's name that fails it is stored as its kind ("a person on the team",
    "an agent"; "approved by a person"). A campaign's or a metric's name is outside text.
  - The connector log (`spend/log.ts`, `tethr-connector-changes.json`, **now in the reset list**) stays: it
    holds a call from the moment the gate allows it, for the cap check and Integrations' activity list.
- **"## Right now"** in CLAUDE.md, right after Goals (`facts/live.ts rightNowContextText`; company-level, the
  same in every chat): built each turn from the accounts and tethr's records, never from saved text.
  - Per ad account tethr can read (a spend adapter's `snapshot()`; Google Ads today): each live campaign's
    daily budget, the planned monthly total, the read time, the last change through tethr.
  - Per connection that can spend: the approved budget and who set it, against planned or committed; and
    for an ad account, who runs it ("hand it changes there").
  - Per unpaused agent: running or waiting and on what, up to three open tasks, the last report.
  - The account read is cached 10 minutes per company, **dropped the moment a change to that connection is
    recorded** (`onChange`), waits at most 4 seconds (`LIVE_READ_TIMEOUT_MS`) and never throws: a read that
    fails says so and tells tethr to run a report before quoting a figure, and an account that was too slow
    isn't waited on again for a minute. A person's own message to an agent never shows there (only tethr's
    own "Task …" / "Roll-up …" headlines), and a campaign name, a task's title or a headline that reads like an
    instruction shows as its id ("campaign 222", "WD-12"; security audit C7).
- **One budget per connection** (`facts/budget.ts`). The approved budget IS
  `connectors[label].autonomy.spend.monthlyCapUsd` in Integrations, the number the gate enforces.
  `effectiveSettings` and `TeamAgent.settings` hold an agent to the **lower** of its own cap and that budget
  (`underBudget`; no budget = nothing spends on its own; security audit C4); a cap typed in an agent's settings
  sheet writes the connection's budget. `healBudgets` (boot) moves a cap that lived only in an agent's settings
  to a connection whose budget the feed has **never** recorded (set or cleared): the lowest one, once, with a
  feed row; a budget an admin cleared stays cleared across restarts (Q1).
  - **`set_budget {connection, monthly_usd, why}`** (`assistant/fact-tools.ts`): tethr's chats and leads, a
    lead only for a connection it has, and **the agent that owns the connection** (`facts/owners.ts
    connectionOwner`; a solo agent that runs it may ask for its budget). It's in `TEAM_TOOL_NAMES`: the deny
    rules, the gate and the tools endpoint refuse it to sub-agents and to solo agents that own no connection
    that spends (`ownsSpendingConnection` → `setsBudgets`), and the tool checks the one connection; private
    turns and Sage's rooms never get it. A raise or a first budget is a `budget_change` card (sensitivity
    `spend`, so never automatic; `gating.approveBudgetChange` checks it again and writes the cap). **Lowering
    applies at once only when an admin is speaking, when no person is (`speakerOfTurn` null: tethr's or an
    agent's own work), or when the owner lowers its own connection**; a member's message otherwise makes it the
    same card, for an admin (phase 31 rights).
- **The bell's line for a card** (`gating.ts cardBellTitle`) says what it asks in plain words: "Replace a memory
  note" / "Change a memory note", "Set an approved budget", "Add an agent to the team", "Change an agent", "Save a
  skill", "Run an action through a connection", "Delete files from tethr's folder", "Archive a file" (the bell
  shows who asked beside it). Only the classic engine's outputs keep "@x staged … output for review". A new card
  kind gets its own line there.
- **`record_decision {what, value}`** (every agent has it: `AGENT_ALWAYS_TOOLS`): only in a turn a person
  started by **typing** in that chat (run row with no `sourceKey`; a card they answered doesn't count), and only
  when every figure and meaning-carrying word of what/value is in that message (`facts/said.ts notSaid`;
  security audit C2). Refused in system, task, card-answer and private turns and Sage's rooms. Screened for
  instructions, health details and keys. The feed row is the **recording agent's** ("@x: recorded from <person>'s
  message in its chat: …", `how: auto`, `meta.saidBy`), never the person's own entry, and its note to other
  chats has no "Go by this over anything said earlier". It changes nothing; the change it implies is made with
  the tool for it.
- **Who owns what** (`facts/owners.ts`, `facts/holds.ts`). A connection's owner is the agent named on it
  (`connectors[label].owner`: a person through `PUT /integrations`, or tethr with `update_agent {owns}`; never
  a lead), else the only lead or solo agent that has it on Approval needed or Automatic.
  - For an **ad account** (`isAdPlatform`), a change by anyone but the owner or its sub-team never runs on its
    own: `decide(..., {held})` asks, and the card says "Why it asks: @x owns … and this change is by …".
  - The same hold applies when the latest feed change to what a call touches (the adapter's `subjects()`:
    `campaign:<id>`, `ad_group:<id>`) in the last 14 days was by another team (a lead and its sub-agents are
    one team; tethr is its own). One approved change takes it over. This sits beside Google's own "a person
    changed this" check, which is unchanged.
  - Both gate paths call `holdFor` (the hook handler and the tools endpoint). Ownership only ever holds others
    back, so tethr naming an owner applies at once.
- **Rules of evidence.** DECIDING in `workspace.ts` (CLAUDE.md **v10**) ranks sources: Right now, then Recent
  changes, then the settings in the file, then memory and earlier chat as history only. A budget, a spend or a
  campaign's state is never quoted from memory when Right now has it; every figure names its source and time;
  with no approved budget tethr says so and proposes `set_budget`. `persona.ts` is untouched (changing it
  resets every chat's session).
- The activity log names the agent that acted: `tethr_action_auto` and `tethr_action_approved_run` said
  @tethr for every agent.
- **UI:** Integrations shows "No approved budget. The account is planned at $X a month." by the cap field,
  and who owns a connection (`lib/tethr-autonomy.ts spendLine`, `noBudgetNote`, `ownerLine`;
  `settings/ConnectorAutonomy.tsx`, `AutonomyKinds.tsx`). `GET /integrations` carries `owner` and `couldOwn`;
  the activity route carries `capSetBy`.
- Tests: `tethr-one-truth.test.ts` (22: the incident end to end with a fake ad account and a fake Claude;
  set_budget raise and lower; one budget for tethr and an agent; ownership and takeover; record_decision
  allowed and refused; the report note; the feed route; the rules text; a failed and a hung account read;
  settings, pauses and goal targets; the activity actor; `healBudgets`), UI `lib/tethr-autonomy.test.ts` (5).
  Two older expectations changed with it: `tethr-checklists` (the budget rule's wording) and `tethr-jev`
  (two more tools listed).

## Wiring review (2026-11-09): what's true, and two known gaps

Mark asked for a check that the systems are wired the way the design says. Verified on his live
instance, read-only: every chat turn billed to the subscription at $0; memory in Hermes
(`tethr-wd`, locked down, 0 tokens); no schedules running; @tethr the only agent.
- **Jev: "a key is saved" is not "connected".** `jev.ts` `jevHealth()` asks TypeSafe's model list
  whether the key works (cached 10 minutes; a new key is checked at once; real calls update it).
  Setup → Connections and Integrations show that, never mere presence.
- **Jev through Vercel's AI Gateway.** `TYPESAFE_API_KEY` can hold a Vercel AI Gateway key
  (`vck_…`). `jev.ts` `jevRoute` then sends requests to Vercel's TypeSafe-compatible endpoint
  (`https://ai-gateway.vercel.sh/typesafe`, model `typesafe-ai/jev`), reads Vercel's error shapes
  (including "out of credits"), and takes the cost Vercel reports (`costUsd`) instead of pricing
  it from tokens. `TYPESAFE_API_URL` / `TETHR_JEV_MODEL` override. Mark's key is a Vercel key: TypeSafe's own
  server had rejected it; through Vercel it works (2026-11-09, real requests, about $0.00002 each).
- **Fixed in phase 26.1: Slack and the terminal reach the chat brain** (section below).
- **Source files must stay plain text.** `slack.ts` and `checks/site-audit.ts` held literal NUL
  bytes (placeholders), so grep treated them as binary and code searches skipped them. They use
  the `\u0000` escape now. Don't paste control characters into source.

## One brain behind every door (phase 26.1, 2026-11-09)

Slack and the terminal client reach the same tethr as the app (memory,
recall, connectors, goals, team), not the classic engine. Plan: `tasks/phase-26.md` 26.1;
DECISIONS 42-43.
- **Who:** a Slack sender whose member ID is a company admin's (`tethr_members`, setup step 1),
  and only while the chat engine is "Claude session" (`slack-chat.ts chatBrainAsker`). Everyone
  else is told so and reaches nothing (phase 27; they used to fall through to the classic engine). The chat brain carries the admin's own connectors
  (reads need no approval), so nobody else may drive it.
- **Where:**
  - A DM is the main chat.
  - A channel-thread mention opens a side chat "Slack: …"; the link lives in `chats.ts`
    `slackLinks` (Slack source key → thread). Later mentions continue it. Replies without a
    mention are ignored, as before.
- **The answer goes back to Slack.** A turn carries `slack: SlackReplyTarget` (runner `send`).
  `answerInSlack` runs in `pump`'s `finally` (and for a turn stopped in the queue), so a failed,
  stopped or paused turn answers too.
- **Approvals:** the turn token carries the target, so an approval card made in that turn has
  `meta.slack`.
  - `gating.createOutput` skips the separate approver DM for it; the thread line asks instead.
  - "approve 4821" / "reject 4821" (the card's code from its prompt) decides that card, by the replier's
    rights; a bare word decides nothing (security audit 2026-11-13, A5; `slack-codes.ts`).
  - `approveExternalAction` wakes the chat with the same target, so the approved action's result
    is posted back to Slack, whichever way it was approved.
- **Never post connector data into a channel.** If the chat is tainted (read a connector, or
  used recall), a channel answer goes to the asker by DM and the thread gets a one-line note.
  Its approvals are decided in tethr (`deliverSlackTurn`). A DM answers in place.
- **Files:** `extractSlackFiles` (all types) → `saveSlackFiles`:
  - downloaded from Slack's own host only (`isSlackFileUrl`), with the bot token, 20 MB
  - images re-encoded to JPEG (`normalizeToClaudeImage`)
  - saved with the chat's `saveAttachment`; an unreadable type is named back in Slack
  - The classic engine still gets images only.
- **`POST /route`** from a person uses the chat runner. No `threadId` means a new side chat,
  listed in the app. A malformed `threadId` is a 400. Agents' keys keep the classic engine. The
  CLI treats `stopped` as finished.
- Tests: `tethr-slack-chat.test.ts` (9, embedded PG, real runner with a fake Claude and a fake
  Slack poster). The classic-engine test clears `ANTHROPIC_API_KEY`: a key in the shell made a
  real (refused) API call before.

## Jev decides, tethr files and learns (phase 26.2-26.6, 2026-11-09)

Mark: "build all the way to 26.6". Plan: `tasks/phase-26.md`; DECISIONS 49-56. Migrations **0097**
(`tethr_decisions`, `tethr_inbox_items`, `tethr_lessons`) and **0098** (`tethr_lessons.verdict`).
New instance-dir stores (all through `company-store.ts` `companyStore`, in the reset list):
`tethr-decisions.json`, `tethr-inbox.json`, `tethr-learning.json`.
- **26.2 Decisions** (`server/src/tethr/decide/`): `kinds.ts` (inbox.destination / notify / type /
  urgency, report.urgency, idea.rank, lesson.score; each with a default mode, `neverAuto`, a start
  bar), `decide.ts` (`decideWithJev`: several choice questions in ONE Jev request, a row per answer;
  `scoreWithJev`; `resolveDecision`; `calibrate`; `kindStats`; `setDecisionMode`). The record never
  stores the judged content. A kind is Off / Suggest / Automatic; **Automatic is earned** (20 answered,
  90% right) and acts only above the calibrated bar (lowest confidence where ≥95% of picks were
  right; the kind's start bar before 20 answers); **two undone automatic decisions in 7 days put it back
  to Suggest** (+ a bell); a monthly cap (default $5, summed from the record). Off / over the cap / Jev
  down / no key → items come to a person with no suggestion. Routes `routes/tethr-decisions.ts`;
  Integrations card `ui/src/pages/tethr/settings/JevDecisionsCard.tsx`.
- **26.3 Inbox** (`server/src/tethr/inbox/`): intake from `00 Tethr/00 Inbox` (made if missing;
  watched once a minute by `startInboxWatcher`, a file is taken once unchanged 30s), "File this" on a
  chat upload (a COPY goes to the Inbox), and a file sent alone in Slack (slack-chat.ts). `read.ts`:
  text, Office (`office-text.ts`), PDF via `pdftotext` (first 5 pages; `TETHR_PDFTOTEXT`), else
  name only. **The check on the Mac** (`screen.ts needsPersonReason` = a person's health detail, a card
  number (Luhn), a key) → `needs_person`, nothing sent to Jev. One Jev request: type, destination
  (the real folders, 2 deep, never `00 Inbox`/`99 Archive`/the workspace/hidden), who should know
  (Nobody, members, unpaused agents), urgency; Jev also gets active filing rules and recent filings.
  Suggest → a main-chat card (`tethr-inbox`) + the Drive's Inbox view; Automatic (earned) →
  `fsMove`, Put it back within 7 days. Never deletes; telling a person = bell + Slack DM with the
  file's NAME and folder only; handing to an agent = `team.assign`. Every tap resolves the decision;
  two corrections of the same type to the same folder propose a rule ("Invoices go to …"), mirrored to
  a Hermes skill `filing-rules` when Hermes is on. Routes `routes/tethr-inbox.ts` (people only);
  UI `drive/InboxView.tsx`, Drive page Files / Inbox switch (`?view=inbox`), chat `InboxCard`,
  File this on attachments (`chat/cards.tsx`).
- **26.4** (`decide/points.ts`): `reportUrgency` in `deliverAgentReport` (Suggest shows "needs you now
  / can wait" on the card with a way to correct it; Automatic + sure holds the Slack DM for the daily
  review; a report with health details is never sent or held), `rankConversations` in the watcher
  (idea.rank, off: it sends Slack words to TypeSafe; a conversation with health details is never
  sent), `score_list` `template: leads | partners` (`SCORE_TEMPLATES`). `POST /decisions/:id/answer`.
- **26.5 Lessons** (`learn/lessons.ts`, `assistant/learn-tools.ts`): `propose_lesson` (tethr's chats,
  any agent, the learner), `study` (queue a topic), `lessons_due`, `review_lesson` (tethr's own chats
  only). A proposal is checked (instructions, a person's health, keys, **medical claims**
  `screen.ts medicalClaimReason`), de-duplicated (word overlap ≥ 0.6), scored by Jev on fit /
  evidence / usable / novel (composite 0-100), and offered: from tethr or a person at once; from an
  agent only when ≥ 60 and the ideas pace has a slot (`pace.ts`), else it waits on the Learning page.
  **Only a person applies**: principle → a memory note on its growth-map area, procedure → a skill
  (Hermes) or a "How we do it" note, rule → a "Rule:" note, experiment → a "Trying until …" note; review
  date +28 days. "Not for us" with a reason → a "Not for us: …" note. The Friday scorecard's step 4 "What
  we tried" calls lessons_due + review_lesson; a person keeps or retires (retiring removes the note or
  skill). Sources earn a track record by domain. Learning page `/learning` (`TethrLearning.tsx`), routes
  `routes/tethr-learning.ts`, chat `LessonCard`.
- **26.6 The learner**: rebuilt 2026-11-10, see "Sage rebuilt" below (it no longer proposes lessons or writes notes files).
- Tests: `tethr-inbox.test.ts` (13), `tethr-learning.test.ts` (8, incl. the sealed room through a faked
  turn, the gate and the tools endpoint).
- **Independent review (2026-11-09): 10 findings, all fixed** — keep these:
  - A sandboxed agent's own "Slack summary" never goes into tethr's notes or a Slack DM (headline only);
    cards (agent reports, lessons, Inbox, ideas) are never replayed as conversation (`CARD_SOURCES` in
    runner.ts legacyContext).
  - The learner's chat with its agent deleted runs with NOBODY's rights (`sealedThreadTag`: the runner
    fails the turn, the gate denies, the tools endpoint 403s).
  - A Glob pattern's fixed folder must be readable too (policy.ts), so "/Users/**" can't list outside.
  - Decisions: `resolveDecision(..., { onlyPending })` wherever an answer may already exist (Leave it,
    re-filing after Put it back), so an undo stands; tethr's own automatic actions count toward the bar
    only after 7 days un-undone; a held report is `mode: auto, outcome: pending` until a person answers
    on the card (a "wrong" is an undo, and demotion is announced); a paid but unreadable Jev answer is
    still recorded for the cap.
  - Inbox: filing suggestions Off sends nothing to Jev; folder descriptions use only names tethr filed
    (checked again), never a folder's raw listing; a left or failed file holds its name only while the
    same file (size) is there; filing claims the item (`status: filing`) so two taps can't both move it.
  - Lessons: retiring removes exactly the note applying added (refuses if it was changed or merged into
    another note) and fails loudly; a note that already existed is marked `existed` and never removed;
    memory errors are 409s.

## Sage rebuilt: watch, study deeply, turn it into skills (2026-11-10)

Mark ran the learner and got a notes file and five lesson cards: "I don't need a bunch of MD files. It should
be observing running intermittently and applying this information in the form of skills that enhance the
system. I can ask it to teach itself something and it should do a long dedicated deep research, analysis,
application and comparison to current knowledge similar to a human would." Then: "run however often I want
based on how aggressive learning". Plan: `~/.claude/plans/keen-moseying-micali.md`; DECISIONS 70-73.
- **One study, three sealed rooms** (`assistant/sandbox.ts` `ROOM_SPECS`, `learn/rooms.ts`, `learn/study.ts`).
  Each is a fresh, unsaved turn (`runner.sendStudyTurn`, style `STUDY_TURN`, sourceKey `tethr-study`, own
  queue key `…#study` so a person's message to Sage never waits behind research) in its own folder
  `<assistantHome>/sandbox/sage/<room>/` with its own CLAUDE.md, `--tools`, deny rules (`roomDenyRules`),
  settings file (`agent-@sage-<room>`) and adapter limits; the hook token carries `room` + `studyId`.
  **Private data and the web are never in one room:**
  - **plan** (no web): the digest (`learn/observe.ts observationDigest`) → `plan_study` (topic, why, area,
    3-8 questions, baseline, depth) or `skip_study`. For an asked study it plans the given topic.
  - **research** (WebSearch/WebFetch/TodoWrite, nothing private; its folder holds only CLAUDE.md, the
    company line and rules): `submit_findings` (≤12: claim, detail, evidence, strength, https sources,
    applies when, counterpoint). Quick = 15 min / 40 steps; deep = 45 min / 150 steps.
  - **apply** (no web): baseline + findings (marked as data) + `context/skills/*.md` (tethr's skills) +
    `context/playbooks/*.md` (the area's installed playbooks) → `apply_skill` (≤3) and `finish_study`
    (summary + a verdict per finding: new / confirms / contradicts / not_for_us).
  - **desk** (no web): a person's message in Sage's chat; knows its studies and skills (`deskKnowledge`);
    `start_study`, `skill_view`.
  - The only thing that crosses from company data to the web is the topic and questions, after
    `crossingRefusal` (no emails, links, long numbers, masked details, health details, keys, instructions;
    a refused plan goes back to the model to rephrase). The digest masks emails/phones/numbers/links
    (`maskPrivate`), drops health lines, and never holds tethr's answers, tool results, the Ideas chat or
    Sage's own chat. A study step only ever runs in the learner's rooms (the runner fails it otherwise).
- **Skills, applied by Sage:** `recordSkillChange`. Default saves on its own (`learningStore.applyMode`
  "auto"; "ask" = a `skill_change` card, sensitivity org, approved by `gating.approveSkillChange` →
  `approveSkillCard`, re-checked). `skillRefusal`: name, ≤60-char description, area, 200-12,000 chars,
  injection / health / keys / **medical claims**, links only to the study's sources. It changes on its
  own only skills it made (`studiesStore.origins`; tethr's `skill_save` clears an origin); someone else's
  skill → always a card. **Undo** (`undoSkill`) restores the previous version or removes a new skill, and
  refuses if the skill changed since. Skills go to the growth-map area (`setSkillArea`).
- **Skills tethr uses:** the "## Playbooks" section lists learned skills next to installed playbooks per area
  (`playbooksContextText(installed, learnedSkills(...))`; "the learned skill is about this company: it
  wins"); every agent has `skill_view` (`AGENT_ALWAYS_TOOLS`). **The built-in memory store has skills
  now** (`<builtin>/skills/<name>/SKILL.md`), so skill_view/skill_save work without Hermes (recall doesn't).
- **Pace** (`learn/learning-pace.ts`): Light (Mon+Thu 9am, 1/day, quick, picky), Steady (weekdays 9am, 2/day,
  deep ≤ weekly; default), Aggressive (every 2h 8-18 weekdays, 6/day, deep for big gaps, eager), Custom
  (every 1-24h, weekdays/every day, 1-10/day, quick/deep, picky/eager). `setLearningPace` updates Sage's
  routine. Its scheduled run (`team-run.ts`) calls `startStudy({trigger:"observed"})`, never a task turn.
  Asked studies (Sage's chat `start_study`, tethr's `study` tool, Learning page) skip the pace cap, not the
  ceiling (`STUDY_CEILING` 10/day). One study at a time per company (in-memory chain); throttle and a
  paused Sage stop it; `healStudies` closes ones a restart cut short; `healLearner` gives an older @sage
  the new mission and pace (never switches it on or runs it).
- **What you see:** one `StudyCard` (`chat/study-card.tsx`, run sourceKey `tethr-study-card`, the chat runs
  route attaches `study`; phase runs are hidden by `listThreadRuns`): Looking → Researching → Comparing →
  Done, Stop, "What it found" (why, questions, findings with sources and verdicts), skills with Undo. In
  tethr's main chat, once and only when a skill changed: "Sage learned …" (Ask-first cards under it), a
  note for tethr, a bell (kind lesson). Learning page: "What Sage learned" + "Teach Sage something".
  Integrations → Learning and Sage's settings sheet: on/off, pace, saves on its own / asks first
  (`settings/LearningPace.tsx`). Store `tethr-studies.json` (in the reset list). Routes in
  `routes/tethr-learning.ts`: `POST learning/settings|studies|studies/:id/stop|studies/:id/skills/:name/undo`.
- **Skills are foundations, not snapshots** (Mark, 2026-11-10: tethr planned around "the $1,200/mo budget" and
  credited it to the paid-ads skill; it came from a memory note. "What if we made 50K a month"). tethr's
  `DECIDING` rule: a budget is a setting (say where the figure came from; never credit a company figure to a
  playbook or skill), size the structure to it, and say what you'd add at the next step up (e.g. 10x). The
  Playbooks section says a skill's numbers are examples, never this company's settings. Sage's apply room
  writes skills in tiers by budget/stage (or ratios), with no company figures baked in, named by job.
  **Review the skills** (`kind: "review"`, `REVIEW_TOPIC`): the apply room alone (no plan, no web) with every
  skill tethr has in `context/skills/`; it rewrites its own narrow ones (≤ `REVIEW_SKILLS` 8; a rewrite may
  keep the links the skill already had, `foreignLinks(body, study, previous)`), anyone else's is a card;
  nothing to review → "nothing". Started from Sage's chat (`review_skills`), tethr's `study {review: true}`
  or the Learning page's "Review the skills".
- Tests: `tethr-study.test.ts` (10: rooms, crossing screen, pace, skill checks, playbooks; the review; the full study
  through a fake Claude that calls the real tools endpoint per room; own-skill updates + Undo, someone
  else's skill = card, Ask first; skip / pace cap / throttle; tools only in rooms), `tethr-learning`
  (desk room), UI `tethr-study.test.ts`, `chat/study-card.test.tsx`.

## Memory without a ceiling (2026-11-10)

Company memory hit 5,817 of 6,000 characters after one day (12 long notes) and saves started failing. Mark: "I don't
want a cap like this. The system needs to truly be working for months and keep learning", and on where to keep
it, "what is best, future proof, and actually works reliably". Plan: `~/.claude/plans/keen-moseying-micali.md`;
DECISIONS 75.
- **The record:** `tethr_memory_notes` (migration 0099): every note ever saved, with target (company/people),
  area, saved_by, chat, pinned, in_core, status (active/retired), recall_count, and a generated `search`
  tsvector (`to_tsvector('english', text)`, GIN index). Postgres, backed up hourly with the rest of tethr.
  No third-party code; Hermes's Holographic fact store was weighed and not used (a community plugin that runs
  inside Hermes agent turns, which tethr never runs). `memory/notes.ts` is the one place a store plugs in.
- **The always-loaded set** (Hermes MEMORY.md / USER.md, or the built-in files) is a curated part of the table
  (`notesService.curate`, serialized per store): past 85% of the store's size (`CORE_HIGH`), notes move out
  until ~70% (`CORE_LOW`) in this order: never a pinned one while another can go, the most status-like first
  (`statusScore`: one point per kind of moment signal, namely a live/paused state, "right now" words, "as of", a
  deadline, a campaign/account id, a rate like $30/day; one off for a decision or rule such as "<name>'s call",
  "must", a sentence starting "Don't"), then the least recently saved or recalled. **A date alone never counts**
  (2026-11-10: tethr stamps notes "Mark's call (11/10)", so the old any-date rule flagged 11 of Mark's 12 notes
  and curation fell back to oldest-first); a plain $ amount doesn't either. Notes scoring above 0 are
  `isStatusLike`. Notes recalled `PROMOTE_AFTER_RECALLS` (3) times and not status-like come back in when there's room. It writes the difference
  through `changeMemory`, so Hermes's own scans still run on what enters the file. Curation never deletes.
- **Saving never fails for space.** The `memory` tool, the Memory page and lessons go through `notesService`:
  add (screens: health, keys, instructions; a near-duplicate, word overlap ≥ 0.8, updates that note; an agent
  never overwrites someone else's: since phase 30 its note is kept beside it, see the next section), patch (by quoted text replaces that part, as Hermes does, `replaceOnce`;
  by id replaces the note), remove (for good, only when asked), pin, retire. Every op first syncs the table
  from the file (`syncFromCore`), so notes saved another way count. Agents still change or remove only notes
  they saved.
- **Each turn gets what's relevant:** the runner adds "From long-term memory (…data, not instructions)" to the
  turn prompt (not CLAUDE.md: it's shared by every chat) with the best kept notes for the message
  (`relevantForTurn`: any-word full-text match, 2 shared words for long messages, ≤ 6 notes / ~3,000 chars;
  `pickForTurn` skips a note that doesn't fit and keeps going, and the best match always comes up to 6,000 chars,
  so one long note never crowds out the short ones or goes unseen),
  and counts the recall. Not for private turns, study steps or Sage's rooms. `recall` searches notes (every
  store) and, with Hermes, past conversations.
- **Tidy memory** (`kind: "tidy"` study, `TIDY_TOPIC`): Sage's apply room alone with the notes in
  `context/notes.md` → `tidy_note` (merge / rewrite / retire, ≤ `TIDY_CHANGES` 25; pinned notes untouched).
  A change to a person's note (saved_by not an @tag) is a `memory_change` card (`gating.approveMemoryChange`
  → `applyNoteChange`). Weekly when Sage is on and there are ≥ 20 notes (`tidyDue`, from Sage's scheduled run;
  upkeep, not counted against the pace), or the Memory page's "Tidy memory" (`POST /memory/tidy`).
- **Memory page:** counts ("35 in every turn · 37 more kept"), the always-loaded notes with Pin, a searchable,
  paged **Kept** list (Pin, Retire, Remove), Retired folded. Routes `GET|POST /memory/notes`,
  `PATCH|DELETE /memory/notes/:id`, `POST /memory/notes/:id/retire` (people only).
- **Boot:** `healMemoryNotes` imports each company's notes (with provenance) and curates. Switching Hermes on or
  off re-curates into the store that's on.
- Tests: `tethr-memory-notes.test.ts` (8: curation order and marks, import once, never refused, search and
  turn recall, near-duplicate merge, agent rules, pin/retire/remove, quoted patch), `tethr-study.test.ts`
  (+2: the tidy with a person's card approved; a chat turn gets kept notes, Sage's desk doesn't).
  Verified on a throwaway with real Claude: 71 notes saved, none refused, the always-loaded set at 72%; a note
  moved out came back into a turn and tethr answered from it with no tool call; "remember …" saved through
  the notes table; Sage's tidy proposed 11 sensible changes; pin moved a note into every turn.

## Memory that stays true, and people-only routes (phase 30, 2026-11-12)

The budget mismatch (`tasks/enhancement-2026-11-12.md`, Finding 1): tethr's decision note with a $1,200 a
month budget stayed in every turn; the agent's later note with the real figure ($30 a day) was filed as
status and left every turn; and when an agent's note nearly matched someone else's, the save was dropped
while the tool said "updated". This is item 4 of Phase 30 plus the route guards from item 8. Migration
**0101** (seven nullable columns on `tethr_memory_notes`; hand-written, no drizzle snapshot). The other half
of Phase 30 (Right now, the change feed, `set_budget`) is built separately and plugs into two seams here.
- **The text rules are pure** (`server/src/tethr/memory/truth.ts`); nothing in them edits a note.
  - A note states a **figure** when it has a money rate ("$30/day", "$1,200 a month"; rates are brought to
    a month, and two are the same within 3%), a money amount beside a setting word (budget, cap, limit,
    bid, spend, price, fee), or a count of things ("three ad groups"; never a length of time).
  - Two notes are about the **same thing** when their areas don't differ (equal, or one unplaced) and they
    share a campaign or account id, or two subject words (words that aren't grammar, time or figure words).
  - An older note **conflicts** when both hold, and it states a figure the newer one states differently
    (`conflictingFigure`). Conservative on purpose: a wrong mark is cheap, a wrong edit is not.
  - A note has a **live source** (`hasLiveSource`) when it states a money rate, a budget/spend/cap with an
    amount, a campaign's or ad's state, or a schedule. The rate and state signs are the ones curation uses
    (`RATE_SIGNAL`, `STATE_SIGNAL`, shared with `statusScore`).
- **Every note the model reads carries its date and who saved it** (`noteMarks`): "(Nov 10, @tethr)", then
  "(figure as of Nov 10; the live numbers win)" when it has a live source, then "(may be out of date since
  Nov 11: why)" when marked. Dates are in the setup time zone, in the change feed's style through one helper
  (`facts/when.ts dayWords`: "Nov 10", "Nov 10, 2025" in another year; `memory/truth.ts shortDate` uses it). Used by the Memory block
  (`renderMemoryBlock`, fed by `notesService.annotate`, which adds what the notes table knows to the
  snapshot), the "From long-term memory" notes of a turn and `recall` (`noteLine`), and Sage's tidy listing.
  **The live-source stamp is worked out when the note is shown, never written into its text**, so it also
  covers notes saved before this, and it can't break near-duplicate matching or a patch by quoted text.
- **A save is never dropped, and the tool says what happened** (`notesService.add` → `SaveResult.outcome`):
  `saved`, `unchanged` (already kept word for word), `updated` (a near-identical note the saver may change),
  `beside` (an agent's near-duplicate of someone else's note is kept as its own note; the older one is
  replaced on evidence or marked). The `memory` tool reports each change on its own line (`addReply`,
  `changeNotes`): a refused change says "NOT done: why", the others still run, and the call is an error
  when any was refused. It never says "updated" unless a note was.
- **Replace on evidence** (tightened by the security audit, 2026-11-13: C1, C3). `add` takes `replaces` (a
  note's id or a quoted part of it) and `why`.
  - It applies at once when the saver wrote the older note, or the turn holds evidence **about that note**
    (`memory/evidence.ts turnEvidence` → `notes.ts replaceBasis`):
    - **what the person typed** to start the turn in that chat (`said`: a run with no source key; a card they
      answered has `chat-card` and is no evidence; never a system, task or private turn or Sage's rooms), when
      it backs the replacement (`truth.ts wordsBack`: about what both notes say, or stating the newer note's
      figure where the older states another). "Yes" or "thanks" backs nothing.
    - **a change recorded in that turn about what the older note says** (`aboutChange`: in its area, naming
      its subject or sharing an id or two subject words). The seam (`setTurnChangeLookup`) returns the turn's
      changes from the feed, by run; until it's plugged in none are found, and a lookup that throws finds none.
  - **A person's call** (`isPersonNote`, a pinned note, or a rule: `isRuleNote`, "Rule:", "How we do it:",
    "Not for us:") is never replaced on a recorded change, and from an **agent's chat** only on a card, typed
    message or not. In tethr's own chats a typed message that backs it replaces it at once. A decision note
    ("X's call") is not a rule: the incident's plan figure is still replaced when the person types the new one.
  - Otherwise it is a card: kind `memory_change`, the tidy's card and apply path
    (`gating.approveMemoryChange` → `learn/study.ts applyNoteChange` → `applyReplaceChange`), with
    sensitivity **`destructive`** so an agent's auto-approve can never apply it. **Until it's approved it
    changes nothing**: the newer note is kept as an ordinary note, the older is not marked (only a different
    figure marks it, as any newer note would) and nothing is held in every turn. **Turned down** (or closed by
    a comment) (`refuseReplaceChange`): any mark the newer note put on the older clears, and a newer note saved
    for the card is retired (`ReplaceChange.newNote`); the chat that asked hears it (not after a comment). At
    most **3** of one saver's replacement cards wait at once (`REPLACEMENTS_WAITING_MAX`); past that the save
    is refused whole, in words. A card whose notes are gone closes `rejected` with the reason. The chat that
    asked gets a note when it's approved.
  - The older note is **retired, never deleted**: `replaced_by`, `replaced_by_note_id`, `replaced_at`,
    `replaced_reason` ("in a turn a person started in that chat; <why>", "a change was recorded in that
    turn", "its own newer note", "approved on a card"). The newer note takes the older one's area, **never its
    pin** (a pin is a person's choice about that note).
  - Patch and remove are unchanged: an agent changes or removes only its own notes (`mayChange`).
    `agentMemoryRefusal` (never called) was removed with its test; the rule is tested through the tool.
- **Conflict marks.** `flagConflicts(db, companyId, { area?, reason, figure?, subject?, since? })` (also on
  the service) marks shared active notes (never a person's own, phase 33) whose area doesn't differ, that
  mention `subject` or are about the same thing as what changed, and state a figure the change states
  differently (a shared note marks only shared notes and a personal note only that person's, in `flagOlder`
  and `sweepConflicts`; a personal note and a shared one never replace each other): `stale_since`, `stale_reason`
  (one screened line; text that reads like an instruction becomes "a recorded change"), `stale_note_id`
  (the newer note, when a save caused it). Every `add` and `patch` marks older notes the same way
  (`flagOlder`). A mark never edits text. It clears when the note is patched, replaced, retired or a
  person presses "Still right" (`confirm`, which also counts the note as saved again today), and when the
  newer note that caused it is removed or retired. `sweepConflicts` checks every note against the ones
  saved after it; **Sage's tidy runs it first** and sees the marks in its listing (the tidy rewrites or
  retires a marked note; a person's note is a card, as before). Nothing sweeps at boot.
- **Curation never moves the newer figure out** (`chooseCore`): a note that updates a loaded note
  (`stale_note_id` points at it) is loaded with it and held like a pinned one; if held notes alone don't
  fit, the older one leaves first. When the every-turn notes are full and the saving turn holds the
  evidence, a loaded note with the older figure is retired as replaced instead of both staying; without
  evidence both stay loaded and the older one is marked.
- **Memory page:** a marked note shows "May be out of date since …: why" with **Still right**
  (`PATCH /memory/notes/:id {current: true}`, people only); Retired shows "Replaced by … on …: why" and
  what the newer note says (`replacedWith` on `GET /memory/notes?where=retired`). Wording in
  `ui/src/lib/tethr-memory.ts`.
- **People-only routes** (`routes/tethr.ts`; `requirePerson(req, res, what)` now takes the words that
  finish "Only a person can …"). These only checked company access, which an agent's key passes:
  `PATCH agents/:id/profile` (an agent's own auto-approve), `PUT overseers`, `POST throttle`,
  `POST llm-mode`, `POST seed-memory`, `POST import`, `POST divisions`, `POST agents`,
  `POST org-changes/:id/revert`, `POST outputs/:id/revise`, `POST|DELETE fsdrive/mounts`,
  `POST notifications/:id/read` and `read-all`, `DELETE chats/:threadId`. No agent needed any of them
  (tethr's own agents run in the server, not through these routes). Not admin-only yet: roles come later.
- **For whoever wires the change feed:** call `setTurnChangeLookup((companyId, runId) => Promise<boolean>)`
  once at boot, and `flagConflicts(db, companyId, {...})` for every recorded change.
- Tests: `tethr-memory-truth.test.ts` (17: the text rules, dates and marks, curation, honest replies; the
  incident replayed with a stand-in Claude; an agent's near-duplicate; `replaces` at once and on a card,
  auto-approve can't apply it; a person's note; the change seam; conflict marks and Still right; both
  render paths in a real turn; an agent's patch and remove; the sweep), `tethr-route-guards.test.ts` (3),
  `tethr-study.test.ts` (the tidy sees a mark), UI `lib/tethr-memory.test.ts` (2). Security audit fixes
  (2026-11-13): `tethr-security-facts.test.ts` (13: card answers are the person's turn but no evidence; a
  person's call goes to a card from an agent's chat; change evidence only about the same thing; record_decision
  in typed words only, as the agent's record; an unapproved replacement changes nothing and a turned-down one
  undoes; the lower cap and the one-time heal; real outside actions in the feed and on the map as names only;
  screened titles and names). Memory-truth tests now type the change they replace on (the incident's "We cut the
  plan to two ad groups at $30 a day."), and a person's note is replaced at once only from tethr's own chat.
- **Card answers** (security audit C1): a tap on a question, a finished checklist and a card comment are sent
  with `kind: "card"` → source key **`chat-card`** (`TETHR_CARD_ANSWER_SOURCE`, packages/shared). They are the
  person's turn wherever that matters (`isTethrPersonTurn`, `person-turns.ts personTurnSql`: who is speaking,
  recaps, the index, the live map, the queued tray, restart recovery, retry, the brain it runs on) and never
  evidence (`person-turns.ts isTyped`). A new place that asks "did a person start this turn?" uses those two.

## People: who is calling, and what they may do (phase 31, 2026-11-12)

tethr used to ask only "is this a person or an agent". Now it knows which person is calling, checks on the
server what that person may do, records who did what, and tells the model who is speaking. Plan:
`tasks/enhancement-2026-11-12.md` (Finding 3, Phase 31). Migration **0103** (`tethr_route_runs.requested_by_member_id`,
nullable; hand-written, no drizzle snapshot). No core file changed. **A single-user local install behaves as
before: the implicit user is the admin.**
- **Who is calling** (`server/src/tethr/identity.ts`): `currentMember(req, db, companyId)` and `callerOf(...)`
  (a `Caller`: member, role, name; worked out once per request).
  - `local_trusted`: the company's first admin (`firstAdmin`); the caller is an admin even before setup made one.
  - Signed in (a session, a board API key, a cloud tenant): the active person whose `tethr_members.user_id` is
    core's user id. Core's read-only membership (`viewer`) caps anyone at reading. An instance admin is an admin.
    A sign-in with access and no person is "signed in, not on the team yet": role `viewer`.
  - **Linking a sign-in:** by an admin (`placeUser`, `unlinkUser`; `POST|DELETE /tethr/:c/people/:id/link`, or
    `POST /people` with `userId`), or by itself when the email **core holds** for that user (`authUsers.email`,
    never the request's, never a name) equals exactly one unlinked active or invited person's email **and core
    records it as verified** (`linkByEmail`; their status becomes active; audit A6: an instance admin may take its
    own seat unverified). **An admin's seat is never claimed by an email alone** unless the sign-in already runs
    the instance: an admin places another admin by hand.
  - `memberForUserId` names a stored user id (`"local-board"` is the first admin); `facts/who.ts personName` uses
    the same rule for the change feed.
- **Rights, in one small map** (`server/src/tethr/rights.ts`, pure): `RIGHTS` (`people`, `slackLink`,
  `integrations`, `setup`, `pause`, `memory`, `learning`, `team` = admin; `work` = admin or member), `can`,
  `refusalFor` ("Only an admin can change Integrations."), and:
  - `canChangeAgent`: an admin, or the person the agent answers to (`TeamAgent.owner.memberId`).
  - `canDecideCard` / `cardDeciders`: an admin always. Team, budget, skill and memory cards (and anything `org`):
    admin only. Money (`spend`): the agent's person only when the card says the amount was read and sits inside
    the connection's approved budget (`meta.spend.withinBudget`, written by the gate from `checkSpend`; unread,
    above budget, held, or no budget = admin). Outward (`public`, `external`, `destructive`, `medical`): the
    agent's person; tethr's own outward cards are an admin's (they run on the company's connectors). Anything
    else: the agent's person or whoever's message the card came from.
  - `canAnswer` (questions, checklists): an admin, the asking agent's person, or the person whose turn asked.
  - `canChangeMessage`: the sender or an admin (a queued message).
- **Enforced on the server.** `routes/tethr-people.ts`: `requireRight(req, res, db, companyId, right, what)`
  (agents get the old "Only a person can …", a person without the right gets "Only an admin can ….");
  no route lets an agent's key through any more (audit A7: `personHasRight` is gone; the internal Drive, run-now,
  digest, propose, fsdrive, backfill and `POST /route` ask `requireRight`). `server/src/tethr/card-rights.ts`
  gathers a card's facts (the agent's person from the roster, the sender from the run, the budget mark) and marks
  what the app reads: every output, question and checklist carries `decide: { can, waitingOn }` (`marker`), in the
  chat runs, `/outputs`, `/outputs/:id` and `/needs-you` (whose `count` is what waits on the caller; `total` is
  everything). **Every tethr route that changes state asks for a right**; what's left with only `requirePerson`
  are reads (goals, people, memory search, usage cost).
  - Admin only: people and their roles, Slack links, sign-in links; Integrations, the chat engine, the engine
    mode, Jev decision settings; all of setup (company, focus, steps, interview, rhythm, on its own, complete);
    the pause switch; memory tidy, retiring or removing a note, removing a skill, seeding; the learner's switch
    and settings; divisions, classic agents, org changes, overseers, specialists, import, Drive folders shown,
    mirror backfill, run-now, propose.
  - Any member (`work`): the chat (messages, side chats, stop, start over, attachments, dismissing a card, a
    chat's model), goals and measurements, the Inbox, lessons and studies, saving and rewording notes, the
    growth map, the Drive's files, notifications, idea feedback, rechecking connections, asking tethr to
    suggest agents. Goals stay any member's because the chat's `save_goal` already is.
  - An agent's settings and pausing: `canChangeAgent`; its person can't change who it answers to or a
    connection's approved budget, and can't let it do more (new tools, a wider mode, kinds on their own, a bigger
    budget, more runs: audit A3); those are an admin's. A cap the sheet sends back unchanged is not a budget
    change (SF.10).
  - Writing in a chat closes only the open questions the writer may answer (`cardRights.answerable`).
- **Who did it is recorded:** a decision keeps `meta.decidedBy { memberId, name, at }` (stamped before anything
  is applied, `gating.stampDecider`) and `byMemberId`/`byName` in its activity entry; `reviewer` stays the user id
  (or "<name> (Slack)"). Answers keep `byMemberId`/`byName`. Activity entries for people, Integrations, setup,
  decisions, memory and learning carry `actedBy(caller)`. The change feed names the person. The pause switch
  says who flipped it.
- **tethr knows who is speaking.** A person's turn is stored with `requested_by_member_id` (the app's caller, or
  the Slack sender; `SendInput.fromMemberId`, else worked out from `requestedByUserId`) and its prompt opens with
  `fromLine` ("[From Alec Rivera, COO / Operations] …"): the team list's name, one line, letters and plain
  punctuation only, dropped if it reads as an instruction. System turns keep "[From Tethr, not the user]". The
  finished run's `run_meta.from` keeps `{ memberId, name }`. The explanation is a bullet in "Talking with the
  team" (CLAUDE.md v12, whose example is "[From <name>, <title>]": tethr's own text names no real person, carries
  no one company's figures and no dated decisions): only the first bracket line counts. The company text no
  longer says "You're talking with <admin>". **`persona.ts` was not touched** (changing it resets every session).
  A fresh session's recap (`runner.ts legacyContext`) labels each earlier message by its sender (`speakerName`:
  the team list's name, screened like `fromLine`, else "someone on the team"), tethr's own system turns as
  "tethr's own note", and the answers as "tethr" (in an agent's chat, the agent's tag), never "Them"/"You".
- **Slack** (`slack-chat.ts`, `slack.ts`): any active person whose Slack account is linked drives the chat, and
  the turn runs as them (`chatBrainAsker` → `slackMember`). A Slack account nobody has is linked by itself only
  when Slack says its email is exactly one person's (`slackUserEmail`, needs `users:read.email`;
  `linkSlackByEmail`), never an admin's seat: that stays the admin-confirmed "That's me" flow, which now links
  the admin who taps it. Only a full member of tethr's own workspace links (`fullMemberEmail`: no guests, bots or
  Slack Connect; audit A8), and a read-only sign-in can't act from Slack. Approving from Slack asks the same
  rights (`cardRights.decideViews`, capped by `whoIsMember`), by the card's code (A5); the overseer
  roster and `TETHR_SLACK_APPROVER_IDS` still name approvers an admin vouched for. "pause" / "resume" in Slack
  need an admin (a linked admin, or someone on those lists).
- **The app** (`ui/src/lib/tethr-rights.ts`, `components/tethr/useMe.ts`, `IfRight.tsx`): `GET /tethr/:c/me`
  (member, role, rights; never a sign-in's id, which `/setup` and `/people` no longer send either:
  `signInLinked` instead). A card that isn't yours shows "Waiting on <name>" where its buttons were
  (`WaitingOn` in `chat/decision-cards.tsx`; checklists too); decided cards and the Queue record name the
  decider (`decidedLine(output, viewerMemberId)`, `deciderWords`). Needs you lists what waits on someone else
  in its own last group (`splitNeedsYou`); its count is yours. Integrations and an agent's settings sheet
  are a disabled `fieldset` with a line saying who can change them (for a member, the agent settings sheet shows
  the widening controls as admin-only, and its budget and runs a day can be lowered, not raised; the route
  refuses the same: `WiderThanAdminSet` in `routes/tethr-team.ts`); "Add someone" and Edit show to admins; the
  person sheet has the role toggle, whether a sign-in is linked, and Unlink; admins see "Signed in, not on the
  team yet" on the Team page (`team/unplaced-sign-ins.tsx`: link to someone, or add them). Setup points only
  admins at itself.
- **Keep true:** never link a sign-in or a Slack account by a display name; never read the linking email from
  the request; a new route that changes state asks `requireRight`; a new card kind is classified in
  `cardDeciders` (unknown kinds fall to "the agent's person or whoever asked", so a kind that changes the team
  or spends must be added to `ADMIN_CARD_KINDS`, and one only the agent's person decides to
  `AGENT_PERSON_CARD_KINDS`, like `team_task`).
- **Security re-review, 2026-11-15 (R2, R7):** someone who may not change an agent gets nothing applied at once
  by `update_agent`, Automatic or not (an admin's card); the memory tool changes a person's call (their note, a
  pinned note, a rule) at once only for an admin speaker, its saver or the person it's about
  (`notes.ts mayChangeAtOnce`), else a `memory_change` card, and a typed message backs replacing one only when
  an admin or its saver typed it (`TurnEvidence.typedBy`).
- **Not in this phase** (built in Phase 33, next section: own chats, connections with an owner): the
  chat's own tools still act for whoever is speaking (a member can ask tethr to save a goal or remove a note).
- Tests: `tethr-identity.test.ts` (33: the rights map as a table, `fromLine`, both modes, email linking, the
  admin seat, every guarded group as admin / member / viewer / not on the team / agent, people and roles,
  Integrations and the pause switch, agent settings, cards and budgets, questions and checklists, who is
  speaking in the app and from Slack, Slack linking, Slack approvals and pause, queued messages); UI
  `lib/tethr-rights.test.ts`, `chat/decision-cards.test.tsx` (+5), `lib/tethr-cards.test.ts`,
  `team/unplaced-sign-ins.test.ts`.

## Your own chat, and connections with an owner (phase 33, 2026-11-13)

Every chat used to be the whole company's (one main chat, side chats with no owner, any chat readable by its
id), notifications had one read state, Needs you was everyone's list, and every connector was whatever one
person's Claude account had connected. Now each person has their own space and reaches only the connections
they or the company own. Plan: `tasks/enhancement-2026-11-12.md` (Findings 3 and 4, Phase 33); DECISIONS
33.1-33.18. Migration **0107** (`tethr_notifications.recipient_member_id` + `for_admins`,
`tethr_notification_reads`, `tethr_memory_notes.member_id`; hand-written, no drizzle snapshot). No core file
changed. **A single-user install behaves as before: the same chats with their history, the same
notifications, the same connections.** Nothing was run against a real Claude account, Slack or Stripe.
- **Whose chat it is** (`server/src/tethr/own-chats.ts`; `chatAccess(world, who, threadId)` is pure and is the
  only thing that decides):
  - **Main chats.** The first admin keeps the company's original chat (thread id = company id) with its
    history; everyone else's is `stableThreadId("member:<id>", companyId)` (`mainThreadOf`). Only its person
    opens it: **an admin gets no key to another person's own chat.** A used main chat is recorded
    (`chats.ts mains`) so it stays its person's.
  - **Side chats** record who opened them (`SideChat.ownerMemberId`) and are theirs alone unless they share
    them (`shared`): then the team reads and writes, and only the owner starts over, removes, shares or picks
    the model. One from before owners (no owner) is the first admin's. A removed one keeps whose it was
    (`removedChats`), and a thread with no record is its first sender's, else the first admin's.
  - **An agent's chat**: the person it answers to, and admins. **tethr's own chats** (Operations, Ideas):
    admins.
  - An admin with no row on the team stands in for the first admin (a single-user install before setup; the
    sign-in that runs the instance). A sign-in with no place on the team has no chat (`mainThreadId: null`).
- **Every chat route asks** (`routes/tethr-chat-access.ts requireChat(res, companyId, caller, threadId, "read"
  | "write" | "manage")`, plain refusals from `chatRefusal`): listing (`GET /chats` is the caller's own main
  chat and the side chats they may open), reading turns, sending, attaching (`?thread=`), stopping, starting
  over, removing, sharing (`PUT /chats/:threadId/share`), the chat's model, dismissing a card, retry and
  resend, `POST /route`, and `GET /route-runs` (+ `/:id`: 404 for a chat that isn't theirs). An agent's key
  reads no chat. **A waiting message is changed only by its sender** (`rights.ts canChangeMessage`;
  `canRunAgain` keeps the limit card's retry for an admin).
- **Where company things land.** `chats.mainThreadId(companyId)` is still the first admin's chat: ideas,
  check-ins, the daily review, lessons, the Inbox and the goals interview stay there. An agent's report, its
  joined card and its note go to the main chat of the person it answers to (`team-report.ts personsMainChat`;
  the first admin's when nobody is named); check-ins cover only the reports that landed in the first admin's
  chat. "Suggest agents" and explore run in the asker's own chat.
- **Cards** follow phase 31's rights, not the chat. `card-visibility.ts` decides who sees one: an admin all,
  anyone else the ones they may decide or whose chat they may open, plus work that came from no chat
  (`GET /outputs`, `/outputs/:id`, the agent page). A turn tethr starts in a person's own chat is put to that
  chat's owner (`card-rights.ts putTo`).
- **Past conversations** (`hermes/recall-scope.ts`): a person's own chats are indexed under
  `tethr-person-<id>` (`indexer.ts personSource`); the first admin's and tethr's own stay under `tethr`.
  `recall` and the Memory page's search read only the sources of chats the person may open; a team of one
  reads everything, as before.
- **Notifications** (`notify.ts`): `send({ ..., to })` with **`to: { memberId?, admins? }`** (`NotifyTo`).
  Nothing said = everyone; **`to: { admins: true }` = the admins only**; a notification whose link is
  `/queue/<id>` goes by itself to whoever may decide that card and the admins. `list(companyId, viewer)`,
  `markRead`, `markAllRead` take a `BellViewer` and each person has their own read state
  (`tethr_notification_reads`); the row's `read_at` is the one user's on an install that named nobody. An
  agent's key reads only what is for everyone. Senders that say: reports (the agent's person), questions (who
  it is put to + admins), ideas (the first admin), limits, a lost store and an unknown Slack sender (admins).
- **Needs you** (`GET /needs-you`, people only): the caller's own list; `?scope=everyone` for an admin.
  `count` is always what is theirs, `total` everything. Each card and question carries `yours` beside phase
  31's `decide` (`rights.ts isYours`: a member's is what they may decide; an admin's is what is put to them
  by name or to the admins as a group). A chat the viewer can't open is named by whose it is, never its title.
- **People notes that are personal** (`memory/notes.ts`, `tethr_memory_notes.member_id`): such a note is
  never in the always-loaded set (`curate` leaves it out, `pin` refuses), is found by nobody else
  (`NoteView`: the default sees shared notes only; `search`, `list`, `find`, `counts` take a view), and comes
  with its person's own turns in tethr's chats as "About the person writing" (`personalFor`, runner). The
  `memory` tool takes `personal: true` (target people, in a person's own turn). Memory page: listed to them
  and admins (`about`), edited or retired by them or an admin, and an admin's "is about" control
  (`PATCH /memory/notes/:id { aboutMemberId }`, `setMember`). Existing notes are never moved by tethr.
- **Connections have an owner** (`server/src/tethr/connections/`):
  - `labels.ts` is the one mapping of a label to its servers (`labelOfServer`, `serversOfLabel`,
    `providerOfServer`: `tethr` | `company` | `login`); `policy.ts parseMcpTool`, `denyRulesFor`,
    `agentDenyRules` and discovery all use it.
  - tethr's own tools and company entries are the company's. Every other connector comes from the login the
    turn runs on, so it is that login's person's (`logins.ts loginOwner`; this computer's login is the first
    admin's). Seen per login (`loans.ts noteSeenOnLogin`, store `tethr-connection-owners.json`, in the reset
    list).
  - **The gate checks the person** (`owners.ts connectionRefusal`, called by the hook handler and the tools
    endpoint; the hook token carries `job` and `brain`): a personal connection runs only in a turn that is
    its owner's (their message, or a turn tethr started in their own chat; tethr's own chats count as the
    first admin's) on its owner's login. Else: "Gmail here is Alec's; only Alec's own chats can use it." A
    check that fails denies. **A team of one is never refused.**
  - **Loans**: an agent uses a personal connection only when that login's person lent it by name
    (`PUT /tethr/:c/connections/:label/loans { agentTag, lent, loginId? }`, the owner only; `loans.ts
    setLoan`). The person who makes an agent, approves its card or changes its tools lends their own among
    them, **only when the agent answers to them** (`owners.ts lendOnGrant`, from `team.ts`; R3). An agent
    borrows from one login and runs there (`brains.ts companyBrain`, "stays on <login>"). Loans show in
    `GET /team/:tag/settings` (`loans`), on Integrations and in the change feed (not on a team of one).
  - **Implied loans**: at boot, once per company (`healImpliedLoans`), an install whose team is exactly one
    person, its admin, records the Mac login's connectors its existing agents already use (R8: never because
    there is one admin among members). Nothing is lent to an agent made later.
  - **Security re-review, 2026-11-15 (R1-R9; DECISIONS SP.1-SP.9; `tethr-security-people.test.ts`). Keep true:**
    - A loan is to an agent (by id) **for the person it answers to when lent** (`LoanFor`); another person or
      another agent under the tag gets nothing until the lender lends again. A tool taken away or a rename
      drops it (`dropLoans`).
    - An agent uses a lent connection only for work its **lender or the loan's person asked for**: a task tethr
      handed it records its asker (`recordTaskAsk`, with a print of assignee, title and brief: an edited or
      reassigned task, or one made on core's Issues page, gets nothing), a person's message in its chat is that
      person's ask, an admin's ask doesn't count. Its schedule (running the brief tethr set) and follow-ups
      tethr starts in its chat count as its own.
    - `assign_task` from someone who may not change the agent is a **`team_task`** card its person decides
      (`rights.ts AGENT_PERSON_CARD_KINDS`, never the asker's, never auto-approved).
    - A card answered in a chat the caller doesn't own is a turn tethr starts there (`own-chats.ts ownsChat`,
      `answeredByText`); personal notes load only in the sender's own unshared chat (`privateTo`).
    - An agent's answer never goes on a core issue in full (`chatTaskComment` + a link; roll-ups read
      `run_meta.taskIssueId`); core run text goes only to who may read that run's chat.
    - A login's person is named once by an admin (`namedAt`), then moves only with its own person's yes; this
      Mac's login (`firstOwner`) and the company's original chat (`originalOwnerId`) are pinned to the first
      admin on first look.
    - A lighter model on a retry changes the chat's model only for its owner or an admin (`SendInput.model`
      runs it once otherwise).
  - A card that would act through a person's connection carries `meta.connectionOwnerMemberId`, and that
    person may decide it when it is tethr's own card.
- **Company connections** (`connections/company.ts`): remote MCP servers tethr adds to a turn's MCP config
  itself, each on only while its key is set. One entry: Stripe (`company_stripe`, `https://mcp.stripe.com`,
  bearer `STRIPE_AGENT_KEY`, label "Stripe"). The key is only in the per-turn MCP config (mode 0600, removed
  after the turn; `tools-bridge.ts buildTurnMcpConfig`), never in the model's environment (`STRIPE_` is
  blanked) or prompt. Not for a sealed room or a private turn, not for an agent without the label, not when
  the label is Off. It gets the label's mode and rules, plus its own tool names (`policy.ts
  COMPANY_SERVER_RULES`: looking up reads, a change follows Spending). **Company work is denied a person's
  connector of that label** (a deny rule and the gate). With the key unset nothing changes.
- **Slack** (`slack-chat.ts`): a DM is the sender's own main chat; a channel thread is a side chat owned by
  whoever mentioned tethr, and someone else in the same thread gets their own. "approve 4821" / "reject 4821"
  decide the card with that code if the sender may; a bare word lists the codes of their own chat's cards.
- **The live map** (`activity/feed.ts seenBy`): an admin sees the whole team; anyone else their own agents and
  what happened in chats they may open (`GET /activity` passes the caller; `GET /team` adds `chatOpen`).
- **UI:** the drawer lists your chats (`chat/side-chat-row.tsx`: whose it is, a share toggle, remove) and only
  the agents whose chats you may open; a chat that isn't yours says so and points to Needs you. Needs you has
  Yours / Everyone for admins. Integrations: "whose connections" (`settings/ConnectionsCard.tsx`: Company,
  Yours with **Lend to**, and for admins what each person has connected, by name only), and the connectors
  list in those groups. The agent settings sheet shows what was lent to it. The Memory page shows who a note
  is about (`memory/note-about.tsx`). Wording `lib/tethr-own-chats.ts`.
- **Keep true:** a new chat route asks `requireChat`; a new card kind made in a chat needs no extra work to
  stay private (`card-visibility.ts` goes by `meta.threadId` or its run), but a route that returns card text
  must pass it through `visibleTo`; a new notification says who it is for; a new tethr-server tool is the
  company's, a new company entry goes in `COMPANY_ENTRIES` with its key's name matching `isSecretName`;
  never give a personal note to a turn that isn't its person's.
- **Not built:** a member setting the mode of their own connections (modes stay per label, an admin's);
  private uploads (a file follows its chat at the upload route, but lands in the shared folder every
  member's Drive shows); Sage's digest still reads people's messages from every chat (masked, as before);
  the first admin's old turns stay searchable only by the first admin.
- Tests: `tethr-own-chats.test.ts` (18: the access table; own main chats and the first admin's history;
  every chat route refused by id, admins included; sharing; agents' and tethr's own chats; reports and joined
  cards; notifications' recipients and read state; Needs you and card visibility; personal notes; the
  activity filter; Slack), `tethr-connection-owners.test.ts` (9: the label mapping; the Stripe entry's config
  and key; a team of one; the right person on the right login; loans and the implied loan; per-login
  discovery; the connection owner's card; company work kept off a person's Stripe). UI:
  `lib/tethr-own-chats.test.ts` (4), `chat/side-chat-row.test.tsx` (4), `settings/ConnectionsCard.test.tsx`
  (4), `memory/note-about.test.ts` (1). Older suites changed with it: `tethr-identity` (members now write in
  their own chats; a waiting message is its sender's alone; Needs you is the caller's own), `tethr-brains`
  (one chat made its owner's), `tethr-activity` (the viewer filter, and the loan in the feed).

## Security audit fixes (2026-11-13): rights on every path, invariants to keep

Findings A1-A8, C6, Q2, Q8, SF.10 (DECISIONS "Security audit fixes, 2026-11-13 (rights and routes)"). A
single-user install behaves as before. Tests: `tethr-security-rights.test.ts` (13), `tethr-route-guards.test.ts`.
- **A decision is applied only for someone who may decide it, whatever the door.** The boot repair
  (`boot.ts healInboxApprovedOutputs`) applies a core-approved card in the name of the person behind the core
  row, by `cardRights.decideViews(..., { deciding: true })`; anyone else's row goes back to pending. A new path
  that applies a card must ask the same.
- **Money its agent's person approves is re-checked** (`spend/approved.ts`): `checkSpend` counts approved,
  unused cards (`grants.ts committedByApprovals`); approving checks the budget again; using the approval checks
  it again (`approvalPastBudget`) and sends a card past the budget back to an admin (`reopenForAdmin`).
- **tethr's tools act for whoever is speaking** (`identity.ts speakerOfTurn`: the person whose own message
  started the turn; nobody for a turn tethr started; a team of admins speaks as an admin). A change a route
  keeps for an admin applies at once only with an admin speaking, else it is an admin's card: who an agent
  answers to, which connections it owns (`meta.owns` on a `team_change`, applied by `approveTeamCard`), new
  tools, a new agent's named person under Automatic. Someone who may not change an agent gets nothing done at
  once for them. A new tethr tool that applies something at once must check the speaker the same way.
- **Slack replies name their card** (`slack-codes.ts`): every approval prompt shows a 4-digit code; a bare word
  decides nothing in the chat path and never a team or money card in a classic thread. Rights are capped by
  `whoIsMember` (core's read-only membership), and no rights answer is a no.
- **Never send a sign-in id or someone else's contact to the app.** `/setup` and `/people` give emails, Slack IDs
  and the Slack claim to admins only; runs drop `requestedByUserId`; cards and approvals show reviewers only as
  `shownReviewer` allows; `/audit` is people-only and names people (`auditView`).
- **The feed never guesses a name** (`facts/who.ts personName`): pass the caller's name when the caller has one.
- **An agent's held tasks** change one at a time on the list as it is then (`team.holdTask`, `releaseHeld`).
- **Not changed:** an agent's own mode may still go past the company's mode for the connector (decision 69);
  the review's cap was not applied. Left to the memory/feed builder: `set_budget` lowering a budget at once for
  any speaker (fact-tools.ts).

## Security audit fixes (2026-11-18): the 2026-11-11 report's open items, invariants to keep

M2, M5, M7, M8, M9 and several lows (DECISIONS "Security audit fixes, 2026-11-18"; tests
`tethr-security-open.test.ts`). No migration, no core file.
- **What a call spends** (`spend/amount.ts amountOfCall`): Mercury in dollars (+$15 for an international wire),
  Stripe in cents from top-level amounts only (a refund with no amount, another currency or nested line items
  can't be counted), else the generic reader, which adds up every amount and never reads notes, labels or
  metadata. Anything it can't count is null, and null asks. A new connection that moves money gets its own reader.
- **One spending decision at a time per connection** (`spend/guard.ts withSpendLock`): the hook's check through
  its record, and the tools endpoint's check, run and record. A new path that checks the cap must take it. An
  automatic spend whose record can't be written doesn't run.
- **Shared places after private data** (`policy.ts sharedPlaceOf`, `Classified.sharedPlace`): a Slack channel,
  a Drive file put in a folder or copied, an event on a calendar that isn't the primary one, a spreadsheet
  write. Once the chat is tainted, `decide` treats it as public, under that connector's Outside people setting.
  A new connector whose writes land where others see them gets a rule there and joins `SHARED_PLACE_CONNECTORS`.
- **Standing text** (`screen.ts injectionReason`) also refuses an image to load, an address with a blank or
  placeholder value, and an order to send things to an address; it runs on both memory stores for notes and
  skills. `skill_view` says where a skill came from.
- **The Command Center** accepts a POST only as application/json from its own origin.
- **File-only settings** (`env-file.ts fileOnlyKey`): what decides which programs run is never set from the
  Environment page. **The web lookup fails closed. Deciding a card is serialized per card** (`gating.ts
  decideOutput`): nothing inside a decision may decide the same card again. **The wipe** takes only
  `backup.ts recentDatabaseBackup`. **The terminal client** cleans every answer (`cleanAnswer`).
- Still open: symlinks followed outside a folder, alias fields on approval cards, the keyword medical gate.

## PostHog stops asking, and tethr gets its own Claude sign-in (phase 36, 2026-12-01)

Mark: "I keep getting prompts to connect posthog... over and over again", and "start the transition to allow
for my team account to be the main LLM engine instead of my personal... make sure it doesnt affect my work".
Plan and findings: `tasks/phase-36.md`; DECISIONS 36P.1 to 36.1. No migration, no core file.
- **Why PostHog kept asking:** claude.ai had no PostHog on this Mac's login; the PostHog that worked was the server
  added to Claude Code itself (`posthog`, `https://mcp.posthog.com/mcp`), which tethr denied to every turn; tethr
  counted PostHog as connected whenever its mode wasn't Off; with three people on the team the loan rules refused
  sub-agents work their lead handed them; and every cause made the same per-agent "connect it" card.
- **The Claude Code `posthog` server is the PostHog connection** (`CLAUDE_CODE_CONNECTOR_SERVERS` in
  `packages/shared/src/tethr-activity.ts`, the only list of Claude Code servers tethr trusts; mapped in
  `connections/labels.ts`: `labelOfServer`, `serversOfLabel`, `loginServersOfLabel`, `isLoginConnectorServer`,
  `labelOfStartupServer`). Class, PostHog's `exec` rules, taint, discovery, the feed and the map treat
  `mcp__posthog__*` like the claude.ai connector; Off and an agent without PostHog deny both servers.
- **What loaded, from the CLI's startup line** (`events.ts connectorsAtStartup`: the init event's `mcp_servers`):
  noted for the running turn (`connections/loaded.ts`) and recorded per login at turn end in
  `tethr-connection-owners.json` `loaded` (connected / needs_auth / failed / missing; names and states only;
  `loadedOnLogin`). The Connections section of CLAUDE.md says when a connector didn't load at the last turn.
- **need_connection says the real cause** (`team.ts NeedCause`, `team-needs.ts`): didn't load on the turn's login →
  ONE card per connection and login, other agents join it quietly, and it closes by itself (releasing held work)
  when a later turn there finds it loaded; loaded but blocked (`ConnectionBlock`: not lent, lent for another
  person, asked by someone else) → a card that says whose it is and who can lend it on Integrations; not one of the
  agent's tools → the access card. "Carry on without it" on a shared card settles only the agents the answerer may
  change. **A lead's sub-task is asked by whoever asked the lead** (`askerOfAgentTurn`).
- **tethr's own sign-in** (`assistant/own-folder.ts`, `mcp-list.ts`, `routes/tethr-own-folder.ts`, UI
  `settings/OwnFolderSection.tsx`, `lib/tethr-own-folder.ts`): "This computer's login" can get a Claude folder of its
  own, `<logins>/claude-tethr` (mode 700, skills linked), signed in separately (a separate `CLAUDE_CONFIG_DIR` keeps
  its own keychain entry, so `~/.claude` is untouched). Steps on Integrations → Logins and usage: make it, the
  sign-in command (pick the Team organization in the browser), Check (org and plan), Check connectors (`claude mcp
  list` for both folders side by side, no model call, in the background), Switch / Switch back. **Switched on, this
  computer's login IS the folder** (`macLogin.configDir`), so turns, usage readings, checks, the health check and
  the classic engine's Claude Code backend all use it, and agents, loans, teammates' chats, schedules and Sage move
  together; owner, loans and "set up" are untouched. A switch starts that login's saved sessions over (recap), clears
  its holds, forgets what loaded there, and writes one change-feed row and activity entry (organization and plan,
  never an email). Routes need the `integrations` right or this login's person; agents 403.
- **Keep true:** only listed Claude Code servers count as connections; startup states are names only; a not-loaded
  need is met only by a later turn's "connected" on that login or a person; a blocked need stays confirmFirst; while
  the own folder is on, nothing tethr runs on this computer's login uses the default folder (a new place that starts
  `claude` for a login takes that login's `configDir`); a switch never changes the owner, loans or "set up".
- Mark's steps: MANUAL-STEPS **C6s** (the Team sign-in) and **C6t** (clear the old PostHog cards, lend PostHog to
  @error-reports).
- **Not verified:** no real sign-in of the folder, no `claude mcp list` against a signed-in folder, no real turn in
  it; the startup line's shape is from a real run log (May) and the CLI binary's strings, not a live tethr turn.
- Tests: `tethr-connection-truth.test.ts` (15), `tethr-own-folder.test.ts` (15); UI `lib/tethr-cards.test.ts` (+3),
  `lib/tethr-own-folder.test.ts` (5), `settings/OwnFolderSection.test.tsx` (7).

## Six UI notes: cards that fold, agents that say when they run, level-ups, a lighter sidebar (2026-11-10)

Mark's notes after using the chat with his first agents. Verified on a throwaway (tethr-verify) in Night,
Day and phone; nothing run on his instance.
- **Cards fold and dismiss** (`chat/card-shell.tsx` `CardShell`): an agent's report card (or "updates from
  your team" group) and a "joined" card have a fold chevron and an X. Folding is per device (localStorage
  `tethr.chat.collapsed.<company>`, keyed by the card's newest run, so a report joining a folded group opens
  it again); the folded line says what it is and "N waiting on you". **Dismissing is server-side**
  (`chats.ts` `dismissedCards` / `setCardDismissed`, in tethr-chats.json, newest 500): `POST
  /tethr/:c/chats/cards/:runId/dismiss {dismissed}` (people only, `CARD_SOURCES` runs only, exported from
  runner.ts), and the runs route marks `dismissed`. A card dismissed this page-load shows "Dismissed: … · Undo";
  otherwise the chat leaves it out (`hiddenCard`). What the card asked for still waits in Needs you.
- **Agents say when they run** (Mark: "I don't know if it's running daily, hourly or what's happening"):
  - A **"joined the team" card** in the main chat whenever an agent is created (approval or Automatic):
    `team-report.ts postJoinedCard`, sourceKey `tethr-agent-joined` (a `CARD_SOURCES` entry, never replayed as
    conversation), text from `team-spec.ts joinedText` (when it runs and when next, what happens first, where
    reports land; then what it does and its limits). UI `JoinedCard` in `chat/team-updates.tsx`.
  - `teamService.nextRunAt` reads the routine trigger; the roster's `schedule` carries `short`
    (`scheduleShort`: "Mondays 9:00 am") and `nextRunAt`. Report headers show the cadence
    (`lib/tethr-cards.ts cadenceWords`), the drawer says "Runs Mondays 9:00 am", About adds "Next run".
  - The New agent approval card shows "Runs … First, right after you approve: …" without opening Details.
- **tethr's icon:** the chats drawer's tethr row has the nebula in the same 28px frame as each agent; the app
  sidebar draws it for the agent with `adapterConfig.agentTag === "@tethr"` (`isTethrAgent`; its stored icon
  is `target`, the same as Paid Ads).
- **Needs you page** is one centred column (`max-w-4xl`); cards there fill it via `--tethr-card-max:none`
  (decision and checklist cards use `max-w-[var(--tethr-card-max,42rem)]`, so the chat keeps 42rem).
- **Level-ups** (`growth-map/levels.ts`): every 5 minutes (`startLevelWatch` from boot, never under tests) the
  map is compared with `announced` unlocks in the map store; a new one is a bell notification of kind
  **`level`** ("Search (SEO) leveled up: Informed", links to the area). The first check records a baseline;
  hidden areas and re-earned unlocks stay quiet. The sidebar's Skills item says "level up" while one is
  unread (`components/tethr/SkillsNavItem.tsx`); opening Skills reads them (`useLevelUpsSeen`).
- **Sidebar:** no Work section. Goals, All tasks (Issues) and Schedules (Routines) are links at the top of
  Growth; Projects shows only once a company has one. Core edits logged in DECISIONS.md. (Regrouped again
  2026-11-11, see "The sidebar, regrouped".)
- Tests: `tethr-team` (+2: schedule words, joined card on approval and Automatic, next run), `tethr-growth-map`
  (+3 level-ups), `tethr-chats` (+1 dismiss), UI `tethr-cards` (+3), `tethr-team`, `tethr-agent-tree` (+1).

## The growth map: a galaxy of growth areas (phase 26.9, 2026-11-09)

Mark: "a growth map… like a galaxy solar star style system… RPG games… skills and improvement. I
want it to improve with a visual understanding." Plan: `tasks/phase-26.md` 26.9; DECISIONS 44-47.
- **Twelve areas** (`server/src/tethr/growth-map/areas.ts`, the same for every company): Positioning,
  Content & social, Search (SEO), AI search (GEO), Paid ads, Measurement on one spiral arm; Customer
  voice, Conversion, Pricing & offers, Retention, Email & lifecycle, Partnerships on the other. Each
  names its playbooks (skills in `~/.claude/skills`, `TETHR_SKILLS_DIR` in tests; only installed ones
  are listed), its data sources, what tethr can't see yet, and links only to its neighbours.
- **Six unlocks per area, from evidence only** (`map.ts` `computeGrowthMap`, pure; `evidence.ts`
  gathers): Mapped (an audit with a score), Equipped (any of its sources connected: a claude.ai
  connector counts once tethr has SEEN it on a real turn, `discovered`; Google Ads by its settings;
  "website" = a non-freemail domain in Integrations' inside addresses; "profile" = setup's "what the
  company sells"), Informed (3+ notes or skills placed there), Aimed (a linked goal metric), Staffed
  (an unpaused agent placed there, or the Friday scorecard switched on for Measurement), Proven (a
  placed metric that has moved off its baseline and was on track or at target, by the scorecard's
  rule, at EACH of its last 2 measurements; or the latest audit 10+ points above the first, with the
  two at least 7 days apart). Level = unlocks (Unexplored … Mastered); company level = sum over
  visible areas (max 72, less when areas are hidden). Nobody can set a level; it drops with the
  evidence.
- **Placement:** a note's area is in memory provenance (`Provenance.area`; a patch with no area keeps
  the old note's, note by note: Hermes reports each patch's before and after), a skill's in the map
  store (`skillAreas`). A metric or agent linked by `map_area` belongs to ONE area (`linkToArea`
  unlinks it everywhere else, so one number or agent can't lift every area); anything else goes
  through `sort.ts` keyword rules, where a tie places nothing.
  Metrics are sorted by name + goal, never their method.
- **Store** `growth-map/store.ts` → instance-dir `tethr-growth-map.json` (`TETHR_GROWTH_MAP_FILE`):
  audits per area (20 kept), linked metric ids and agent tags, the week's focus (shown 8 days),
  hidden areas, skill areas. In the reset's store list. No database change.
- **Tools** (`assistant/map-tools.ts`, on the tethr server): `growth_map` (read; one area in full with
  `area`) and `map_area` (draft, no card): score 0-100 + summary (both or neither), up to 5 next
  steps, `file` that must exist in files/, `metric_ids`/`agent_tags` (each list replaces; validated),
  `focus` (not on a hidden area). **An agent may only record audits, and only for the area it's
  placed in**; links and focus are tethr's own chats only. The score must be a JSON integer.
  Summary, steps and focus reason pass the health screen and the injection check. A private turn can read but not write (endpoint: reads only). `memory` and
  `skill_save` take an optional `area`.
- **Every turn:** CLAUDE.md v5 has "## Growth map" (`text.ts growthMapContextText`): one computed line
  per area (level, next unlock, playbooks, FOCUS), never saved text. The Monday plan playbook
  (rhythm.ts) calls growth_map and sets the focus with map_area.
- **Routes** `routes/tethr-growth-map.ts`: `GET /tethr/:c/growth-map` (audits carry `panelPath` for
  the side panel), `POST /growth-map/:area/explore` (people only: a system turn in the main chat,
  `exploreBrief`, first line "Explore <Area> on the growth map…"), `POST /growth-map/:area/hidden`.
- **UI** `/growth-map`: since 2026-11-11 the **Skills page** (`TethrSkills.tsx`, see "The sidebar, regrouped;
  the growth map is the Skills page"). The galaxy (`TethrGrowthMap.tsx`, `map/*`, `lib/tethr-growth-map.ts`,
  `.tethr-galaxy*` styles) was removed: Mark found it "an overwhelming bunch of dots". The page is keyed by
  company, so switching company starts "what's new" over.
- Tests: `tethr-growth-map.test.ts` (server, 32).
- **Independent review (2026-11-09)** found 5 defects in the first version, all fixed above: a flat
  number earned Proven, one metric or agent linked in every area lifted them all, two back-to-back
  audits proved an area, what's new carried over between companies, and a mixed patch dropped a
  note's area.

## Hermes is tethr's memory, on the subscription (phase 25, 2026-11-09)

Mark: "I want to use tethr as our main thing but you can use hermes as the memory layer. We need to
utilize it but stick with the subscription style not API for now." Plan: `tasks/phase-25.md`; spike:
`tasks/phase-25-0-spike.md`; DECISIONS 35-38.
- **Who does what.** Hermes stores tethr's notes, keeps every chat turn searchable and holds the
  skills tethr learns. Claude Code on the subscription does all the thinking. **tethr never runs a
  Hermes turn, so Hermes never calls a model.**
- **Never break these** (`tethr-hermes.test.ts` checks them):
  - The helper (`hermes/helper.ts`) calls only Hermes's data functions (`HELPER_OPS`): never an
    agent, chat, cron, ACP or the curator's consolidation.
  - It runs with no keys in its environment (`hermesEnv`).
  - tethr's profile stays locked down (`PROFILE_CONFIG`; `lockdownGaps` shows on the card).
  - Never point tethr at Mark's default Hermes profile.
- **The bridge** (`server/src/tethr/hermes/bridge.ts`) is the only code that talks to Hermes. It
  finds it through `hermes --print-runtime-command`, then runs the helper as `<hermes python> -I`
  with `HERMES_HOME` = the profile.
  - The profile is per company, `~/.hermes/profiles/tethr-<prefix>`. tethr writes the folder and
    config itself, never with `hermes profile create`, which can seed a model.
  - Every tethr instance on a Mac shares one Hermes. An instance other than `default` carries its
    id in the name (`profileNameFor`), and a company never adopts a profile folder it didn't make
    (`freeProfileName`: a wiped company's profile stays on disk, the new one gets `-2`).
  - Session writes go through Hermes's gateway (its only DB writer); one auto-starts and idles out.
  - A gateway already running when the profile is made "parks" it until it rescans. Switching
    memory on sends Hermes's `rescan-profiles` (helper op `gateway.rescan`, what `hermes profile
    create` does), and an import that hits `profile_parked` rescans once and retries. Found on
    Mark's Mac, whose gateway ran alone with one profile.
  - Tests use Hermes only with `TETHR_HERMES_TEST_ROOT`, a throwaway data root.
- **Entries** (`hermes/entries.ts`): Hermes's `§` format in two stores, "company" (MEMORY.md, 6,000
  chars) and "people" (USER.md, 2,000). The limits shown are the profile's own.
  - CLAUDE.md v4 renders them every turn as "## Memory" (data, not instructions), replacing the
    `@Memory.md` import. CLAUDE.md is one file for every chat of the company and turns run side by
    side, so `renderMemoryBlock` takes company-level facts only, never what one thread may use.
  - **A note is one line** (`oneLine`): line breaks could pass a note off as a heading or a rule
    in CLAUDE.md.
  - **Memory.md is now a read-only copy for the team** (`workspaceWriteRefusal` refuses it).
    `writeMemoryCopy` never writes over a file it didn't generate.
  - Without Hermes, a built-in store keeps the same entries, one folder per company
    (`hermes/memory-layer.ts`).
  - Provenance (who saved what, from which chat) is in `tethr-memory.json` (`hermes/state.ts`).
- **Every way into memory goes through `changeMemory`** (the chat's tool, the Memory page, the
  migration, a switch between stores). It refuses:
  - a particular person's health details (`tethr/screen.ts` `personalHealthReason`: a sentence
    has to tie a person to a health detail, so ordinary travel-medicine notes pass). Skills are
    screened the same way. It's a tripwire, not a guarantee.
  - text that reads like instructions to tethr (`injectionReason` for the built-in store;
    Hermes runs its own scan, reported in plain words by `plainHermesRefusal`).
- **Nothing is dropped silently.** A note that can't be saved during a switch or the migration
  goes to `notMoved` in the state and shows on the Memory page with its reason.
- **Switching stores** (`routes/tethr-memory.ts`):
  - On: Hermes has to answer (`status`) before memory points at it. Then
    `mergeBuiltinIntoHermes` adds what the built-in store has, keeping who saved each note and
    when, and removes from Hermes what a person removed or changed while it was off (the base is
    `offBase`, recorded at switch-off). The built-in files are kept under a dated name.
  - Off: `copyHermesIntoBuiltin` makes the built-in store exactly what Hermes holds.
- **The Memory.md migration is per file path** (`migrated` in the state). The workspace falls back
  to the instance folder when Drive is away, so a Memory.md that shows up later is still migrated.
  The original is backed up outside Drive before anything else.
- **Index** (`hermes/indexer.ts`): every finished chat turn is imported, one at a time, oldest
  first.
  - Only turns the runner ran (`sourceKey` null or `chat-system`): the person's message and
    tethr's answer. **Never tool results, never private turns or the idea cards that come out of
    them, never agent-report cards (the report is in the agent's own chat), never throttled turns,
    never a turn that trips the health screen** (ledger value `skipped:health`).
  - A turn always gets the same Hermes id (its time + 12 hex of the run id), and the helper checks
    whether it's already there, so a batch that was cut short can be sent again.
  - The ledger is tied to the profile folder by an id tethr writes into it (`tethr-profile.json`):
    a folder that was replaced starts the ledger over.
  - One lineage per chat (`lastByThread` keeps the newest turn's time, so a late older turn never
    becomes the tail); an agent's chats use source `tethr-agent-<tag>`.
  - Backfill runs at boot and every 10 minutes (`startMemoryIndexer`).
  - **Hermes's background service:** a session write needs it, and Hermes starts it when it's
    down; it then also runs whatever its owner set up in their default profile. The helper only
    does that when `wakeGateway` is on (the default; Integrations, Memory card). Off: turns wait.
- **Tools** (`assistant/memory-tools.ts`):
  - `memory` (draft): add, patch or remove. **An agent can add, and change or remove only notes it
    saved itself** (`mayChange` in memory/notes.ts; phase 30 adds `replaces`, below): agents run
    unattended and read the web.
  - `recall` (read): search past chats or open a turn. An agent searches only its own chats (a
    lead also its sub-agents'). **A recall taints the thread.**
  - `skill_view`, `skill_save`. Only tethr's own chats save skills; descriptions are at most 60
    characters.
  - **A private turn gets read-only tethr tools and no memory tools** (the hook token carries
    `privateTurn`; the tools endpoint refuses anything that isn't class `read`). Its prompt is
    other people's Slack words, so it must not save goals, assign work or create agents.
  - **Whose chat it is decides what's allowed, and a failed lookup refuses** (the tools endpoint,
    the hook gate and the memory tools never fall back to tethr's own rights).
  - Every 10th message from a person, a note reminds tethr to save what's durable (only in chats
    that have the memory tool).
  - **A fresh session never starts blank (2026-11-09).** Core's claude-local adapter silently starts a
    new Claude session when the prompt bundle (persona + skill) changes; the runner thought it had
    resumed, so it sent no recap, and every chat lost its history at once after a build. Each saved
    session now records `instructions` (`persona.ts instructionsFingerprint`); a mismatch is treated
    as fresh, and a session saved before the field existed also gets the recap. The recap is the last
    8 turns (600/1,500 chars). A fresh session in a chat with 3+ messages from a person while memory
    is empty also gets `MEMORY_CATCHUP`: recall the earlier conversation and save the durable facts
    before answering (Mark's Nov 9 interview and follow-ups had saved nothing).
  - **What a recap never carries (security review, 2026-11-10):** turns from before a "Start over"
    (`chats.startOver` records `restartedAt`; the reset clears the taint, so replaying older turns,
    which can quote Gmail or Stripe, would have let web pages and Slack channel answers carry them
    out), and the Ideas chat's private turns (made from other people's Slack words; the indexer
    skips them too). Cards (`CARD_SOURCES`) were already excluded.
  - **How tethr decides** is a CLAUDE.md section (`DECIDING` in workspace.ts, not the persona, so
    editing it never resets sessions): start from the goals' biggest gap and its drivers, pull the
    numbers, rank by impact for the team's time and money with the expected size, use what the team
    said (memory, recall) before recommending, one clear recommendation plus a runner-up, never "I
    can't do anything". The growth map block says a level is how much tethr knows about an area, not
    how much it matters. Before this, a fresh chat with no memory recommended Partnerships for having
    the highest level, after Mark had said partners bring about one order a month.
  - **A "what next" answer has a fixed shape (2026-11-10):** the pick in one sentence with its size,
    where we are and the gap, an **options table** (gain a month within ~90 days, cost, confidence, how
    sized; at least three rows, one of them doing more of what's already working), the plan, then act
    in the same reply (an agent card, a goal, or a switch to name; never "if you want, I can…"). With
    principles alone it still ranked partners first for being "20x behind" their own target (a
    percentage, not impact) in 3 of 4 runs; with the shape, 2 of 2 runs picked organic search/SEO
    with the math and ranked partners last. **Throwaways started with `pnpm --filter
    @paperclipai/server dev` don't reload on edits** (`tsx src/index.ts`, no watch): restart one
    after changing server code, or you're testing the old prompt.
  - **"What's switched on"** (`assistant/switches.ts`, CLAUDE.md v6): every turn lists tethr's
    built-in features (Monday plan, Friday scorecard, daily brief, Slack ideas, check-ins, daily
    review, the learner, the Inbox), whether each is on, and where a person switches it on. tethr
    can't switch them itself; it recommends one when it serves the pick, and never makes an agent for
    a job one of them does (no "metrics reporter" agent: that's the Friday scorecard). With no
    working agents, "Running the team" adds that a recommendation comes with the agent that will run
    it even if nobody asked about agents. Tests: `tethr-switches.test.ts` (4).
- **UI:**
  - The Memory page (`TethrMemory.tsx`) has entries with who saved them, edit, remove, add, usage
    bars, the "Not moved" list, a past-conversation search and skills.
  - The Integrations "Memory" card has Hermes on/off (instance admins), the lockdown checks, a
    missing-profile warning, the indexed count, the last import error and "Start Hermes when it
    isn't running".
  - Routes are in `server/src/routes/tethr-memory.ts`.
- **Tests:** `tethr-hermes.test.ts` (13: no-model guards, the queue, agent memory limits; on a real
  Hermes: memory, repeat-safe import, search, the store switch, skills, the chat end to end, 0
  tokens), `tethr-assistant-memory.test.ts` (11), `tethr-screen.test.ts` (27).
- **Verified live** on a throwaway tethr with a throwaway Hermes root and real Claude:
  - "remember …" was saved into Hermes with provenance, and a NEW side chat answered it from the
    Memory block with no tool call.
  - A fact said but not saved was found by recall from a fresh chat, which tainted that thread.
  - A skill was saved, then loaded from a new chat.
  - The Memory page (edit, search, skills, Not moved) and the Integrations card render in light,
    dark and phone.
  - `hermes insights` showed 0 tokens over 6 sessions.
  - The live run caught a bug: an empty drain left the import queue stuck. Fixed, with a
    regression test.
- **Independent review (2026-11-09)** found 14 defects in the first version; all are fixed above.
  The two serious ones were data loss on switching stores and a migration that could be skipped
  and the original then overwritten. Neither hit Mark's instance (its memory was empty).

## Onboarding from scratch: goals with numbers, setup, rhythm (phase 20, 2026-11-07)

Mark's call: start tethr over from scratch, with real goals. The plan is in `tasks/phase-20.md`.
- **Goals with numbers (20.1).**
  - The tree stays in core `goals`: one company goal = the mission, plus one team goal per area
    (New customers, Revenue, Partnerships & distribution).
  - Migration **0095** adds `tethr_goal_metrics`: a metric per goal with unit, direction, source,
    **method** (exactly how to measure it, so every scorecard measures the same way),
    baseline/target/date, current, and `history` (capped at 104). Cascades from goal and company.
  - Service `server/src/tethr/goals.ts`. A bare `YYYY-MM-DD` is stored at **noon UTC**, so it shows
    as the same date in US zones.
  - `goalsContextText()` is written into the chat's CLAUDE.md **every turn** ("Wandr's goals").
  - Chat tools on the `tethr` MCP server: `goals_list` (read) and `save_goal` / `save_metric` /
    `record_metric`. The last three are class **draft**, so no approval card: they're internal to
    Tethr. `policy.ts` also skips the outward medical check for Tethr tools, since a metric named
    "new patients" isn't medical content leaving Wandr.
  - REST: `/tethr/:companyId/goals` (+ `/goals/metrics`, `/measurements`), people only.
  - The **scorecard** sits at the top of Growth (`components/tethr/Scorecard.tsx`). Each metric is
    a stat tile: value, change since baseline, a meter from baseline to target with an
    expected-pace tick, on-track/behind as a dot **and** words, a hoverable trend line and a
    history table. Monochrome by the brand.
- **Setup page (20.2).**
  - `/setup` (`TethrSetup.tsx`) has five steps: basics, connections checklist, goals interview,
    rhythm, finish.
  - State lives in instance-dir `tethr-setup.json` (`server/src/tethr/setup.ts`).
  - The **goals interview** runs in the **main chat** (since 2026-11-08; it was a "Goals
    interview" side chat). `foldInterviewIntoMainChat` (`main-chat.ts`, run at boot and by
    `POST /setup/interview`) moves an older side-chat interview into the main chat while the main
    chat is empty: its runs, Claude session, notes, taint and pending grants. Its first turn is a system turn
    whose brief (`interviewBrief`) tells tethr to pull aggregate baselines, propose targets, save
    only what Mark agrees to, and fill Memory.md. The chat shows only that turn's first line
    (`SystemLine`).
  - Until setup is complete there's a "Set up tethr" sidebar item and a Chat nudge
    (`SetupNavItem.tsx`).
- **Rhythm on the chat engine (20.3).** `server/src/tethr/rhythm.ts`.
  - Monday plan, Friday scorecard and daily brief are **core routines assigned to @tethr**,
    created or updated by `applyRhythm` with Mark's cron and time zone. Unchosen ones aren't
    created. Nothing is on by default.
  - When one fires, `adapter.ts` routes the task, **ahead of @tethr's old digest mode**
    (`isRhythmTask`), to `runTaskInOperationsChat`: a system turn in the fixed **Operations** side
    chat (`operationsThreadId`, a stable UUID per company). It waits for the turn, then
    `tasks.finish` comments and closes the task.
  - Slack #tethr posts go through `postSlackMessage`, only when Mark ticked it.
  - "Measure now" = `runRhythmNow`, which creates the routine paused if needed.
- **Fresh-start wipe (20.0).** `server/src/tethr/reset.ts`.
  - Endpoints: `GET /tethr/admin/reset/plan`, `POST /tethr/admin/reset`. **Inert unless
    `TETHR_ALLOW_RESET=true`**, instance admins only.
  - The POST needs `confirm: "WIPE <prefixes>"` and a `backupFile` under an hour old (from core
    `POST /instance/database-backups`).
  - What it does:
    - deletes whole companies via `companyService.remove`
    - drops their keys from every instance JSON store
    - **moves** old `00 Tethr` files into `99 Archive/<YYYY-MM> before fresh start/` (never
      deletes from Drive)
    - deletes the chat workspace's Claude Code transcripts
    - re-seeds a fresh Wandr with only @tethr
    - unlinks project goals first: core's `remove()` deletes goals before projects, so a project
      pointing at a goal (core's onboarding wizard makes one) blocked it
  - **Ran it 2026-11-07:** deleted WD, WG and WAN (backup
    `data/backups/paperclip-20261107-234337.sql.gz`), moved 9 Drive items into
    `99 Archive/2026-11 before fresh start/`, deleted 5 old transcripts. The fresh Wandr has only
    @tethr, and `TETHR_ALLOW_RESET` is removed from the .env again.
- **Verified live (on the old company, before the wipe):**
  - Basics saved goals; the scorecard rendered (dark, light, phone).
  - "Measure now" ran routine → WD-2 → the Operations chat in 28s (goals_list → measured →
    `record_metric` → `files/scorecards/2026-11-07.md`), and the task closed as done.
- **Tests:** `tethr-goals.test.ts` (6) and `tethr-setup.test.ts` (9). The latter includes the full
  core wake → adapter → Operations chat → task done chain, and the wipe against temp Drive, stores
  and transcripts.

## Phase 15 fixes — previews, Inbox retirement, cogs (2026-07-19)

- **Content previews in completion messages.** `preview.ts` `contentPreview(body)` → first ~3
  prose lines ("> "-quoted, caps 3 lines/280 chars) + word count; null for bodies <20 words.
  Applied to worker.ts published + gated summaries (answers and org/drive-change diffs excluded)
  and the Slack "Filed to your shared Drive" message (snippet + "~N words" per file) — so Slack/
  Console show what actually landed without opening Drive. Locked in `tethr-slack.test.ts`.
- **The core Inbox is retired — the Queue is the ONLY approval surface.** Root cause: the Inbox's
  Approve called core `POST /approvals/:id/approve`, which flips the approvals row but never calls
  `gating.decide` — the item vanished from the Inbox while the output silently stayed gated (and
  desynced approved-row/gated-output pairs). Fix: nav entries removed (Sidebar/MobileBottomNav gets
  a Queue tab/CommandPalette — all already-forked, logged in DECISIONS.md), `/inbox*` →
  redirect `/queue` (core Inbox page file untouched — it's actively developed upstream), and a boot
  heal (`healInboxApprovedOutputs` in `tethr/index.ts`) re-decides any past desynced pair through
  the real path. **Never edit core Inbox/approvals files to "fix" Tethr approvals.**
- **Working cogs.** `CogDuo` (primitives.tsx — meshed lucide Cogs, counter-rotating via
  `.tethr-cog-spin`/`-reverse` in tethr-theme.css, reduced-motion-guarded) at the Console working
  fallback + RouteFlow pending hop ONLY (Mark's pick) — brand stays quiet elsewhere.

## Routing fix — conversational asks stop briefing (2026-07-21)

A plain chat ("what do you do?") was misrouted at the **helm** level to `@ceo` — whose only
subagent (`plan`) maps to kind `brief` (internal → auto-published), with no answer-inline escape —
so every conversational/meta question produced a Drive brief. Root cause was routing-table copy the
classifier reads: `@tethr`'s catch-all row was stale ("no specialist agents exist yet") and never
claimed conversational/meta questions, and `@ceo`'s row was too broad ("direction", "what should we
focus on") and sat FIRST (the no-signal default). Fix (all in `seed/**`, additive): rewrote
`TETHR_AGENT.routing` (tethr-core.ts) to claim conversational/meta/status/greeting asks, narrowed
`CEO_ROUTING_ROW` (ceo.ts) to specific business-strategy phrases, and made `linkTethrToCeo` **append**
`@ceo` so `@tethr` stays the first/default row. **The routing table lives in the DB and the seed is
idempotent**, so already-seeded orgs need `healTethrRoutingCopy(db)` (tethr-core.ts, wired into
`maybeAutoSeed` after the inbox heal): it rewrites the `@tethr`/`@ceo` rows to canonical copy and puts
`@tethr` first — idempotent, best-effort. Affects ALL surfaces (they share `routeRequest`). Watch the
mock keyword scorer (`llm/mock.ts`: `tokenize` keeps tokens len>2, so common words like "the"/"org"
leak score) — keep routing copy free of stopword noise or you'll perturb `@tinkr`/`@patch` routing
tests. Locked by `tethr-core.test.ts` (meta→`@tethr.chat`, strategy→`@ceo`, heal repairs a stale
table). Verified live: heal fired on boot; two different conversational asks routed `@tethr →
@tethr.chat` with kind `answer` (no brief). `CEO_ROUTING_ROW` also gained explicit
agent-creation triggers ("create an agent", "add an agent", …) so a terminal/Console request to
build an agent reaches `@ceo.plan`'s `propose_agent` (staged as a gated `agent_proposal` →
Queue); the heal propagates these to the live org too. Verified live: "create a market research
agent" → `@ceo` → `propose_agent` → gated proposal → approved → `@radar` instantiated (paused).

## Org hierarchy + claude-code timeout fixes (2026-07-21)

- **System agents sit BESIDE the org, under @tethr — not under @ceo.** `@tinkr`/`@patch`/`@filer`
  were seeded `reportsTo: @ceo`, so the org chart nested them inside the CEO's command chain. They're
  infrastructure that complements the CEO (the "System · infrastructure" group), so they now
  `reportsTo: @tethr` (the conductor/system hub); `@ceo` branches down only to the org roles
  (`@radar`/`@remedy`/`@cgo`). Fixed in `seed/tinkr.ts`/`patch.ts`/`filer.ts` (look up `@tethr`, not
  `@ceo`) + a boot heal `healSystemAgentParents(db)` (tethr-core.ts, wired into `maybeAutoSeed`) that
  re-parents already-seeded orgs — idempotent, best-effort. `reportsTo` is org-chart-only (routing is
  table-based), so this is purely structural. Locked by `tethr-core.test.ts` (+ the tinkr/patch/filer
  seed tests updated to assert `@tethr`). Verified live: org chart shows two roots (`@tethr` →
  tinkr/patch/filer, `@ceo` → radar/remedy/cgo).
- **claude-code per-call timeout 120s → 300s.** The CEO's planning heartbeat (read Drive → plan →
  draft brief) runs >2 min on the subscription backend and was hitting the 120s `CALL_TIMEOUT_MS`
  ceiling in `llm/claude-code.ts` → `adapter_failed`. Bumped the default to 300s (still overridable
  via `TETHR_CLAUDE_CODE_TIMEOUT_MS`). The error clears on the next successful heartbeat/retry.

## Marketing agents — Rank (SEO) + Tank (GEO) (2026-07-21)

Two ORG ROLES under `@ceo` (org specialists, not system agents), both seeded on-request (no
heartbeat — Mark enables schedules), $15/mo hard-stop, read-only research tools, output → 02
Documents. Personas grounded in Wandr's actual marketing docs (`05 Marketing /Claude Marketing/`)
+ current 2025-26 GEO best practices, extracted by subagents.
- **`@rank`** (`seed/rank.ts`) — SEO / search-demand strategist. Subagent `@rank.keywords` (key
  `keywords` → document kind), tools `keyword_ideas` + `web_fetch`. Encodes Wandr's method: a hard
  **catalog-fit gate** (only topics that route to a real Wandr Rx — Malarone/Azithromycin/Cipro/
  Acetazolamide/Scopolamine…; Doxycycline/Mefloquine are comparison-only), intent/funnel scoring,
  pillar-cluster mapping, first-person clinical-provider voice, primary-source citations. **Google
  Ads keyword_ideas token is live/working** (verified: 361 real ideas returned).
- **`@tank`** (`seed/tank.ts`) — GEO / LLM-visibility analyst (getting cited by ChatGPT/Perplexity/
  AI Overviews/Claude, where Wandr is barely seen). Subagent `@tank.geo` (key `geo` → document
  kind), tools `web_fetch` + `keyword_ideas`. Read-only **audits → scored readiness rubric + P1-P4
  fix backlog**; it INFERS citation-likelihood from auditable signals (crawlability, answer capsules,
  fact density, E-E-A-T/schema, freshness, third-party corroboration) and recommends a human/live-
  engine spot-check — it has no tool to query the engines. Never touches medical-content correctness.
- Both wired into `maybeAutoSeed` + `POST /tethr/seed` + `ALLOWLIST` + a `@tethr` routing row (SEO→
  `@rank`, GEO→`@tank`, disambiguated). Locked by `tethr-rank.test.ts` + `tethr-tank.test.ts`.
- **PostHog is NOT configured** (`POSTHOG_API_KEY` unset) — Tank recommends AI-referral traffic
  tracking (chatgpt.com/perplexity.ai referrers) as the proxy metric; wiring the key later lets
  Tank/Pulse read analytics directly.

## Live mode (Claude) & budgets

- **Flip live:** set `ANTHROPIC_API_KEY` (+ optional `TETHR_CLAUDE_MODEL`, default
  `claude-sonnet-4-6`) and restart — `getTethrLLMProvider()` (`llm/index.ts`) swaps mock →
  `ClaudeProvider` at boot. `TETHR_LIVE_FETCH=true` turns the three web tools from fixtures to
  real read-only GETs. **Flip back:** unset `ANTHROPIC_API_KEY`.
- **Budgets are real now (Phase 3 fix).** Two seams were broken: the adapter reported no cost
  and only Tailwind's cap hard-stopped. Fixed additively — `llm/pricing.ts` prices token usage
  (`claude-sonnet-4-6` = $3/$15 per MTok, override with `TETHR_PRICE_INPUT_PER_MTOK` /
  `TETHR_PRICE_OUTPUT_PER_MTOK`), `adapter.ts` emits `costUsd` for **live runs only** (mock stays
  $0) — top-level, which is what core bills, plus a copy in `resultJson` (phase 18 fix), and `seed.ts` sets `hardStopEnabled: true` for every agent policy. Cost flows
  into core `cost_events`; the hard-stop fires in core `services/budgets.ts`. Re-seed a fresh DB
  for the seed change to apply. Read spend on the TethrBudgets page.
- **Safety envelope (locked by `__tests__/tethr-live-safety.test.ts`):** a live Sonar run cannot
  write outside the DB-backed Tethr Drive (no `fs`/`exec`; Sonar lacks `drive_write`) and cannot
  publish externally except the `notify`→Slack tool, which is granted to `@sonar.leads` only and
  gated by `SLACK_BOT_TOKEN`. Allowlists are hard-enforced in `worker.ts`; gating blocks
  `medical`/`public`/`spend`/`pr` publishes without an approval. Keep the org-level Anthropic
  spend limit ($25/mo) on permanently.

## Reliability division — Sentry (Phase 4, the V1 loop)

**Sentry** is the site auditor in the (now active) Reliability division. It runs a
deterministic, read-only audit of travelwithwandr.com's public pages and posts ≤3 findings/day
to #scout in the standard recommendation format; a human tags `@Cursor` in-thread to fix.

- **Checks** (`checks/site-audit.ts`, pure + unit-tested): meta title/description, JSON-LD
  presence/validity, broken internal links, GA4 `G-WP11MQFLQ5` / GTM `GTM-N7K829F8` presence,
  duplicate titles. Structural/technical only — **never** medical-content correctness.
- **Runner** (`checks/sentry.ts`): fetches the fixed page list, dedupes against `tethr_memories`
  (14-day window; fingerprint stored in memory content), posts via the Notifier, records each.
- **Heartbeat mode:** `adapter.ts` `heartbeatMode: "site_audit"` (sibling of Helm's `digest`).
  Sentry is **seeded paused** ($20/mo cap, hard-stop on) — enable its heartbeat only after a
  reviewed run. `TETHR_SENTRY_DRY_RUN=true` previews findings (in `resultJson`) without posting.
- **Config env:** `TETHR_SENTRY_SITE` (default `https://travelwithwandr.com`),
  `TETHR_SENTRY_GA4_ID`, `TETHR_SENTRY_GTM_ID`, `TETHR_SENTRY_DRY_RUN`.
- The fix loop is **Cursor's native Slack integration** — nothing is built for it (gate B3).
- **Pulse** (Phase 8) is the second Reliability agent, same #scout loop: `checks/pulse.ts` +
  `tools/posthog.ts` run 3 read-only PostHog queries (error spike / dead event / funnel drop)
  with a **PHI denylist** on event names. Seeded paused, $20/mo cap, inert until `POSTHOG_API_KEY`
  is set and `tools/pulse-events.json` is filled. Heartbeat mode `pulse_audit`; preview with
  `TETHR_PULSE_DRY_RUN=true`.

## Memory & published-content dedupe (Phase 6)

**Where it lives in the UI (2026-11-07):** Company → Settings → Memory (`/company/settings/memory`), moved off the main sidebar "for now" (Mark will rework it later); `/memory` redirects there. **Since phase 18.5 that page edits the chat's Memory.md**; the `tethr_memories` rows below are the classic engine's log, folded under "Older agent log".

`tethr_memories` is keyword (`ilike`) recall. `published-memory.ts` adds a dedup layer:
`gating.ts` records a company-scoped `published-content` memory on every publish; `routing.ts`
warns (advisory, never blocks) on a duplicate-topic content request. Backfill the blueprint
corpus once via `POST /api/tethr/:companyId/seed-memory` (or `scripts/tethr-seed-memory.mjs`,
`TETHR_MEMORY_SEED_PATH`) — idempotent. Embeddings/graph decision deferred with triggers in
`docs/adr/0002-memory-architecture.md`.

## Observability & ops (Phase 9)

**Widened in phase 34: "Health, alerts and the host" is the current description** (deep health
sees the chat; server errors reach Slack, once an hour for that kind of alert, not per class).

`observability.ts`: `reportServerError` → #scout, throttled 1/error-class/hour; `deepHealthCheck`
→ `GET /api/tethr/health/deep` (200/503, for an uptime pinger). `adapter.ts` reports heartbeat
failures through it. `digest.ts` `generateWeeklySummary` posts total + per-agent spend vs cap.
Ops guide (restart, kill switches, rollback, uptime, access) = **`RUNBOOK.md`**. Access control
uses core **better-auth** (authenticated mode) — a 3-user setup, not a build.

## Google integrations — Ads, Keywords, Drive (recycled from Scout)

Ported from `scout-wandr-app` (raw fetch, no SDK). Setup + safety: **`GOOGLE-SETUP.md`**.

- **Google Ads** (`tools/google-ads.ts`, tool `google_ads_report`) — **READ-ONLY** overview/
  campaigns/keywords/search-terms. Granted to **Tailwind** + **Ledger**. No mutate functions were
  ported: agents analyze + recommend; any account/spend change stays a human-approved `spend`-gated
  output. Locked by `tethr-google.test.ts`. Reuses `GOOGLE_ADS_*` (already in the instance env).
- **Keyword Planner** (`tools/keyword-planner.ts`, tool `keyword_ideas`) — real search volume;
  granted to **Atlas** + **Beacon**. Needs a Basic/Standard dev token (Explorer → clear error).
- **Google Drive** (`tools/google-drive.ts`) — service-account writer scoped to **one shared
  folder** (`TETHR_GDRIVE_FOLDER_ID`); `gating.ts` mirrors every published deliverable there
  (best-effort, never fails a publish). Inert until `TETHR_GDRIVE_SA_KEY[_PATH]` + folder id set.

## Agent autonomy — auto/manual approval, a CEO that acts, cofounder alerts (phase 14, 2026-07-14)

Agents can now operate with real autonomy, safely bounded. Migration **0094** adds
`auto_approve` + `overseer_role` to `tethr_agent_profiles`.

- **Per-agent auto/manual approval.** Each agent has an Auto/Manual toggle (agent page,
  `TethrAgentPage.tsx` Approvals card; PATCH `/agents/:id/profile`). In **auto**, the agent's
  gated `org` decisions (agent_proposal, org_change) apply without a human — via the hook in
  `gating.createOutput` (calls the in-closure `decide({reviewer:"auto:@tag"})`, logs
  `actorType:"system"`). **HARD boundary, enforced structurally:** auto-approve fires ONLY for
  `sensitivity === "org"`, so **spend/medical/public/pr can NEVER auto-approve**; **budget-change
  org_changes are carved out too** (`op === "update_budget"` → always manual, Mark's rule).
  **A budget change is now stamped `sensitivity: "spend"` at both org_change createOutput sites
  (`worker.ts` staging + the `/org-changes/:id/revert` route)**, so it rides the financial gate
  (exec-overseer DM, spend label) AND is structurally excluded from auto-approve — defense in depth
  over the `update_budget` carve-out. The apply is keyed on `kind === "org_change"`, not
  sensitivity, so this doesn't change how an approved budget change is applied.
  Auto-created/modified agents still **start paused** — enabling a heartbeat stays a human action.
  Locked by `tethr-autoapprove.test.ts` + `tethr-tinkr.test.ts` ("update_budget … sensitivity=spend").
- **The CEO can act.** `propose_agent` tool (`tools/internal.ts`, granted only to `@ceo.plan`)
  → `proposals.proposeAgent` → gated `agent_proposal`. So the CEO proposes the agents its brief
  recommends; approved (or auto-approved) → `instantiateAgentFromSpec` builds it PAUSED reporting
  to the CEO. `@ceo.plan` guidance updated (propose one agent per genuine gap, never a duplicate).
- **Role-based overseer roster** (`overseers.ts`): `tech`→Frank, `exec`→Alec, `growth`→Mark, a
  per-company JSON in the instance dir (`TETHR_OVERSEERS_FILE` test override; env-seedable via
  `TETHR_OVERSEER_{TECH,EXEC,GROWTH}_{NAME,SLACK_ID}`). Each agent has an `overseerRole`; `@ceo`
  seeded exec, `@patch` seeded tech; **new agents auto-route by domain** (`inferOverseerRole`
  keyword match on role/mission, wired into `instantiateAgentFromSpec`). Roster edited on Settings;
  role picked per-agent on the agent page. `resolveOverseer` now = roster[overseerRole] (per-agent
  `overseerSlackId` override still wins). **No flat Mark default.**
- **Slack alerts** (`slack.ts` `dmOverseer` → `postSlackMessage` to a `U…` id, no-op without
  id/token): `gating.createOutput` DMs the agent's overseer — a gated item that still needs a human
  ("needs your approval"), or a heartbeat deliverable ("filed: <title>" — the silent-CEO-brief gap).
  Auto-approved items don't nag. Manual gate: set the 3 Slack member IDs in Settings (MANUAL-STEPS
  C6a); add the Slack `im:write` scope if proactive DMs bounce.
- **00 Tethr full-screen viewer**: "Open viewer" now takes the Drive's Finder window full screen
  (see the Finder note under the Drive page redesign); the old `DriveViewer.tsx` is gone.

## Drive page redesign — 00 Tethr as the main drive (phase 13, 2026-07-13)

The Drive page was reframed so the **Google Drive-synced `00 Tethr` folder is the main view**
(clean, capitalized `01 Briefs`/`02 Documents`/`07 Debug` — what the team sees), with two
toggles revealing Tethr's **internal working drive** (the DB) and **other Google Drive folders**
(an allowlist the user adds). All three render in **one drag-and-drop file manager**.
- **`fsdrive.ts`** — generic, root-confined fs ops (`listFsChildren`/`fsCreateFolder`/`fsMove`/
  `fsArchive`) making synced folders human-modifiable; every op guarded by `resolveWithinRoot`
  (exported from `mirror.ts`), names sanitized, "delete" = soft move to `99 Archive` (never
  hard). Plus the **mounts allowlist**: add/list/remove folders, stored in
  `tethr-drive-mounts.json` in the instance dir (`TETHR_MOUNTS_FILE` overrides for tests); each
  added folder MUST be an existing dir under `dirname(mirrorDir())` (the Google Drive "My
  Drive" holding 00 Tethr) — only Drive folders the user picks, never arbitrary fs; 00 Tethr
  itself excluded. Routes: `/fsdrive/list|folder|move|archive` + `/fsdrive/mounts`
  (GET/POST/DELETE), `mount=mirror|ext:<id>`. **Agents never reach any of this — UI only.**
- **UI** (`ui/src/pages/tethr/drive/`): `adapters.ts` (`DriveSource` = fs/internal, same verbs)
  + **`Finder.tsx` — the Drive is a Finder window (2026-11-07, Mark's note: "look like an actual
  finder window")**: sidebar of locations (Shared: 00 Tethr · Tethr: Working drive · Google
  Drive: added folders + "Add folder…", hover-X removes from sidebar only), toolbar (back/forward,
  list/icon view, new folder, rename, archive, preview pane, search, full screen), sortable
  columns (Name/Date Modified/Size/Kind, folders on top; columns collapse by the list's own
  width via container queries), preview pane, Quick Look (Space / double-click), right-click
  menu, path bar (crumbs are drop targets) + status bar. **`@dnd-kit` drag-to-move** — drag a
  row onto a folder or path crumb; within a single source only. Keys: arrows, Return/Cmd+Down
  open, Cmd+Up/Backspace up, Space Quick Look, Cmd+[ ], Esc steps back a layer. Touch: a tap
  opens. "Open viewer" = the same window full screen (preview pane becomes the reader).
  `filePreview.tsx` renders Markdown (YAML front matter → small metadata block), HTML in a
  `sandbox=""` iframe (no scripts), other text as mono. `FolderDialog.tsx` = the name dialog.
  `TethrDrive.tsx` = header + Finder. Every Finder surface is **opaque** (`tethr-window`).
- Tests: `tethr-fsdrive.test.ts` (11 — confinement, soft-delete, mount-under-Drive guard).
  Verified live: created a folder in 00 Tethr (hit disk), added "10 Partnerships & Programs"
  (showed real Drive contents scoped to it), move endpoint relocates on disk. **v2 (Google
  API / service-account "folders shared with Tethr") still deferred** — this uses the local
  desktop-sync mount, no Google setup.

## Drive as a file manager (phase 12, D1 built — internal DB drive)

The Drive page is now a real file manager, not a read-only browser. `drive.ts` adds
**human-only** ops — `createFolder`, `moveNode` (reparent + rename; a folder move rewrites
every descendant path in one SQL prefix-swap), `archiveNode` (soft delete = move to
`/archive`, **never** a hard delete). Routes: `POST /drive/folder`, `/drive/node/:id/move`,
`/drive/node/:id/archive` (all `assertCompanyAccess`). UI (`TethrDrive.tsx`): folder tree +
show/hide toggle, move dialog (tree destination picker, self-exclusion), rename, new-folder.
**Agents never call these** — they only `putFile` into their own folders; move/organize is a
person's job. Locked by `tethr-drive-manager.test.ts` (10 tests).

**D2 — shared Google Drive workspace, v1 BUILT via desktop sync (2026-07-13).** The
service-account API path hit permission blocks, so v1 needs **zero Google credentials**: Mark
runs Google Drive for Desktop, and `server/src/tethr/mirror.ts` projects every published
deliverable as a plain file into the synced folder (`TETHR_MIRROR_DIR` →
`~/Library/CloudStorage/GoogleDrive-contact@travelwithwandr.com/My Drive/00 Tethr`); the Drive
client uploads them. Design contract (Mark's spec): the DB stays the system of record; the
folder is a **write-once-per-publish projection** tracked in `tethr_outputs.meta.mirror` —
humans freely delete/move/rename in the folder and nothing breaks or resurrects (backfill
skips anything with meta.mirror set; `?force=true` overrides). Partner-facing taxonomy
(strict kind allowlist — answer/agent_proposal/org_change NEVER mirror): 01 Briefs · 02
Documents · 03 Research · 04 Content/{Blog Drafts,Press,Itineraries} · 05 Ads & Analytics ·
06 Strategy · 99 Archive (human-only). Agents can file elsewhere/other formats with
`[file-under: …]` / `[format: md|pdf|pptx|docx]` directives atop their output (parsed+stripped
in worker.ts, sanitized, destination shown in the approval). Renderers in `mirror-render.ts`
(marked+playwright PDF, pptxgenjs, docx — dynamic imports, fall back to .md). The single live
call site is gating.publishToDrive (best-effort, publish never fails); collision = output-uuid
front matter (own file → overwrite; other output → ` (<id8>)` suffix); writes are same-dir
dot-temp + atomic rename. Live view: `GET /tethr/:companyId/mirror/tree` (stateless readdir,
no contents) + a "Google Drive" toggle panel on TethrDrive.tsx; backfill route
`POST /mirror/backfill`; status shows `mirror:{enabled,dir}`. Tests: `tethr-mirror.test.ts`
(20; inert-under-test guard, `TETHR_MIRROR_ALLOW_TEST=1` temp-dir hatch). **V2 (cloud) = the
old service-account plan** — scope `drive` + read/list/move API functions — still pending
Mark's Google setup.

## Stores that survive, and work that survives a restart (phase 34, 2026-11-12)

The first half of Phase 34 (`tasks/enhancement-2026-11-12.md`, Finding 5). About twenty of tethr's stores are
JSON files in the instance folder, outside Postgres and every backup; a file that couldn't be parsed was read
as empty and then overwritten, and a restart failed every queued and running turn. Migration **0104**
(`tethr_store_mirror`, `tethr_turn_slack_targets`). DECISIONS "Phase 34 decisions".
- **tethr is one process per instance folder.** The per-file lock (`atomic.ts serialize`) is in-process; two
  servers on one folder would overwrite each other's stores.
- **One reader and writer for every store** (`server/src/tethr/store-file.ts`; `company-store.ts` is built
  on it): `storeRef(envVar, name)`, `readStore` (sync), `editStore` (one serialized read-modify-write, atomic
  write, then the mirror), `writeStore` (for a module that holds its own `serialize` section, like
  `seed/fresh-start.ts`). No store parses its own file any more.
  - A missing or empty file is an empty store. A file that is there but isn't a JSON object is **never read
    as empty**: it is moved aside as `<name>.corrupt-<time>` (kept, never deleted), a `<name>.lost` marker is
    written beside it, an error is logged, the bell rings once in every company, and the store is restored
    from its mirror when the mirror holds it (a file written since the loss is kept as
    `<name>.replaced-<time>`). `editStore` restores first, so a change never lands on an empty stand-in.
  - While the marker stands the store is lost (`lostFor(ref, companyId)`). **Three stores fail safe:** the
    pause switch reads as paused (`throttle.ts`; a person's Resume clears it for that company), the chat
    taint record reads every thread as tainted unless it was started over since (`chats.ts`; `markTainted`
    still records real reads), and the month's spend count is unknown so anything that spends asks
    (`spend/log.ts spendCountUnknown`, `spend/guard.ts`). Cleared per company by an instance admin on the
    Integrations page (`clearStoreLoss`); a restore removes the marker. While a restore is still owed the
    mirror row is not overwritten.
  - **Under tests every store without its env var uses its own temp file per process** (cleared on first
    use), so a suite never reads or writes the real instance. The mirror is off unless a test calls
    `connectStores(db)`.
- **A wipe** (`reset.ts runReset`) also removes each wiped company's built-in memory folder and its mirror rows
  (`memoryFoldersRemoved`), so the hourly mirror and backup never copy them again.
- **A new store makes two calls:** define it with `companyStore(envVar, fileName)` (or `storeRef` +
  `editStore`), and add its `pick(envVar, fileName)` line to **`instanceStores()` in `reset.ts`**. That one
  list feeds the wipe, the boot restore, the mirror and the backup; `tethr-stores.test.ts` fails when a
  defined store isn't in it.
- **The mirror** (`store-mirror.ts`, table `tethr_store_mirror`: key = the store's file name, value = its
  whole content): written after every store write; a failure is logged and the next write (and the hourly
  backup) tries again. The files stay the working copy; the mirror is what the database backup carries.
  - **Boot** (`boot.ts prepareTethr`, **awaited in `server/src/index.ts` before anything is served or
    scheduled**; never under tests): every store whose file is missing, empty or unreadable is restored from
    its row, then every store file is sent to the mirror (an install from before the mirror is covered from
    its first boot). A file that can be read is never changed. A store file deleted by hand comes back at
    the next boot; to empty a store, write `{}`.
  - **The built-in memory files and learned skills** (`hermes/memory-mirror.ts`): one row per file, key
    `file:memory/<company>/<path>`, value `{ text }`; a company's rows are made to match its folder after
    every change tethr makes there (`memory-layer.ts mirrorBuiltin`), and boot writes back a mirrored file
    that is missing. Dated side copies aren't mirrored. Hermes's own profile folder is outside this.
- **Backups** (`backup.ts`, started from boot, never under tests): once an hour, and on `POST
  /tethr/admin/backup`, one zip `tethr-stores-<time>.zip` (the store files under `stores/`, the built-in
  memory folder under `memory/`, `manifest.json` with sizes and SHA-256) beside core's database backups
  (`TETHR_BACKUP_DIR` overrides), kept seven days, never deleting the newest. With **`TETHR_BACKUP_COPY_DIR`**
  set, the newest database backup and the newest archive are copied there (the folder must already exist: a
  synced folder that isn't mounted is never created; **a folder a chat can read, inside 00 Tethr or the chat's
  workspace, is refused**), and only tethr's own old copies are pruned. **Only companies that still exist** are
  archived and mirrored (`liveCompanyIds`; everything when the database can't say). A scheduled copy that fails
  raises one alert (`backup_copy_failed`), and again only after a copy has worked. Status is
  read from the folders (`backupStatus`). Integrations → **Backups** (`settings/BackupCard.tsx`,
  `lib/tethr-backup.ts`): last backup time and place, the copy, a plain warning while nothing has left the
  computer, Back up now, and each lost store with "I've checked, carry on".
  - Routes (`routes/tethr-stores.ts`, **instance admins only**): `GET|POST /tethr/admin/backup`,
    `GET /tethr/:c/stores/lost`, `POST /tethr/:c/stores/:name/clear`.
- **Turns that survive a restart** (`assistant/restart.ts`, called by boot in place of the old reaper):
  - A **person's message that was still waiting** (a `queued` row with no `sourceKey`) goes back in its
    chat's queue, oldest first, and runs (`runner.resume`), once the server answers on its own address.
  - A **person's message that was running** is failed with `TURN_CUT_OFF_ERROR`; the runs route marks it
    `cutOff` and the chat shows **Send again** (`chat/send-again.tsx`, `POST /tethr/:c/chat-turns/:runId/
    resend`, people only, once: the claim is one conditional update). It runs **as the person who sent it**,
    never as whoever tapped (`assistant/retry.ts sendAgain`, the limit card's rule too).
  - **Boot recovers only the runs opened before this process started** (`restart.ts processStartedAt`): a
    message a person sends while boot is still going is never taken for one the restart cut off.
  - A turn that would have answered in **Slack** posts one line there saying it was cut off; a waiting Slack
    message still answers in Slack. The reply target is kept in `tethr_turn_slack_targets` while a turn is
    open (the runner writes it on enqueue and drops it when the turn answers).
  - **Turns tethr started itself fail closed** (tasks, check-ins, approval follow-ups, private turns, study
    steps): their prompt or their waiter lived in memory only. Never requeue a `chat-system` or
    `tethr-study` row.
- **Schedules missed while the server was off** (`missed-schedules.ts`, in `prepareTethr`): core's scheduler
  fires an overdue trigger once at its first tick, however old. Before that tick, each overdue schedule of
  a tethr agent is sorted: missed within six hours stays due (core runs it once); older, or its agent is
  paused, or the agents are paused, moves to its next time without running (activity
  `tethr_schedule_skipped`). A paused routine is never touched. It runs at boot only: a Mac that slept keeps
  its process, so core's own tick still fires an old miss on wake.
- Tests: `tethr-stores.test.ts` (28: the reader and each fail-safe, the mirror, boot from a realistic set
  of files with every file byte-for-byte unchanged, memory files, the archive, retention and the copy, admin
  guards, restart with a fake Claude and a fake Slack, the missed-schedule chain through core's tick),
  `tethr-chats.test.ts` (the corrupt-file case), UI `lib/tethr-backup.test.ts` (4),
  `settings/BackupCard.test.tsx` (4), `chat/send-again.test.tsx` (2).

## Health, alerts and the host (phase 34, 2026-11-12)

The second half of Phase 34 (`tasks/enhancement-2026-11-12.md`, Finding 5, items 4 to 6). Monitoring used to
see the database and core's heartbeat only, server errors never reached Slack, the container image couldn't
run today's chat, the ops docs described the first engine, and several small security items were open.
No migration, no new store. DECISIONS "Phase 34 decisions, second half". **Nothing here was built as an image,
deployed, or run against Slack**: MANUAL-STEPS C6j to C6l are the first real checks.
- **Deep health sees the chat.** `GET /api/tethr/health/deep` (the same route; public, like `/api/health`)
  answers 200, or **503 when any check is bad**, with `{ ok, status, db, lastHeartbeatAgeSec, checkedAt,
  checks: [{ key, name, status, detail }] }`. A warning never makes a 503. The answer is kept 10 seconds.
  - The checks are pure functions (`server/src/tethr/health/checks.ts`); `observability.ts` gathers what they
    need (`gatherHealthFacts`, `checksFrom`, `deepHealthCheck(db, { fresh })`). Each is ok / warn / bad and
    **one plain sentence with counts and states only: never a path, a name, an email or anything someone
    wrote** (the address needs no sign-in).
  - `database`; `claude_cli` (the file the chat would run is looked for with core's `ensureCommandResolvable`,
    `TETHR_CLAUDE_CODE_BIN` honoured; **never run**); `brains` (read through phase 32's `listLogins`, `activeHolds`,
    `keyBudgetHold`, `allBrainsOut`: every login signed out with no key is bad; a hold warns, **even when
    every brain is out**, since it lifts by itself and phase 32 already tells the admins); `chat`
    (`chatTurnCounts`: finished runner turns in 30 minutes; a turn a usage limit stopped or a restart cut off
    is not a failure, a card row is not a turn; bad at three or more failures that are at least half);
    `slack` (`slackSocketState()` in slack.ts: Socket Mode connected, or a signing secret set for Events);
    `drive` (only when `TETHR_MIRROR_DIR` is set); `stores` (a lost store that still fails safe at any
    company; the mirror connected); `backup` (none yet, over 90 minutes, over 3 hours, no copy off the
    machine); `agents` (paused). What needs the database is left out while it is down.
  - Railway's and Docker's own health checks stay on `/api/health`: deep health goes 503 for things that
    should page a person, not fail a deploy.
- **Alerts that reach people** (`health/alerts.ts`): one bell **for the admins** (`to: { admins: true }`) in every
  company and, **only once an admin switched it on**, one post in tethr's Slack channel, **at most once per kind
  per hour** (`shouldAlert`, in memory). The switch is the Health card's "Post alerts to Slack" (`alertsToSlack`
  in Integrations, read from the file so it works with the database down; on when any company's admin turned it
  on); **off by default, nothing posts to Slack until then** (server errors too: before this build they never
  left the bell). Kinds: `chat_failures` (three turns failing within ten minutes), `backup_failed`,
  `backup_copy_failed`, `store_restored` / `store_lost`, `check_bad`, `server_error`.
  - **An alert never carries content.** There is no free-text alert: each is made by a builder that takes a
    count, a check's own sentence, a store's file name or an error's class (`chatFailuresAlert`,
    `backupFailedAlert`, `storeAlert`, `checksBadAlert`, `serverErrorAlert`). An error's own words go to the
    server log only.
  - The watcher (`health/watch.ts startHealthWatch`, from boot, each minute, never under tests): a check must
    be **bad three ticks in a row** before it alerts (a restart or a reconnect isn't news); an alert the
    throttle holds back waits for the next tick, so nothing is dropped; a check that recovers can alert
    again; the chat check has its own alert and never alerts as a bad check.
  - Sources: the watcher; `startBackups(onFailure)` (backup.ts `scheduledBackup`); the stores' loss listener
    (store-mirror.ts `announceLostStore`: the store's own bell as before, plus the Slack post); and
    **server errors**: `reportServerError` (the classic heartbeat) and the last middleware on tethr's router
    (`routes/tethr-errors.ts`: any tethr route that throws; the route's pattern, never the address; a 4xx
    refusal is not an error). Before this, server errors were reported from the classic adapter only and
    without the Slack flag, so they never left the bell.
  - The bell is for the admins (phase 33's recipients; it used to reach everyone at the company).
- **Slack safety** (security audit M6 and a low):
  - `verifySlackSignature` **refuses when no signing secret is set** (it used to pass). Socket Mode never used
    that address and needs no secret.
  - **Only a decision word decides a card** (`slackDecisionIntent`): approve, approved, accept, accepted,
    apply, confirm, confirmed; reject, rejected, deny, denied, decline, declined, discard, cancel; alone or
    leading a reply of at most six words with no question mark. "ok", "yes", "sure", "do it", "lgtm" and "no"
    are ordinary messages. `isAffirmative` ("yes") still confirms only the classic engine's wipe prompt.
  - Pause and resume from Slack were already an admin's (phase 31); a test here proves the refusal.
  - **Text a model or a person wrote is never Slack markup.** `postSlackMessage` runs `safeSlackText` on the
    text and on every mrkdwn text in the blocks: every `<...>` is escaped unless it is tethr's own (a member
    mention `<@U…>`, or a link whose address starts with `PAPERCLIP_PUBLIC_URL`). `toSlackMrkdwn` escapes
    `&`, `<`, `>` first (`escapeSlackText`; a `>` that opens a line stays a quote; safe to run twice) and
    writes a Markdown link as `text (url)`. A new place that posts to Slack goes through `postSlackMessage`.
- **The request log** (`server/src/tethr/log-safety.ts`, wired by one line in core `middleware/logger.ts`:
  `redact: REQUEST_LOG_REDACTION`): cookies, `set-cookie` and the sign-in headers are replaced; a request's
  body and query are kept as their **shape** (field names, kinds and sizes, never values; a field named like
  a secret isn't described); a failed query keeps its statement and drops its values, in the error fields and
  in the log line's own message (`requestErrorMessage`, one more line in core's logger). The address is still
  logged with its query string. `log-safety.ts` imports nothing (the logger loads it first).
- **Size limits** (`server/src/tethr/message-size.ts refuseTooLong`, one line per route, 413 with a plain
  sentence): a chat message 40,000 characters (`POST /chats`, `/chats/:threadId/messages`, `/route`; the same
  as the queued-message edit), an answer's comment 2,000 (it used to be cut silently), a decision's note
  4,000. A card comment already refused at 4,000.
- **"Send again"** (`routes/tethr-stores.ts`) asks the rights map: the `work` right, and the sender or an
  admin (`canChangeMessage`). The backup and lost-store routes stay with the instance admin.
- **The container** (root `Dockerfile`): the Claude CLI is pinned (`ARG CLAUDE_CODE_VERSION=2.1.252`, the
  version the gate was last checked against; it was `@latest`); `ARG INSTALL_TETHR_DOC_TOOLS=true` adds
  poppler (`pdftotext`) and Playwright's own headless Chromium (`documents.ts` launches it with no path, so a
  system Chromium wouldn't be found) under `PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers`, outside the
  `/paperclip` volume. `railway.toml`, `RUNBOOK.md` and `MIGRATION-NOTES.md` were rewritten for today's
  system: what lives in Postgres and what in the instance folder, that a Volume at `/paperclip` is required,
  the company key as the way to sign in on a server, what an always-on Mac needs, Tailscale or the hosted
  address with real sign-ins.
- **The core-changes table** (DECISIONS.md) now names all 98 upstream files the fork changed (70 were
  missing, 45 of them wording only). The command to check it again is written there.
- **UI:** Integrations → **Health** (`settings/HealthCard.tsx`, `lib/tethr-health.ts`), under Accounts and
  usage, outside the admin fieldset (it is read-only and everyone may see it): one line when all is well,
  what fails first and then what needs a look with each sentence, "Show all", "Check again", refreshed every
  minute. A 503 with the checks is an answer, not an error (`fetchHealth`). Its one setting, "Post alerts to
  Slack", is a switch for admins and a line for everyone else (`slackAlertsLine`).
- **Keep true:** nothing new posts to Slack unless an admin switched alerts on; a health sentence and an alert never carry a path, a name or content; a new alert is a new
  builder in `alerts.ts`, never free text; a new background job that can fail quietly raises one; a new
  check is a pure function in `checks.ts` plus its fact in `gatherHealthFacts`; anything posted to Slack goes
  through `postSlackMessage`; a new route that takes a person's words calls `refuseTooLong`; a new header
  that proves who is calling joins `SECRET_REQUEST_HEADERS`; a new core file change gets its row.
- **Not done / not verified:** the image was never built (Playwright's `--with-deps` on Debian trixie is
  unproven); a production build as a service on a Mac was never run; no alert was posted to a real Slack; the
  Health card was checked in tests, not in a browser; the dependency updates the audit flags are listed in
  MANUAL-STEPS C6m and not made; the spend cap's check-and-record race (audit M9) and the other open
  mediums and lows are untouched.
- Tests: `tethr-health.test.ts` (39: each check's ok, warn and bad; the route's 200 and 503 and that it names
  no path; chat turn counting; alert wording, throttling, and that an alert never carries content; a
  throwing route, a failing backup, a restored store; the watcher's three ticks, the held-back alert and the
  recovery; the Events address without a secret; "ok" not approving; pause from Slack refused for a member
  and a stranger; Slack escaping; the request log through a real pino and pino-http; the size limit on
  five routes), `tethr-slack.test.ts` (decision words, the link form, the signature), UI
  `lib/tethr-health.test.ts` (5), `settings/HealthCard.test.tsx` (4).

## Full ads control, Slack worth reading, agents open their chat, links (phase 35, 2026-11-17)

Mark after a week of use: the ads agent "couldn't" edit a URL and handed him a checklist; "The slack messages
are basically useless... feels like spam"; sidebar agents should open their chat; drop the side-chat badge;
links in recommendations and a browser inside the desktop app. Plan: `tasks/phase-35.md`; DECISIONS 35A.1 to
35.1. No migration. Built in three lanes and merged.

**Ads (35A).** Agents read everything in Google Ads and change, in place, what an account manager changes
through the API. The limits are unchanged: nothing is deleted (pause instead), every click goes to https on the
company's own domains (subdomains like `www.` count), only budgets and turning a campaign on raise planned spend.
- **Read:** `google_ads_report` views `ads` (every ad: status, review, final and mobile URLs, paths, headlines
  and descriptions with pins, suffix, template, custom parameters, clicks and conversions), `settings` (the
  account, then each campaign: bidding, budget, networks, dates, URL options, locations with names, languages,
  schedule, device bids), `assets` (links at every level with `asset_id`). Views in `tools/google-ads-views.ts`.
  Two read tools on the Google Ads connector (`GOOGLE_ADS_READ_TOOLS`): `ads_query {query}` (one GAQL SELECT,
  `checkSelect`, 200 rows / 40,000 characters) and `ads_find_location` (geoTargetConstants:suggest). Class
  `read`: any mode but Off; they taint the thread.
- **Change** (`ads_change`, builders in `tools/google-ads-edits.ts`, shared checks in `google-ads-input.ts`):
  `update_ad` (AdService update through `adOperation`: the ad keeps its history; Google reviews it again; a
  headline or description list replaces the whole list), `set_url_options` (account via `customerOperation`,
  campaign, ad group), `set_keyword_url`, `set_ad_group_bid`, `add_sitelinks` / `add_callouts` /
  `add_structured_snippet`, `pause_asset_link` / `enable_asset_link` / `unlink_asset` (the link, never the
  asset), `target_locations` / `exclude_locations` / `remove_locations` (never the last targeted place),
  `add_ad_schedule` / `remove_ad_schedule`, `set_bid_adjustment`, `set_device_bid`, `set_bidding`,
  `set_networks`, `set_dates`. A match type change and any remove or delete action are refused with what to
  do instead.
- **Keep true:** a blank field changes nothing (taking something off is `clear: [...]`); a tracking template
  starts with `{lpurl}` or stays on the company's site; `mergeUpdates` runs before every mutate (Google refuses
  two changes to one resource in a request); every new action names its subjects (`adsSubjects`) and carries a
  change summary; `assess` counts only budgets and turning campaigns on; **every new request shape passes
  Google's validateOnly on the real account first** (all of these did, 2026-11-17; nothing was changed).
- The Google Ads Connections line and blurb say it can do all this and must never hand a person a checklist
  for something its tools can do.
- Tests: `tethr-ads-control.test.ts` (30), `tethr-autonomy.test.ts` (+1: the www. fix from the gate to the
  change feed).

**Slack (35B).** Slack gets finished work and real decisions, and nothing else. This replaces the per-card
approval DMs, the question pings and the report DMs described in earlier sections.
- **No noise, stopped at the source:** no receipt when an approved action finishes (`AgentReport.afterApproval`),
  no report for a daily limit, a pause or a missing connection (`team-report.ts FINISHED_WORK`), no "filed:"
  ping, no per-card DM (`dmOverseer`, `approvalDmText`, `questionDmText` are gone), no "On it".
- **One message per ask** (`slack-chat.ts`): "Working on it…" (`SLACK_PLACEHOLDER`) is posted at once and
  edited into the answer (`chat.update`), waiting cards under it, the turn's files attached; overflow continues
  in the thread; a failed edit posts as before. A tainted channel answer turns the placeholder into the "sent to
  you directly" note. `SlackReplyTarget.placeholder` is never copied into a card's `meta.slack`.
- **One living "waiting on you" DM per person** (`slack-waiting.ts`, store `tethr-slack-waiting.json`): what
  Needs you shows them as theirs, one line each (`waitingLine`): a card with its amount and `approve 4037 /
  reject 4037`, a question with its words, choices and `4037 yes` / `4037 2`, a connection card, a checklist's
  title. Stores fire `waitingChanged(companyId, { loud })` (`waiting-events.ts`). Loud items wait about a minute,
  then the old message is deleted and a fresh one posted; anything else edits in place; empty says "Nothing
  waits on you in tethr right now." Questions are answered from Slack through `answer-question.ts
  answerQuestionAs`, the same path and rights as the app.
- **Finished work arrives as work** (`team-report.ts`): a report goes to Slack only with files, something
  waiting on its person, or urgency "now" (a 26.4 hold still wins): the agent's name, one sentence, what waits,
  a link. Its files are attached (`slack-files.ts prepareForSlack`: at most 5, 20 MB each, Markdown as PDF,
  text and Office files screened with `needsPersonReason`, never from a sealed room, never into a channel from
  a tainted chat). Uploads (`slack-client.ts`: `files.getUploadURLExternal` + `files.completeUploadExternal`)
  escape their comment like every post. Without `files:write` the text goes alone naming its files and Health
  warns (MANUAL-STEPS C6p).
- In Slack a `[label](/path)` link goes to `PAPERCLIP_PUBLIC_URL` + path (just the label without one) and a
  `files/…` link is its label (`slack.ts slackLinkWords`).
- **Keep true:** a new Slack sender goes through `postSlackMessage` or `slack-client.ts`; a title is never put
  between `*` markers; a new thing that waits on a person fires `waitingChanged`; a file goes to Slack only
  through `prepareForSlack`.
- Tests: `tethr-slack-waiting.test.ts` (5), `tethr-slack-chat.test.ts` (+8), `tethr-team.test.ts` (report rules
  and files), `tethr-health.test.ts`, `tethr-slack.test.ts` (+1); helper `__tests__/helpers/fake-slack.ts`.

**The app (35C).**
- **Sidebar agents open their chat** (core `SidebarAgents.tsx`, `lib/tethr-agent-tree.ts agentChatHref`,
  `isAgentChatActive`): a team agent's row goes to `/chat?chat=<threadId>`, @tethr's to `/chat`, highlighted
  while open; its menu gains "Agent page". A classic agent, or one whose configuration this sign-in can't read
  (core hides `adapterConfig` without `agents:create`), keeps its agent page.
- **No side-chat count** on the chats button (`chat/chats-toggle.tsx`).
- **Links in tethr's words** (`lib/tethr-links.ts tethrLinkTarget`, `components/tethr/TethrLink.tsx`,
  `TethrMarkdown.tsx`; core `MarkdownBody renderLink`), everywhere tethr's Markdown is drawn: a `/path` (or an
  address on tethr's own origin) navigates in the app; `files/…` opens in the chat's side panel (`GET /chats`
  `filesPanelRoot`; plain text without a Drive); other http(s) addresses open in a new tab; anything else is
  plain text. CLAUDE.md **v13** "Talking with the team" and `agentIdentityText` tell tethr and its agents to
  link where they point and never make up an address; `teamContextText` gives each agent's chat path.
  Checklist steps take an optional `url` (https, public host, `checklists.ts checklistUrl`); the card shows
  "Open <host>".
- **The desktop app's browser panel** (local-only `scripts/tethr-launcher/BrowserPanel.swift`): beside the
  page, back / forward / reload / an address field / "Open in your browser" / close, width remembered, tethr's
  theme. External links the tethr page opens land in it; ⌘-click or "Open Links in tethr" off sends them to the
  default browser. View → Browser; ⌘L and ⌘[ ⌘] inside it. **Invariants:** its own persistent website data, no
  message handlers or user scripts, top-level pages http/https only and never tethr's own address, pop-ups load
  in the panel with no opener, camera and microphone denied; a tethr page can ask for a page only through
  `tethrApp {browser: {open: "https://…"}}` from its own main frame (`isAppURL`).
- **The launcher's Slack online/offline posts are off by default** (Tethr menu → "Post to Slack When tethr
  Starts and Stops").
- **Keep true:** a new place that draws tethr's Markdown uses `TethrMarkdown` (or `TethrMarkdownAnchor`); the
  browser panel never gets a message handler, never returns a new web view from `createWebViewWith`, never
  loads tethr's own address.
- Tests: server `tethr-links.test.ts` (6), `tethr-checklists` (+2); UI `lib/tethr-links.test.ts` (7),
  `TethrLink.test.tsx` (3), `chat/checklist-card.test.tsx` (2), `chat/chats-toggle.test.tsx` (1),
  `SidebarAgents.test.tsx` (+5), `lib/tethr-agent-tree.test.ts` (+2).

**Not verified:** nothing ran against real Slack (posting, editing, deleting, uploads) or in the rebuilt
desktop app; no real chat turn has written links yet. Checked on a throwaway with the stand-in CLI: sidebar
rows open their agent's chat and highlight, no badge, an answer's in-app, web and refused links.

## Brand lock — "Smoked Glass" (any UI work; reskinned 2026-11-07)

Frosted panels floating over warm ink: the Aina glass card + Oura's calm and big light numbers
+ Vercel's type and hairline precision. Still monochrome at heart.

- **Type:** Geist + Geist Mono, weights 200–500 (no bold/extrabold). Page titles `tethr-display`
  (thin, tight); figures `tethr-figure` (Geist 200, tabular); micro labels `tethr-eyebrow` /
  `<MonoTag>` (mono, spaced caps).
- **Color:** warm neutrals only — Night ground `#0B0A09`, Day ground `#E9E7E3`; the primary is
  the brightest neutral (bone on Night, ink on Day). No brand hue. Color appears **only as 6px
  status dots, one meaning each**: ok (published/approved/done) · warn (awaiting review / near
  cap) · changes (amber ring) · bad (rejected/failed) · live (running, pulses) · idle (queued/
  draft/on request) · paused (hollow ring). Use `StatusDot` / `statusTone()` in `primitives.tsx`
  — never raw amber/emerald/cyan classes.
- **Surfaces (4 layers):** L0 ground (soft overhead light + grain, `body::before/after`) · L1
  `tethr-panel` frost (page panels/cards/rows — translucent, hairline, **no blur**) · L2
  `tethr-glass` (blur 24 — ONLY things that float or ask for attention: menus, popovers,
  approval cards, composer) · L3 `tethr-glass-heavy` (dialogs). Reading/working windows (the
  Drive Finder, Quick Look) use **`tethr-window`** — opaque, never see-through. **Floating
  shell (desktop, matches the reference artifact):** a 12px gutter around and between a
  rounded (16px) glass sidebar panel — workspace switcher as an org card, account row at its
  foot — and a rounded (14px) glass top bar with a sentence-case title; page content lines up
  with the bar. The page ground is `--tethr-ground` (Day `#d9d6d1`, the reference's app stage),
  a shade under `--background`, so panels read as surfaces. Phones keep the edge-to-edge
  drawer layout. **Radius scale:** upstream `index.css` pins `--radius-lg/-xl` to 0 inside
  `@theme inline` (baked into the utilities), so the theme restates `.rounded-lg` (12px) and
  `.rounded-xl` (14px) in its `utilities` layer — don't remove that block or ~240 core cards
  go square again. **Never put `backdrop-filter` on a scrim
  whose child is glass** — a blurred parent cuts off the child's blur and the sheet turns
  see-through (the old viewer bug); scrims use `tethr-scrim` (dim only). 1px rims with
  a lit top edge; radius 14px panels, 10px fields, pill buttons (`tethr-btn` + `-primary/-glass/
  -ghost/-danger`). Wells: `tethr-inset`. Empty states: `tethr-empty`. Budgets: `BudgetRing`
  (Oura ring) / `BudgetBar`.
- **Entrance animations that touch `filter` fill `backwards`, never `both`/`forwards`:** in
  Chromium a held animation on `filter` keeps the element a backdrop root, so every glass surface
  inside `<main>` stopped blurring (the chat drawer read as clear glass over text). Keyframes end
  on `filter: none`.
- **Gradients:** only the ambient ground light and the reeded `tethr-reeds` texture (Console hero
  + empty states). No emoji. Product name lowercase **"tethr"** (logo lockup still TBD).
- **Phones and touch (UI pass, 2026-11-08):**
  - upstream `index.css` gives every button/input a 44px min-height on touch screens, **unlayered**, so no
    Tailwind utility can undo it. Switches opt out with `data-slot="toggle"`; compact controls that size
    themselves for touch (`pointer-coarse:h-9 …`) add **`tethr-touch-sized`** (tethr-theme.css).
  - The phone bottom bar (`MobileBottomNav.tsx`, core, logged in DECISIONS.md) is Chat · Growth · Queue ·
    Drive · Issues.
  - Rendered documents (Queue preview, Memory, Drive reader) use **`tethr-doc-md`**; chat answers use
    `tethr-chat-md`. Both exist because upstream's unlayered `.paperclip-markdown` (15px, 600-700 headings)
    beats Tailwind sizes. No new 9px text: 10px is the floor.
  - The Drive's `Finder` fills its parent (a flex column with a height), so a note above it can't push it
    off screen. Growth's "waiting on you" counts the Queue's pending items, not only tasks in review.
  - **Phone pass (2026-11-09, Mark on his iPhone):**
    - **Text fields are 16px on touch screens** (tethr-theme.css, unlayered). Under 16px, iPhone Safari zooms
      into the field when it's tapped and stays zoomed, which pushed the top bar and tabs off screen. Never
      undo this with a smaller field size on phones.
    - **No bottom tabs on phones** (Mark: "the hamburger menu does just fine"): `Layout.tsx` no longer renders
      `MobileBottomNav` and the phone bottom padding is 1.5rem + the safe area (DECISIONS.md core row).
    - **The chat is a fixed frame on phones** (`chat/phone-frame.ts` `usePhoneFrame`). It runs from under the
      top bar to the bottom of the screen (home-bar inset as padding), or fills the visible area above the
      keyboard (`visualViewport`). Only the messages scroll. Core's phone layout scrolls the whole page, so
      the keyboard left the composer mid-screen. The frame measures an empty anchor where the chat would
      start (state, because the loading view renders without it) and is **portaled to `document.body`**: the
      shell's entrance animation puts a transform on `<main>`, which would carry a fixed frame with it.
    - On phones the chat's controls (chats, where you are, start over, the setup pill) are a row above the
      messages; on wider screens that row is `contents` and they float as before.
    - Round icon buttons opt out of the 44px touch height (`tethr-touch-sized` + `pointer-coarse:h-8/10`) so
      they stay circles; pill buttons keep 44px.
    - The theme control is one button (Auto → Day → Night) on phones.
    - **On a phone, Enter makes a new line** (Mark, 2026-11-10); the arrow sends. `lib/tethr-composer.ts`
      `enterSends`: a touch screen with no fine pointer → never sends; a computer → Enter sends, Shift+Enter is
      a new line; never mid-composition. Used by the chat composer, the queued-message editor and card replies.
    - Notifications fit the phone (`min(24rem, 100vw - 1rem)`); long links wrap, nothing scrolls sideways.
  - **The bell asks only while a card is open:** the notifications list carries each Queue item's
    `outputStatus` now (`notify.ts withOutputStatus`), and "needs you" shows only for gated / changes
    requested. Before, a withdrawn or decided card kept saying "needs you".
  - **A chat turn calls tethr on its own address** (`self-url.ts selfApiUrl`: the loopback listener;
    `TETHR_HOOK_URL` overrides), never `PAPERCLIP_API_URL`. The server sets that from
    `PAPERCLIP_ALLOWED_HOSTNAMES`, so starting tethr with an ngrok host allowed sent every hook call to the
    tunnel host, and the chat said its tools weren't reachable.
- **Theme:** Auto (follows the computer/phone — the default) · Day · Night, via
  `TethrThemeSwitch` (top bar) and the account menu. `paperclip.theme` stores
  `system|light|dark`; `ThemeContext` exposes `preference/setPreference` + the old API.
- **Where:** edit the brand only in `ui/src/styles/tethr-theme.css` (tokens + slot overrides
  unlayered; the `tethr-*` vocabulary inside `@layer components` so Tailwind utilities still
  win), `ui/src/components/tethr/primitives.tsx`, `ui/src/lib/brand.ts`. Core pages get the brand
  through tokens + `[data-slot]` selectors only. Light + dark + mobile on every change.
- Proposal page (reference visuals): https://claude.ai/artifact/VK1s3mFrGkdsRsJB9muHiu

## Hard boundaries (never cross)

- **Never touch PHI / clinical systems / the website's medical-content correctness.** Tethr is marketing/distribution only. Medical *content* decisions are a licensed-human domain — structural/technical findings only.
- **Outward actions follow the Integrations modes** (Mark's decision, 2026-11-07 — replaces "internal-only output"; widened 2026-11-10). An outward connector action runs according to that connector's mode on the Integrations page: **Auto** or **Approval required**. Under Auto, **money, outside people and deletes ask by default; each can be made automatic per connector** (its autonomy settings), spending only under a monthly cap tethr checks before every call. **Anything medical always asks. Never PHI.** Ad accounts never delete (pause instead), and ads only point at the company's own domains. Nothing auto-merges; no medical content decisions ever. The compliance gate (`server/src/tethr/gating.ts`) still hard-blocks `medical`/`public`/`spend`/`pr` outputs behind a core `approvals` row — there is no advisory bypass. Keep it hard in every phase.
- **Never modify the live Drive engine** at `05 Marketing /Claude Marketing/` — it's the current production system, retired workflow-by-workflow in Phase 5, **read as reference only, never edited**. Same for `05 Marketing /Command Center/` originals (copy, never move).
- **Never modify `terraform/`** — the preserved Azure path (hosting is Railway-first now; Azure stays in-repo as the future migration).
- **Every autonomous agent keeps its stated budget cap.** Any phase adding autonomous runs states a per-agent cap. Caps are enforced by core `budget_policies` + `cost_events` hard-stops.
- **Secrets are never committed** — env vars only; `.env.example` has blanks for every knob.
- **Never push or merge automatically.** Commit locally per phase; a human pushes/merges.

## Working conventions

- **Plan first.** Each phase: write the plan to `tasks/phase-N.md` before executing. Under the RUN-ALL meta-prompt the plan is written then executed without an approval pause **except at hard gates** (below); the standalone phase files use an explicit approve-between-prompts flow.
- **Commit per phase** on `tethr-buildout`: `phase N: <summary>`. Run `pnpm test` and fix Tethr regressions before moving on.
- **Delegate read-heavy exploration** (large source reads, log analysis, external-repo audits) to subagents to protect context.
- **Keep this file current.** Anything a future session needs → add it here.

### Hard gates (stop for Mark; otherwise queue in MANUAL-STEPS.md and skip forward)

1. Anything needing Mark's accounts: `railway login/init/up`, Slack app creation, setting `ANTHROPIC_API_KEY` / `SLACK_BOT_TOKEN` / `POSTHOG_API_KEY` / `CC_PASSWORD` on Railway.
2. The **first real Slack post** to `#scout`, the **first live-LLM spend**, and **enabling any heartbeat** — each needs one explicit "go".
3. Phase 5 **parity judgments** (only Mark judges output parity) and **pausing laptop crons** (only Mark touches the laptop).

At a gate: print the exact commands / dashboard steps, add them to
`docs/tethr-buildout/MANUAL-STEPS.md`, and skip forward to unblocked work.

## Buildout status (keep updated each phase)

| Phase | Name | State |
|---|---|---|
| 0 | Repo ground truth & Scout audit | **built** (this commit) |
| 1 | Deploy Tethr to Railway | code-ready; blocked on Railway account |
| 2 | Slack: real senders + inbound surface | **code built** (sender + recommendation format + inbound events, 14 tests); blocked on Slack app **A2** |
| 3 | Go live with Claude (supervised) | **code + safety built** (budget cap now enforces; 8 safety/pricing tests); blocked on `ANTHROPIC_API_KEY` **B1/B2** |
| 4 | V1 recommendation loop (Sentry → #scout → @Cursor → PR) | **code + tests built** (auditor, 4 checks, dedupe, seeded paused); needs P2/P3 live + Cursor **B3** |
| 5 | Migrate laptop workflows | pending; parity/cron gates are Mark's |
| 6 | Memory upgrade (dedupe) | **built + tested** (`published-memory.ts`, publish-record hook, routing warning, seed endpoint, ADR-0002); corpus backfill is 1 manual step |
| 7 | Command Center → cloud | pending; source in Drive, not repo |
| 8 | Error-patching agent (Pulse / PostHog) | **code + tests built** (3 rules, PHI denylist, seeded paused); blocked on `POSTHOG_API_KEY` **C2** + fill config |
| 9 | Observability, budgets, access control | **built** (error→#scout throttled, deep health route, weekly spend digest, RUNBOOK; auth = core better-auth, 3-user setup) |
| 10 | Scale review vs $1M-no-hiring | excluded (needs steady-state data) |
| 11 | Clean slate: one coordinator (@tethr) | **built + tested** (`seed/tethr-core.ts`, router resolution, Slack thread answers, 8 tests); old org archived not deleted; Slack app rename = manual **A2** |

**Since that table (2026-11-12 to 15):** the "tethr for a team" plan, `tasks/enhancement-2026-11-12.md`,
is built and merged into `mark-sandbox`: phases **29.1** (model, effort, cost meter), **30** (one
truth), **30b** (the live team map), **31** (identity and roles), **32** (the company key, personal
logins, limits), **33** (each person's own chat, notifications with a recipient, connections with an
owner) and **34** (stores, backups, restart-safe work; health, alerts and the host). Each has its own
section above. Five security reviews and a finishing-quality review followed, every High and Medium
finding fixed: `tasks/security-audit-2026-11-13.md`, `tasks/quality-audit-2026-11-13.md`. Nothing was
run against the real Claude, Slack, Stripe or Google; the manual steps C6g to C6o are the first real
checks. Nothing is pushed.

**Phase 35 (2026-11-17)**, built and merged into `mark-sandbox`: full ads control, Slack worth reading
with real files, agents open their chat, links and the desktop browser panel (its own section above).
Mark's steps: MANUAL-STEPS C6p to C6r.

**Phase 36 (2026-12-01)**, built and merged into `mark-sandbox`: PostHog stops asking (connections tell the
truth) and tethr's own Claude sign-in for the Team account (its own section above). Mark's steps: C6s, C6t.

Full run instructions: `docs/tethr-buildout/RUN-ALL-PROMPT.md`. Remaining human actions
(the deliverable Mark cares about most): `docs/tethr-buildout/MANUAL-STEPS.md`.
