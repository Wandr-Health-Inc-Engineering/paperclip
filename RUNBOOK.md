# tethr RUNBOOK

How to keep tethr running: where things live, the hosts it can run on, how the chat signs in, how
people reach it, health and alerts, backups, and what to switch off when something goes wrong.
Companion to `CLAUDE.md` (how it is built), `MIGRATION-NOTES.md` (moving it to another machine) and
`docs/tethr-buildout/MANUAL-STEPS.md` (what only the owner can do).

Rewritten 2026-11-12 for today's system. The earlier version described the first engine (a mock or
API-key model behind `ANTHROPIC_API_KEY`, posts to #scout, a daily digest); that engine is still in
the code as "the classic engine" and is off by default.

## What tethr is, as a thing to run

- **One server process** (Node) serving the app and the API on port 3100. One process per instance
  folder: the stores' file lock lives in the process, so never start two servers on one folder.
- **Postgres**: embedded on a single machine, or a managed one through `DATABASE_URL`.
- **The Claude CLI** (`claude`), started by the server for every chat turn, agent task and study.
  It must be installed where the server runs and able to sign in (see "How the chat signs in").
- **Optional**: a Slack app (posts, DMs, approvals), a Google Drive folder synced to the machine
  (`TETHR_MIRROR_DIR`), Chromium for PDFs and `pdftotext` for reading them, Hermes for memory.

## Where things live

