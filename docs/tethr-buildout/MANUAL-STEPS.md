# Tethr buildout — manual steps for Mark

**Regenerated: 2026-07-09 · everything buildable-without-your-accounts is built.**

This is the one list of everything that needs *you* — an account, a card, a dashboard click, a
"go", or a file only you can reach. Everything else is done: **8 of 10 phases are code-complete
and committed locally on branch `tethr-buildout`** (Phases 0,1,2,3,4,6,8,9), with the full Tethr
test suite green and **zero Paperclip-core files modified** (merge-safe). Phases 5 and 7 need
inputs only you can provide (below). **Nothing has been pushed to GitHub — you push/merge when
ready.**

Groups are priority-ordered: **(A)** gets your agents talking in Slack fastest, **(B)** unlocks
money / live runs, **(C)** everything else. Clearing **Group A** in one evening puts live agents
in your #scout.

---

## Status table

| Phase | Name | Built | Verified | Blocked on |
|---|---|---|---|---|
| 0 | Repo ground truth & Scout audit | ✅ yes | ✅ tests green, committed | — |
| 1 | Deploy Tethr to Railway | ✅ code (`railway.toml`, build verified) | ❌ deploy | **A1** Railway account |
| 2 | Slack: senders + inbound surface | ✅ code + 14 tests | ❌ token/post | **A2** Slack app · **A3** "go" |
| 3 | Go live with Claude (supervised) | ✅ code + safety + **budget-bug fixes**, 8 tests | ❌ spend | **B1** Anthropic key · **B2** "go" |
| 4 | V1 loop (Sentry → #scout → @Cursor → PR) | ✅ code + 16 tests | ❌ run | **B3** Cursor + enable Sentry |
| 5 | Migrate laptop workflows | ⛔ not built (needs Drive) | ❌ | **C4** Drive access + your parity + cron pause |
| 6 | Memory upgrade (dedupe) | ✅ built + tested, ADR-0002 | ⚠️ backfill | **C5** corpus backfill (1 cmd, optional) |
| 7 | Command Center → cloud | ⛔ not built (source in Drive) | ❌ | **C6** provide source + `data.db` + `CC_PASSWORD` |
| 8 | Error-patching agent (Pulse/PostHog) | ✅ code + 10 tests, PHI denylist | ❌ run | **C1** PostHog key + fill config |
| 9 | Observability, budgets, access control | ✅ built + tested, `RUNBOOK.md` | ⚠️ logins | **C2** Frank/Alec accounts + uptime |
| 10 | Scale review vs $1M-no-hiring | ⛔ excluded | — | needs ~1 month of steady-state data |

Reference: `CLAUDE.md` (how it all works), `RUNBOOK.md` (ops/kill-switches), `tasks/phase-N.md`
(what each phase did), `docs/adr/000{1,2}-*.md` (decisions).

---

## GROUP A — agents in your Slack, fastest (~45 min, one evening)

### A1 · Deploy to Railway (unblocks Phase 1) — ~15 min

`railway.toml` is committed and the server build is verified green. In the repo root:

```
brew install railway                       # or: npm i -g @railway/cli
railway login                              # browser auth
railway init                               # new project, name it "tethr"
railway add                                # choose PostgreSQL
railway variables --set PAPERCLIP_MIGRATION_AUTO_APPLY=true \
                  --set SERVE_UI=true \
                  --set BETTER_AUTH_SECRET=$(openssl rand -hex 32) \
                  --set DATABASE_URL='${{Postgres.DATABASE_URL}}'
railway up                                 # builds the Dockerfile, deploys
railway variables --set PAPERCLIP_PUBLIC_URL='https://<railway-domain>'   # after it prints a URL
```

**Do NOT set `ANTHROPIC_API_KEY` yet** (mock LLM this phase). First visit creates your admin
login (authenticated/private by default; accounts persist in Postgres). Fallback if that flow
misbehaves headless: `--set PAPERCLIP_DEPLOYMENT_MODE=local_trusted` (restore to `authenticated`
before Group C's real logins). **Where:** railway.app + terminal. Full runbook: `tasks/phase-1.md`.

### A2 · Create the Slack app + bot token (unblocks Phase 2) — ~15 min

At **api.slack.com/apps** (uses the Events API against your Railway URL — no Socket Mode):

1. **Create New App** → *From scratch* → your Wandr workspace. **Name it "Tethr"** (App Name
   and the bot's display name under App Home) — tagging `@tethr` is how everyone reaches the
   coordinator. If the app already exists under another name (e.g. "Scout"), rename it there.
2. **OAuth & Permissions → Bot Token Scopes:** `chat:write`, `channels:read`,
   `channels:history`, `files:read`, `app_mentions:read`. **Install to Workspace** → copy the
   **Bot User OAuth Token** (`xoxb-…`).
3. **Basic Information → App Credentials:** copy the **Signing Secret**.
4. **Event Subscriptions:** on → Request URL `https://<railway-url>/api/tethr/slack/events`
   (auto-answers Slack's challenge) → subscribe to bot events `app_mention`, `message.channels`.
5. `/invite @<app>` into **#tethr** (`C0BGK29482J`) — private, so the invite is required.
6. `railway variables --set SLACK_BOT_TOKEN=xoxb-… --set SLACK_SIGNING_SECRET=…` (secrets).

### A3 · Say "go" for the first #scout post — ~1 min

Once the token is set, `SLACK_BOT_TOKEN=xoxb-… node scripts/tethr-slack-send.mjs` drops one
standard-format recommendation into #scout. Run it (or reply "go" in a session where the token
is available). Then test inbound: post a link in #scout tagging the bot → it routes into the
Tethr Queue. Rollback: unset `SLACK_BOT_TOKEN`.

---

## GROUP B — money / live runs

### B1 · Anthropic API key + spend cap (unblocks Phase 3) — ~10 min

Phase 3 fixed two real bugs so budget caps now actually enforce (before, every agent recorded
$0 cost and only Tailwind hard-stopped). Safety is locked by 8 tests. So this is just:

1. **console.anthropic.com → Settings → Limits** → org spend limit **$25/mo** (keep permanently).
2. **API Keys** → create `tethr-railway`.
3. `railway variables --set ANTHROPIC_API_KEY=sk-ant-… --set TETHR_LIVE_FETCH=true`. Restart.
   Leave `SLACK_BOT_TOKEN` unset for the tightest first run, or keep it for a #scout digest.

### B2 · Say "go" for the first live spend — ~1 min

The plan runs a **$0.01-cap stop test** first (proves the hard-stop halts a run), then one real
**$5-capped** Sonar news-scan. Reply "go". Read the cost on the Budgets page. Rollback: unset
`ANTHROPIC_API_KEY` → instant mock revert.

### B3 · Cursor integration + turn Sentry on (unblocks Phase 4) — ~15 min

Sentry (site auditor: meta / JSON-LD / broken-link / GA4+GTM checks, 14-day dedupe) is built,
tested, seeded **paused** with a $20/mo cap.

1. **Cursor** dashboard → Integrations → Slack → connect workspace; default repo = your website
   repo. (Cursor's native feature — Tethr builds nothing for it.)
2. **Preview:** `railway variables --set TETHR_SENTRY_DRY_RUN=true`, then Run-now on Sentry
   (`POST <url>/api/tethr/<companyId>/agents/<sentryAgentId>/run-now` or the Company page) →
   `resultJson.sentry.postedFindings` shows what it would post. Review.
3. **Go live:** set `TETHR_SENTRY_DRY_RUN=false`, confirm `SLACK_BOT_TOKEN` is set, Run-now to
   post the batch, then **enable Sentry's heartbeat** (unpause) for the daily run.
4. In #scout: reply `@Cursor fix this — <one sentence>`. Cursor opens a PR; review on mobile,
   merge. **That merged PR is V1 done.**

---

## GROUP C — everything else

### C1 · PostHog key + fill Pulse config (Phase 8) — ~10 min

Pulse (analytics agent: error spike / dead event / funnel drop, PHI denylist) is built, tested,
seeded paused ($20/mo). To turn it on:

1. **us.posthog.com → Settings → Personal API Keys** → **read-only** key scoped to project
   **361561**; `railway variables --set POSTHOG_API_KEY=phx_…`.
2. **Fill `server/src/tethr/tools/pulse-events.json`** — replace each `FILL_ME` with real event
   names (a couple of critical events + one funnel pair). Marketing events only (clinical names
   auto-rejected). Commit it (config, not a secret).
3. Preview with `TETHR_PULSE_DRY_RUN=true` (Run-now on Pulse), review, then enable its heartbeat.

### C2 · Frank/Alec logins + uptime pinger (Phase 9) — ~10 min

Core ships **better-auth** (the deploy already runs authenticated), so this is account setup, not
a build:

1. Add **Frank** (admin) and **Alec** (viewer) via the app once live. If core has no viewer role
   yet, make all three admins for now (noted in `RUNBOOK.md`). Never print passwords.
2. **Uptime:** see **C6j** (the deep check now covers the chat, Slack, the Drive folder and backups).
3. Optionally schedule the weekly Monday spend summary alongside the daily digest.

### C3 · Backfill published-content memory (Phase 6) — ~2 min, optional

Dedupe is built and every new publish self-records; this only backfills your existing catalog.
When you have `My Drive/tethr/shared/memory-published-articles.md`:

```
TETHR_COMPANY_ID=<wandr-growth-id> TETHR_BASE_URL=https://<railway-url> \
  node scripts/tethr-seed-memory.mjs /path/to/memory-published-articles.md
```

Idempotent. Optionally send `docs/adr/0002-memory-architecture.md` to Frank for the embeddings/
graph call.

### C4 · Migrate the laptop workflows (Phase 5) — needs Drive access + your judgment

**Not yet built — it needs inputs only you have.** This moves the 4 active laptop crons
(blog / briefs / itineraries / analytics) into Tethr heartbeats, one at a time, Sonar first.
For a future Claude Code session to build each migration it needs read access to the Drive
blueprint (`My Drive/tethr/agents/…`, `…/skills/wandr/…`, `engine-inventory.md`) and the live
engine at `05 Marketing /Claude Marketing/` **as read-only reference**. Then per workflow: Claude
builds the heartbeat, does one manual run, and places the output beside the laptop's latest for
**your parity judgment**; only after 3 outputs at parity do **you** pause (never delete) that
laptop cron. **Ads pair (Tailwind/Ledger) is excluded** until the Google Ads/Chrome-headless
question is solved. Nothing here touches the laptop or Drive engine without you.

### C5 · Command Center → cloud (Phase 7) — needs the source + a file

**Not yet built — the app lives in Drive, not this repo.** To migrate it, a future session needs:
(a) read access to `05 Marketing /Command Center/` (`server.py` + `static/`), (b) a fresh
`data.db` at migration time (row counts get verified), (c) a `CC_PASSWORD` you set on Railway.
Then it's copied (never moved) into `apps/command-center/`, Postgres-backed, behind a login,
restyled to the Tethr brand, with the Reddit/Instagram flows preserved. Your laptop copy keeps
running throughout — it *is* the rollback.

### C6 · If the Scout repo turns up — ~2 min

`../scout` isn't on this machine, so Phase 2 built the inbound surface fresh. **If** you have the
Scout repo, clone it to `/Users/markkaram/git/scout` before revisiting Phase 2 so working code
can be reused instead of rewritten. (`docs/tethr-buildout/scout-audit.md`.)

### C6a · Overseer roster — buzz the right cofounder (~2 min, in-app)

**Since phase 23 this also routes agents' reports.** Each agent on tethr's team has an
owner role (tech / exec / growth, inferred from its job); when it finishes work, the owner
gets a Slack DM with the headline and a one-line summary. With no ID for that role it goes
to the admin's Slack ID (setup step 1), else #tethr.

Slack alerts (heartbeat deliverables + things needing approval) route by an
agent's role. Set the three people once, in **Settings → overseer roster**:
**Tech = Frank**, **Exec = Alec**, **Growth & Ops = Mark**. For each, enter their
**Slack member ID** (Slack → their profile → ⋯ → **Copy member ID**, looks like
`U0…`). New agents auto-route by domain (a tech agent → Frank). Until IDs are
set, alerts stay in the in-app bell only. If proactive DMs don't deliver, add the
**`im:write`** scope to the Slack app (OAuth & Permissions → reinstall).

**Now also required for approving from Slack (2026-11-07).** Replying "approve" in a
Slack thread only works for people on this roster (or listed in
`TETHR_SLACK_APPROVER_IDS`). Until your member ID is set, Slack replies "decide it in
the Queue" and nothing is applied — approve in the Queue in the meantime.

### C6b · AI image generation into the shared workspace (deferred; needs your account)

The shared-folder mirror (2026-07-13) can already carry any file bytes; what's missing is a
*generator*. Anthropic has no image-gen API, so this needs a second provider:

1. **Recommended: OpenAI Images (`gpt-image-1`)** — best quality/simplicity for marketing
   visuals (~$0.02–0.19/image). Alternative: Google Imagen (Vertex).
2. Create the account/key yourself, then set `OPENAI_API_KEY` in the instance env.
3. Say "go" in a session: the build is a `generate_image` tool (allowlisted per-agent,
   `spend`-sensitivity gated so every image is human-approved) writing PNGs through the same
   mirror seam into `00 Tethr`. Zero code exists today; it's a one-session add.

### C6c · Jev key for list scoring (phase 19) — ~5 min, needs your account

The chat's `score_list` tool ranks long lists (keyword ideas, leads, Reddit posts) with
**Jev** from TypeSafe AI. It's built and tested, but it does nothing until there's a key:

1. Sign up at https://console.typesafe.ai (Jev is in early access) and create an API key.
2. Paste it in tethr: **Environment** page (or Set up tethr → Connections → Jev → Fix). No
   restart needed.
3. Check it: Set up tethr → Connections shows Jev as **Connected** only when TypeSafe accepts the
   key (tethr asks TypeSafe; a saved key that TypeSafe rejects shows "TypeSafe rejected the key").

**A Vercel AI Gateway key works too** (it starts with `vck_`, and Jev is billed through Vercel).
tethr sees the prefix and sends requests to Vercel's TypeSafe-compatible endpoint
(`https://ai-gateway.vercel.sh/typesafe`, model `typesafe-ai/jev`) on its own. **2026-11-09:**
Mark's saved key is a Vercel key; TypeSafe's own server had been rejecting it. Through Vercel it
works (checked with real requests, about $0.00002 each).
4. Try it in Chat: "Pull keyword ideas for malaria pills and travel vaccines, save them, then
   score them for catalog fit and buying intent and show me the top 10."

Cost is about $0.04 per million input tokens (a 500-keyword run is well under a cent).
Optional: `TETHR_JEV_MODEL=jev-1.14.0` pins the version.

### C6d · Onboard tethr (phase 20, reworked in 21) — ~20 min, yours alone

Double-click **Tethr** on the Desktop, then open **Set up tethr** (top of the sidebar, or `/setup`):

1. **Your company:** the company name, what it sells, and you as the admin (name, email,
   position, Slack member ID). The mission is built in. Inviting teammates is "coming soon".
2. **Focus and pace:** the goal areas (New customers, Revenue, Partnerships & distribution
   preselected), the growth pace (Steady / Balanced / Ambitious), and whether tethr may adjust
   targets on its own.
3. **Connections:** check the list; fix anything amber (Stripe/PostHog connector modes, Slack bot).
4. **Goals interview:** tethr interviews you in a side chat, pulls baselines from Stripe, PostHog
   and Google Ads, and saves each goal with a realistic target, a date and how it's measured.
   Only you can answer this: the goals must be yours.
5. **Rhythm and ideas:** what tethr does on its own (Monday plan, Friday scorecard, daily brief,
   Slack heads-up), and how often it offers ideas (Light / Normal / Busy, adaptive, listen in
   Slack). tethr doesn't listen or offer ideas until this step is saved.
6. **Finish:** run the first scorecard, then finish setup. The scorecard lives at the top of
   Growth.

### C6e · Let tethr hear your Slack conversations (phase 21) — ~5 min, needs your Slack app

tethr already hears public channels it's invited to (`message.channels`, `channels:history`).
For it to chime in where you and Alec talk:

1. **api.slack.com → your tethr app → OAuth & Permissions → Bot Token Scopes:** add
   `groups:history` (private channels such as #tethr) and `mpim:history` (group DMs that include
   tethr).
2. **Event Subscriptions → Subscribe to bot events:** add `message.groups` and `message.mpim`.
   Save, then **Reinstall to Workspace** (the bot token stays the same).
3. **Invite @tethr** to the channels where you and Alec talk (`/invite @tethr`). Slack never
   shows a bot your 1:1 DMs with each other: talk in a channel, or start a group DM that includes
   tethr.
4. Make sure **Listen in Slack** is on (Set up tethr → Rhythm and ideas).

### C6f · Approve a monthly budget for Google Ads (phase 30) — ~1 min, your call

There is one approved budget per connection now, for tethr and every agent that uses it, and
Google Ads has none set. Until one is set, every turn's "Right now" says "no approved budget is
set" beside what the account plans to spend, and anything that raises spending asks you.

Either:

1. **Let tethr ask.** The next time budgets come up it calls `set_budget`, and you get an approval
   card ("Approved budget for Google Ads: $… a month"). Approve it, or comment with another figure.
2. **Set it yourself.** Integrations → Google Ads → Automatic → Spending money → Cap. With Google
   Ads on "Approval needed" the cap field isn't shown; use option 1, or the Paid Ads agent's
   settings sheet (its cap is the same one budget).

Nothing spends on its own because of this: spending still follows each agent's Spending setting.

### C6g · Before a second person signs in: switch to signed-in mode (phase 31) — ~15 min, yours alone

On this Mac tethr runs with nobody signing in: whoever opens it is the admin. That is unchanged, and
nothing here is needed while you are the only one using it. Do this only when a teammate should get
their own sign-in.

1. **Check your own row first.** Team page → your name → Edit: your email is the one you will sign in
   with, and Admin is on.
2. **Switch the mode.** In the instance `.env` (Environment page, core settings): set
   `PAPERCLIP_DEPLOYMENT_MODE=authenticated` and a `BETTER_AUTH_SECRET` (a long random string), then
   restart tethr. Create your sign-in on the first visit. Because the instance was a local one before,
   tethr's start-up log prints a one-time link to claim ownership: open it while signed in. That makes
   your sign-in the instance admin with access to the company.
3. **You are an admin at once** (the instance admin always is). If your sign-in's email matches your
   row, tethr links the two by itself. If it doesn't: Team page → "Signed in, not on the team yet" →
   pick your name → Link.
4. **Add each teammate** on the Team page (name, position, their email; Admin off unless they should
   run tethr with you), then invite them from Company settings → Invites. When they sign in with that
   same email they are on the team as that person. An admin's seat is never taken by an email alone:
   link another admin by hand from "Signed in, not on the team yet".
5. **Link Slack accounts** so cards and Slack reach the right person: Team page → the person → Slack
   member ID. A member's account also links by itself the first time they write to tethr in Slack, if
   Slack says the email is theirs (the Slack app needs `users:read.email`).
6. **Check it took:** sign in as a teammate (or ask them): Integrations shows "Only an admin can change
   Integrations", and a card from an agent that isn't theirs says "Waiting on <name>".

What a member can do: use the chat, work with files, goals and the Inbox, and decide the cards and
settings of the agents that answer to them (money only inside the approved budget). Everything else is
an admin's. Until Phase 33, the chat and the connected tools are still shared by everyone on the team.

### C6h · Send backups off this computer (phase 34) — ~3 min, yours alone

tethr now backs up its own files (its settings and chat records, the built-in memory files and learned
skills) every hour, next to the database backups, and keeps seven days. Both still sit on this computer's
disk until you name a folder that syncs somewhere else.

1. Pick or make a folder that syncs: for example a private folder in Google Drive for Desktop or iCloud
   Drive. Keep it private: a backup holds what tethr holds. It must exist before tethr copies to it.
2. In tethr: **Environment** → add `TETHR_BACKUP_COPY_DIR` with the folder's full path. No restart needed.
3. **Integrations → Backups → Back up now.** The card should say "Copied off this computer just now, to …"
   and the warning should be gone. From then on the newest database backup and the newest archive are
   copied there every hour, and copies older than seven days are removed.

If the card says the folder isn't there, the sync app isn't running or the path is wrong; tethr never
creates that folder itself. A folder inside **00 Tethr** (or the chat's workspace) is refused: every chat can
read there, and a backup holds every store and memory file. If a copy fails, admins get one bell (and, with
Slack alerts on, one post) until a copy works again.

### C6i · Brains for a team: a company key, each person's own Claude login (phase 32) — yours alone

Nothing here is needed while you are the only one using tethr: with no company key and no added
login, everything runs on this Mac's Claude login exactly as before. Do these when the company's
work should stop running on one person's subscription, or when a teammate should chat on their own.
None of it was run against real accounts when it was built (a build never runs Claude or signs in):
the first time through is the real check, so do step 1 with a small limit and watch one turn.

1. **Make a Console workspace and a key with a spend limit** (~10 min). console.anthropic.com →
   your organization → Workspaces → new workspace "tethr" → set a monthly spend limit there (start
   at the same figure as tethr's own limit, $300) → API keys → create one in that workspace. The
   Console's limit is the backstop; tethr's own limit (step 3) stops turns before it.
2. **Give tethr the key.** Environment page → add `TETHR_COMPANY_API_KEY` with the key. It works at
   once, no restart. (`ANTHROPIC_API_KEY` is the old engine's and is never used by the chat.)
3. **Put work on it.** Integrations → Logins and usage: the company key now shows this month
   against its limit; set the Monthly limit. Then, under "Where tethr thinks", open a row (Agents,
   Scheduled work, Quick checks, Sage's three) → Runs on → The company key. Move one kind first.
   - An agent that uses a personal connector (Stripe, Gmail, Calendar from someone's Claude account)
     stays on a login: the row says which ones and why. They move once that connection is the
     company's own (Phase 33).
   - On the key, the claude.ai connectors don't load at all. Scheduled work that reads Stripe or
     PostHog through them (the Friday scorecard) should stay on a login until then.
4. **Each teammate's own login** (~5 min each, at the Mac tethr runs on). The teammate (or you, for
   them) opens Integrations → Logins and usage → Add a login (a member sees "Link your Claude
   login") → gives it a name (an admin also picks whose it is) → tethr shows one command:
   `CLAUDE_CONFIG_DIR="<a folder tethr made>" claude auth login`. Run it in a terminal on that Mac
   (the desktop app's terminal works), sign in as that person in the browser that opens, then press
   Check. tethr never sees the password. Their chats run on it from the next message.
5. **Reconnect connectors under a new login.** Connectors belong to a Claude account. For each new
   login: claude.ai, signed in as that account → Settings → Connectors → connect the ones that
   person's chats should reach. Until then the Connections list in tethr shows "hasn't seen it
   answer yet" for them on that login's turns.
6. **Decide what happens when one runs out.** Logins and usage → "When one runs out": Ask me (a
   card with what ran out and a Switch button; the default) or Switch to the next. To let people's
   chats fall back to the company key, tick "People's chats may fall back to it" and set each
   person's monthly share.
7. **Ask Anthropic sales** to confirm, in writing, that each teammate signing in to the unmodified
   Claude Code with their own seat, driven by an internal tool on a company computer, is covered by
   your plan's terms; and whether agents working around the clock belong on the API key (the plan
   here assumes yes). Yours to send; the wording of the terms is in
   `tasks/enhancement-2026-11-12.md`, Finding 2.

If something looks wrong: a turn's "ran on" line and the Accounts card say which login or key each
turn used; removing `TETHR_COMPANY_API_KEY` puts everything that ran on the key back on this Mac's
login at once; "Forget" on a login only removes it from tethr (the card shows the command that
signs its folder out).

### C6j · Health: an outside pinger, and Slack for alerts (phase 34) — ~10 min, yours alone

tethr now checks itself (Integrations → **Health**, and `GET /api/tethr/health/deep`: 200 when no
check is bad, 503 when one is) and tells people when something stays wrong: one bell for the admins,
and one post in #tethr once you switch that on, at most once an hour for each kind of problem. Things
only you can set up:

1. **An outside pinger.** Nothing inside tethr can tell you the whole machine is off. Make an HTTP
   monitor (UptimeRobot's free plan is enough) on `https://<the address people use>/api/tethr/health/deep`,
   every 5 minutes, alerting on anything but 200. The address needs no sign-in and shows counts and
   states only.
   - On a Mac reached over Tailscale there is no public address: use a monitor that runs inside your
     tailnet, or rely on the desktop app's "tethr is down" post until tethr is hosted.
2. **Slack for the alerts (off until you switch it on).** Since the security audit fixes (2026-11-13)
   nothing is posted to Slack until an admin turns on **Integrations → Health → Post alerts to Slack**;
   until then alerts ring the bell for the admins only. When you want them in #tethr: switch it on there.
   They go through the Slack bot, so they also need `SLACK_BOT_TOKEN` (MANUAL-STEPS A2 / LOCAL.md).
3. **Look at the Health card once.** Anything amber or red there is worth one read: it is the list
   of what tethr would have alerted about.

### C6k · An always-on Mac (phase 34) — ~1 hour, yours alone, when you are ready

Today tethr runs only while your laptop is awake with the desktop app open. The first step for a
team is one Mac that stays on (a mini). `RUNBOOK.md` ("First step for a team: one always-on Mac")
has the details; the parts that need you:

1. **The Mac itself**: signed in as the user tethr will run as, with Node, pnpm, the Claude CLI,
   `poppler` (`brew install poppler`) and Google Drive for Desktop (signed in as the account that
   owns the 00 Tethr folder).
2. **Move tethr over**: copy the instance folder (`~/.paperclip/instances/default`, which holds the
   database, `.env`, the stores and the backups) with the server stopped on both sides, then check
   out the branch to run. Sign the Claude CLI in on the new Mac (`claude auth login`), and each
   added login again (Integrations → Logins and usage shows the command).
3. **A production build, run as a service** (the commands are in RUNBOOK.md). Not tried by the
   build: run it by hand first, then make the launchd agent.
4. **Keep it awake**: System Settings → Energy → prevent sleeping when the display is off, start up
   after a power failure, wake for network access.
5. **Signed-in mode** (C6g), **backups off the machine** (C6h), **the pinger** (C6j), and
   **Tailscale** for teammates (`tailscale serve --bg 3100`; add the `…ts.net` name to
   `PAPERCLIP_ALLOWED_HOSTNAMES`). Never ngrok or `tailscale funnel` in front of it.

### C6l · A cloud host (phase 34, later) — yours alone; not built or run by the build

Only after the agents run on the company key (C6i) and nothing they need is a personal connector.
The image and `railway.toml` were updated but **never built or deployed**: the first deploy is the
real check. What needs you:

1. **A Volume mounted at `/paperclip`** on the service, before the first deploy. Required: the
   keys saved on the Environment page, the chat's files, Claude's sessions and the backups live
   there. (Railway: service → Volumes → mount path `/paperclip`.)
2. **Service variables**: `DATABASE_URL`, `PAPERCLIP_MIGRATION_AUTO_APPLY=true`,
   `BETTER_AUTH_SECRET`, `PAPERCLIP_PUBLIC_URL`, `TETHR_COMPANY_API_KEY`, the Slack tokens with
   `SLACK_SIGNING_SECRET` (the Events address refuses requests without it).
3. **After the first deploy**: create your sign-in, restore the database backup if you are moving
   (MIGRATION-NOTES.md), put the work on the key (Integrations), then check one chat turn, one
   approval card, one PDF (`make_document`) and the Health card.
4. **Know what does not come along**: the Drive folder (a server has no Google Drive for Desktop),
   your claude.ai connectors (they don't load on a key), Hermes.

### C6m · Dependency updates the audit flagged (follow-up) — a session's work, your call when

`pnpm audit --prod` (run 2026-11-13, nothing was upgraded): **7 critical, 96 high, 132 moderate,
32 low**, almost all from upstream Paperclip's adapters and test tooling. Upgrading is a change to
core's lockfile, so it belongs with the next merge from upstream, with the full suite run after.
The ones tethr actually runs, with the version that fixes them:

| Package | Have | Fixed in | Where tethr meets it |
|---|---|---|---|
| `better-auth` | 1.4.18 | ≥ 1.7.7 | every sign-in in signed-in mode. **Do this before a teammate signs in over a public address** |
| `sharp` | 0.34.5 | ≥ 0.35.5 | decodes every image sent to tethr in Slack |
| `multer` | 2.1.1 | ≥ 2.5.0 | chat attachments |
| `dompurify` | 3.3.2 | ≥ 3.4.17 (one advisory has no fixed version yet) | the server's assets route; the app's diagrams (through `mermaid`, fixed ≥ 11.16.1) |
| `react-router` | 7.13.0 | ≥ 7.18.2 | the app |
| `undici` | 5.29.0, 7.24.4 | ≥ 6.29.1 or ≥ 7.30.1 | outgoing requests (through `better-auth` and the Cursor adapter) |
| `ws` | 8.19.0 | ≥ 8.21.0 | the live-events socket |
| `nanoid`, `image-size` | 3.3.11 and 5.1.7, 1.2.1 | ≥ 3.3.18 and ≥ 5.1.16, ≥ 2.0.3 | document making (`docx`, `pptxgenjs`) |
| `vite` | 6.4.1, 7.3.1 | ≥ 6.4.4 and ≥ 7.3.7 | the development server only (the desktop app runs it today; a production build doesn't) |

Also reported, from parts tethr doesn't run or only at build and test time: `tar`, `proxy-addr`,
`body-parser`, `path-to-regexp`, `qs`, `hono`, `@hono/node-server`, `@modelcontextprotocol/sdk`,
`@fastify/busboy`, `fast-uri`, `fast-xml-parser`, `ip-address`, `brace-expansion`, `picomatch`,
`defu`, `js-yaml`, `lodash-es`, `kysely`, `postcss`, `postcss-selector-parser`, `source-map-js`,
`zod`, `esbuild`, `fast-copy`, `uuid`, `katex`, `@anthropic-ai/sdk`, `@tootallnate/once`, and the
test tools `vitest`, `tinypool`, `@vitest/mocker`. (`proxy-addr`, `body-parser`, `path-to-regexp`
and `qs` are part of Express, which tethr's server does run: they come with an Express update.)

### C6n · Stripe as a company connection (phase 33) — ~5 min, needs your Stripe account

Until this is done Stripe stays what it is today: your own claude.ai connector, which only your own
chats and the agents you lent it to may use.

1. In the Stripe dashboard (Developers → API keys) create a **restricted key** for tethr. Give it read
   access to what tethr should look up (customers, subscriptions, invoices, balance), and write access
   only to what you want it able to change. Stripe's note for its MCP server: the key has to be one made
   for agents (its agent tag), or the server refuses it.
2. In tethr → Environment add `STRIPE_AGENT_KEY` with that key. It applies from the next turn; no restart.
3. Integrations → "whose connections" now lists Stripe under Company ("the company's own key"). Its mode
   and Spending are the Stripe row's, the same one as before.
4. **Check it once** (nothing in the build could reach Stripe): ask tethr "how many customers do we have
   in Stripe?". If it answers from Stripe, it works. If it says the tool isn't there, the key was refused:
   check it is a restricted key made for agents.

What changes: agents and scheduled work use the company's Stripe, never a person's connector. Anything
that makes, changes or cancels something in Stripe follows the Stripe row's Spending (asks by default).

### C6o · Each person's own connections (phase 33) — per person, after C6g and C6i

Connections from a Claude login now belong to that login's person. On your own install nothing changes
until a second person joins the team.

1. Each person links their own Claude login (C6i) and connects Gmail, Calendar and the rest **in their
   own Claude account** (claude.ai → Settings → Connectors). tethr sees a connector once a chat of theirs
   has used it.
2. Their mail and calendar work only in their own chats with tethr, on their own login. Anyone else's
   turn is told "Gmail here is <name>'s; only <name>'s own chats can use it."
3. To let an agent use one: Integrations → "whose connections" → Yours → **Lend to: @agent**. The agent's
   work then runs on that person's login. Take it back the same way.
4. Agents you already had keep the connectors of this computer's login (recorded once when the server first
   starts with this build). Agents made later get yours only when you approve them or lend it.

### C6p · Let tethr send files in Slack (phase 35) — ~3 min, yours alone

tethr now attaches its documents (a Markdown report as a PDF, its spreadsheets, images) to the Slack
message that carries the work. Slack needs one more permission for that.

1. api.slack.com/apps → the Tethr app → OAuth & Permissions → Bot Token Scopes: add **`files:write`** (and
   **`im:write`** if it isn't there yet).
2. Reinstall the app to the workspace when Slack asks. The bot token stays the same.
3. Check it: in a DM with tethr, ask it to write a short Markdown doc. You should see one message change
   from "Working on it…" into the answer, with a PDF attached.

Until then, reports and answers go as text that names their files, and Integrations → Health says "Slack
can't receive files: add the files:write scope."

### C6q · Link each teammate's Slack account (phase 35) — per person

The "waiting on you" message (one per person, kept current) goes only to people on the team whose Slack
member ID is linked. Yours is linked. For each teammate: Team → their name → Edit → Slack member ID (in
Slack: their profile → ⋮ → Copy member ID).

### C6r · The desktop app's browser panel (phase 35) — ~2 min

The new launcher with its browser panel was built onto your Desktop. Quit tethr's desktop app (⌘Q) and
open it again to get it. Then:

1. Click a web link in a tethr answer: it opens in the panel at the right. ⌘-click opens it in your own
   browser instead. Tethr menu → "Open Links in tethr" turns the panel off for links.
2. Sign in to Google Ads in the panel once; it stays signed in. If Google refuses to sign in inside an app,
   use the panel's "Open in your browser" button.
3. The "Tethr is online / offline" posts in #tethr are off now. Tethr menu → "Post to Slack When tethr
   Starts and Stops" brings them back.

### C6s · Give tethr its own Claude sign-in: the Team account (phase 36) — ~10 min, yours alone

Today every tethr turn (your chats, Alec's and Frank's Slack asks, every agent, Sage, schedules) runs on the
same Claude login as your own Claude Code work: org Wandr, Max plan. This moves tethr to the Team account
without touching your own sign-in. A separate folder keeps its own sign-in in its own keychain entry, so
`claude` in your own Terminal stays on your account.

1. Integrations → Logins and usage → This computer's login → **Give tethr its own sign-in** → Make tethr's folder.
2. Copy the command (`CLAUDE_CONFIG_DIR="…/logins/claude-tethr" claude auth login`) and run it in Terminal. In
   the browser, **pick the Team organization**.
3. Press **Check**. It should name the Team organization and the team plan. If it shows Max, sign in again
   and pick the other organization.
4. Connectors belong to the organization: while signed in to claude.ai in the **Team** organization, connect
   what the agents use (Gmail, Google Drive, Calendar, Sheets, Stripe, Slack, Mercury, PostHog…). For PostHog
   added to Claude Code itself, run in Terminal:
   `CLAUDE_CONFIG_DIR="…/logins/claude-tethr" claude mcp add --transport http --scope user posthog https://mcp.posthog.com/mcp`
   and then sign PostHog in once (`CLAUDE_CONFIG_DIR="…/logins/claude-tethr" claude`, then `/mcp`).
5. Press **Check connectors**. The two lists sit side by side; fix whatever shows as "Not on … yet".
6. Press **Switch tethr to its own sign-in**. Saved conversations start over (each gets a short recap); your
   loans, agents and teammates move with it. Check: a chat reply works, the row says "tethr signs in
   separately (… team plan)", and `claude auth status` in your own Terminal still shows your own account.
7. To undo: **Switch back to your own sign-in**. tethr's folder stays signed in for later.

### C6t · Clear the PostHog cards, and lend PostHog where it's needed (phase 36) — ~2 min

tethr now uses the PostHog you connected in Claude Code (the `posthog` server), which it used to block.

1. Answer the open PostHog cards from Nov 30 with **I've connected it** (once each). From now on a new card
   comes once per connection, says the real reason, and closes by itself when PostHog loads again.
2. @error-reports has PostHog in its tools but nobody lent it yours: Integrations → whose connections →
   Yours → PostHog → **Lend to** @error-reports (or make it answer to you), if it should use your PostHog.
3. If you switch tethr to the Team sign-in (C6s), PostHog has to be connected there too (step 4 of C6s).

### C7 · Deferred (no action needed now)

- **Ads pair (Tailwind/Ledger):** excluded until Google Ads MCP auth + Chrome-action layer works
  headless — stays recommendation-only with the spend hard-gate.
- **Instagram Graph API publishing:** Command Center stays "generate → one-tap approve → you post."
- **S3/R2 for Drive file bytes:** Railway's FS is ephemeral; core's S3 provider is a later env swap
  (or attach a Railway volume at `/paperclip`).
- **Founding docs:** the May 18 notes + `wandr-concept-v6.pdf` aren't in the contact@ Drive; the
  Jun 10–18 blueprint supersedes them.

---

## The one-evening path

**A1 → A2 → A3** = agents posting in #scout from the cloud. Add **B1 → B2** the same evening and
you also have one real, $5-capped agent run. **B3** then closes the V1 loop (a Sentry finding →
`@Cursor` → merged PR). Everything in those steps is already built and waiting on the token/click
each one names. Group C is at your leisure; C4/C5 are the only remaining *build* work, and each
just needs you to open a door (Drive access, the CC source) for a future session.