| What | Where | Survives a lost disk? |
|---|---|---|
| Companies, agents, tasks, schedules, budgets, cost events, activity | Postgres (core tables) | With the database backup |
| Chat turns and their cards, goals and measurements, people, memory notes, the change feed, decisions, the Inbox, lessons, notifications | Postgres (`tethr_*` tables, migrations through 0104) | With the database backup |
| tethr's own stores: the chat list and Claude sessions, Integrations and autonomy settings, the pause switch, setup, questions, checklists, studies, logins and holds, the connector change log, and about ten more (`tethr-*.json`) | The instance folder. Each is copied to Postgres (`tethr_store_mirror`) after every write and restored at boot when its file is missing or unreadable | Yes: restored from the mirror, which the database backup carries |
| The built-in memory files and learned skills | The instance folder, mirrored to Postgres file by file | Yes, the same way |
| Settings and keys (`.env`) | The instance folder | **No.** Keep a copy of the keys somewhere safe |
| The chat's workspace: uploads, documents tethr made, `Memory.md` | The Drive folder (`00 Tethr/tethr/`) when one is set, else `tethr-workspace/` in the instance folder | In Drive: yes. In the instance folder: **no** |
| Claude's own sign-in and each chat's session history | The home folder of the user the server runs as (`~/.claude`), and `logins/claude-<id>/` in the instance folder for added logins | **No.** A chat starts a fresh session with a recap of its last turns; a login is signed in again |
| Backups | `data/backups/` in the instance folder: core's hourly database backup and tethr's hourly `tethr-stores-<time>.zip`, both kept seven days; copied to `TETHR_BACKUP_COPY_DIR` when that is set | Only the copy, and only if that folder is on another disk |
| Hermes memory (when switched on) | `~/.hermes/profiles/tethr-<company>` | **No** (outside tethr's backup) |
| Logs | `logs/server.log` in the instance folder | No |

The instance folder is `~/.paperclip/instances/default` on a Mac and `/paperclip/instances/default`
in the container image (where the home folder is `/paperclip` too).

## Hosts

### Today: the owner's Mac, from the desktop app

The desktop app starts a development build from the repository and stops it on quit. Nothing runs
while the Mac sleeps or is off. On the next start, schedules missed by less than six hours run once
and older ones move on (`missed-schedules.ts`); a message that was waiting runs; a turn that was cut
off says so and offers Send again.

### First step for a team: one always-on Mac

Everything works as it does today, including the Drive folder and each person's Claude login. What
it needs:

1. **A production build, not the development server.** From a checkout of the branch to run:
   ```bash
   pnpm install --frozen-lockfile
   pnpm --filter @paperclipai/ui build
   pnpm --filter @paperclipai/plugin-sdk build
   pnpm --filter @paperclipai/server build
   ```
   and to start it (the same command the container uses):
   ```bash
   NODE_ENV=production SERVE_UI=true \
     node --import ./server/node_modules/tsx/dist/loader.mjs server/dist/index.js
   ```
   Settings still come from the instance folder's `.env`. This build has not been run as a service
   by the people who wrote this page: try it by hand first.
2. **Run as a service**, so it starts at login and comes back if it stops: a launchd agent
   (`~/Library/LaunchAgents/com.tethr.server.plist`) with `KeepAlive` and `RunAtLoad`, whose program
   is the start command above, working directory the checkout, and `PATH` including where `node`,
   `claude` and `pdftotext` are. It must run as the user who signed the Claude CLI in (the sign-in is
   in that user's home folder), not as root. Quit the desktop app's own server first: one process
   per instance folder.
3. **The machine kept awake.** System Settings → Energy: prevent sleeping when the display is off,
   start up automatically after a power failure, wake for network access. A sleeping Mac runs
   nothing and hears nothing from Slack.
4. **Signed-in mode** before a second person uses it (MANUAL-STEPS C6g):
   `PAPERCLIP_DEPLOYMENT_MODE=authenticated` and a `BETTER_AUTH_SECRET`.
5. **A copy of the backups off the machine**: `TETHR_BACKUP_COPY_DIR` (MANUAL-STEPS C6h).
6. **An outside pinger** on the deep health address (below).

### Later: a container or cloud host

The image (root `Dockerfile`, `railway.toml`) has the Claude CLI pinned to a version
(`CLAUDE_CODE_VERSION`), Chromium for PDFs and poppler's `pdftotext`. It was not built or run when
this was written. A host needs:

- **Managed Postgres** (`DATABASE_URL`) and `PAPERCLIP_MIGRATION_AUTO_APPLY=true`.
- **A Volume mounted at `/paperclip`. Required, not optional.** Without it every redeploy loses the
  keys in `.env`, the chat workspace (uploads and documents), the Claude sessions, any added login
  and the backups. The stores alone come back, from their mirror in Postgres.
- **The company key** for the chat (next section).
- **Signed-in mode** (the image's default) and `PAPERCLIP_PUBLIC_URL` set to the address people use.
- **No Drive folder**: there is no Google Drive for Desktop on a server, so the chat's files stay on
  the Volume and the Drive page shows tethr's own drive. Syncing through a service account is not
  built. File storage in S3 (`PAPERCLIP_STORAGE_PROVIDER=s3`) covers core's uploads only.
- **One replica.** tethr is one process per instance folder.

## How the chat signs in on a host

Every turn runs on a "brain": a Claude login, or the company's own API key (CLAUDE.md "Brains for a
team").

- **The company key is the supported way on a server.** Set `TETHR_COMPANY_API_KEY` (Environment
  page, or a service variable), then on Integrations put each kind of work on it and allow people's
  chats to use it. It needs no sign-in, it is billed for real, and tethr holds it to a monthly limit.
  The claude.ai connectors (Gmail, Calendar, Stripe and the rest) do not load on a key; tethr's own
  connections (Google Ads, the Slack bot, Jev, PostHog) work the same.
- **A Claude subscription login needs an interactive sign-in on the host**: someone runs
  `claude auth login` (or the command tethr shows for an added login) in a terminal on that machine,
  as the user the server runs as, and finishes it in a browser. That is ordinary on a Mac. In a
  container it means a shell into the running container, and the sign-in lives on the Volume. tethr
  never takes a password or a token.
- `ANTHROPIC_API_KEY` is the classic engine's and is never used by the chat. Server secrets are
  never passed to the Claude process (`assistant/child-env.ts`).

## How people reach it

- **Teammates get real sign-ins** (signed-in mode) and reach tethr one of two ways:
  - **Tailscale**: the server stays on loopback and `tailscale serve --bg 3100` puts it on the
    tailnet at `https://<machine>.<tailnet>.ts.net`. Add that host name to
    `PAPERCLIP_ALLOWED_HOSTNAMES` and set `PAPERCLIP_PUBLIC_URL` to it. Only devices on the tailnet
    reach it. Use `serve`, never `funnel` (funnel is the public internet).
  - **The hosted address** of a cloud deploy, over HTTPS.
- **Never an open tunnel** (ngrok or the like) in front of a server that isn't in signed-in mode:
  without sign-ins, everyone who can reach the address is the admin, with every key and every
  connected account. The same is true of a tailnet: a server without sign-ins is for the owner's
  own devices only.
- Slack reaches a laptop or a Mac through Socket Mode (`SLACK_APP_TOKEN`; no address needed). The
  Events address (`/api/tethr/slack/events`) is for a hosted deploy and refuses every request
  unless `SLACK_SIGNING_SECRET` is set.

## Health and alerts

- **Liveness:** `GET /api/health` (core). The container's and Railway's health checks use it.
- **Deep health:** `GET /api/tethr/health/deep`. Public, like `/api/health`. It answers **200**
  when no check is bad and **503** when one is, with a JSON body:
  `{ ok, status, db, lastHeartbeatAgeSec, checkedAt, checks: [{ key, name, status, detail }] }`.
  Each check is ok, warn or bad with one plain sentence (counts and states only; never a path, a
  name or anything someone wrote). The checks:

  | Check | Bad when | Warns when |
  |---|---|---|
  | Database | it doesn't answer | |
  | Claude CLI | the `claude` program can't be found | |
  | Claude sign-in and usage | every login is signed out and no key is set | a login is signed out, or one or all are out of usage (that lifts by itself and has its own notice) |
  | Chat turns | three or more turns failed in the last 30 minutes and they are at least half | any turn failed |
  | Slack | Socket Mode is switched on and its connection is down | no bot token, or nothing set to hear Slack |
  | Drive folder | a folder is set and can't be reached | |
  | tethr's own files | a store couldn't be read and still fails safe | the mirror isn't connected |
  | Backups | the last backup is over three hours old | none yet, over 90 minutes old, or no copy leaves the machine |
  | Agents | | they are paused |

  A warning never turns the answer into a 503. The answer is kept for ten seconds.
- **An outside pinger** (UptimeRobot or the like): an HTTP monitor on that address every five
  minutes, alerting on anything but 200. It is the only thing that notices the whole machine being
  off. On a Mac behind Tailscale, a pinger on the public internet can't reach it: use one that runs
  inside the tailnet, or the desktop app's own up and down posts.
- **The Health card** on the Integrations page shows the same checks.
- **Alerts**: one post in tethr's Slack channel and one bell in tethr, at most once an hour for
  each kind:
  - three chat turns failing within ten minutes;
  - a backup that didn't run;
  - a store that had to be restored from its mirror, or couldn't be;
  - a check that stays bad for three minutes (a restart or a reconnect isn't news);
  - a server error: a tethr route that threw, or the classic engine's heartbeat failing.

  An alert says what kind of thing failed and where to look. It never carries a message, an error's
  own words or customer data; those are in the server log. With Slack not connected, alerts ring
  the bell only.
- **Usage limits** have their own notices: one bell and one Slack note when a Claude login or the
  key runs out, and one when it has room again.

## Backups and getting it back

- Every hour: core backs up the database, and tethr writes `tethr-stores-<time>.zip` (the store
  files, the memory files and learned skills, a manifest with checksums) beside it. Seven days are
  kept. With `TETHR_BACKUP_COPY_DIR` set, the newest of each is copied there. Integrations →
  Backups shows the last one and has "Back up now" (instance admins).
- **A store file went bad:** tethr notices on the next read, keeps the file as
  `<name>.corrupt-<time>`, restores it from the mirror and tells people. Nothing to do. If nothing
  could be restored, three stores fail safe until an admin clears them on the Integrations page:
  the agents read as paused, every chat asks before it opens a web page, and anything that spends
  asks.
- **The disk was lost:** restore the database from its newest backup, put `.env` back, start tethr.
  The stores and memory files are written back from the mirror at boot. What does not come back:
  the chat workspace if it wasn't in Drive, Claude's sign-ins (sign in again) and the sessions
  (each chat starts fresh with a recap).
- **To empty a store on purpose**, write `{}` into its file. A deleted store file comes back at the
  next boot.

## Restart and redeploy

- A restart is safe. A person's message that was waiting runs after the restart; one that was
  running is marked cut off with Send again; a Slack conversation is told. Turns tethr started
  itself (a task, a study step) fail closed and core's own recovery retries tasks.
- Migrations apply at boot with `PAPERCLIP_MIGRATION_AUTO_APPLY=true`.
- A rebuild of the image does not change the Claude CLI: it is pinned. Raise `CLAUDE_CODE_VERSION`
  on purpose, and check one chat turn and one approval card afterwards.

## Switching things off

| Situation | Do this | What it does |
|---|---|---|
| Stop all model work now | Integrations → pause the agents, or say "pause agents" to tethr in Slack (admins only) | No turn, task, schedule or study runs until an admin resumes. Works even when Claude is out of usage |
| One agent is misbehaving | Pause it (its settings, or the Team page) | It runs nothing; its tasks wait |
| A connection is doing the wrong thing | Integrations → set that connector to Off, or to "Approval needed" | Off: no call reaches it. Approval needed: every change is a card |
| Spending on the company key | Lower its monthly limit on Integrations, or remove `TETHR_COMPANY_API_KEY` | At the limit the key is held until the month ends; removing it puts that work back on the Mac's login |
| Slack is noisy or wrong | Remove `SLACK_BOT_TOKEN` (and `SLACK_APP_TOKEN`) and restart | Nothing is posted or heard; alerts ring the bell only |
| The new chat engine itself is the problem | Integrations → chat engine → the classic engine | Chats go back to the first engine. Rarely the right answer |
| Everything | Stop the server (quit the desktop app, `launchctl bootout` the service, or scale the deploy to zero) | Nothing runs; nothing is lost |

Money, anything medical, and anything that reaches outside people keep asking for approval whatever
is switched on (CLAUDE.md "Hard boundaries").

## Logs

`logs/server.log` in the instance folder (and the console). On a failed request the log keeps the
request's shape, not what it said: field names, kinds and sizes. It never keeps a cookie or a
sign-in header, and a failed database query keeps its statement without its values. The address a
request was sent to is logged with its query string; tethr puts nothing secret in an address.

## Who can do what

Signed-in mode ties each sign-in to a person on the Team page. An admin does everything; a member
uses the chat and decides what belongs to them; a viewer reads (CLAUDE.md "People: who is calling").
Backups, clearing a lost store, the Environment page and a reset are for the instance admin.

## Rolling back

Every phase is additive. To undo one: revert its commits on the branch that is running and restart.
Migrations are additive too (new tables and nullable columns), so an older build runs against a
newer database. Nothing is pushed or merged automatically.

## Who to call

- **Mark** owns the host, the Anthropic, Slack and PostHog accounts, the keys, and every "go".
- **Frank** for memory and graph questions (the memory ADR, `docs/adr/0002-…`, is addressed to him).
- **Alec** for visibility only: what was spent and what ran.

Nothing in tethr is customer-facing or touches patient data. An outage stops the team's automation
and nothing else.
