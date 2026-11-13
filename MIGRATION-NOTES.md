# Moving tethr to another machine or to the cloud

What has to move, what swaps by a setting, and what does not move at all. Rewritten 2026-11-12 for
today's system; the earlier version described the first engine (a mock or API-key model, log-only
Slack) and is no longer true. `RUNBOOK.md` has the day-to-day side: hosts, health, backups.

## 1. The database (one setting)

- A single machine: embedded Postgres, managed by the server. The schema is Drizzle migrations in
  `packages/db/src/migrations`, currently through `0104`.
- Elsewhere: `DATABASE_URL=postgres://…` and `PAPERCLIP_MIGRATION_AUTO_APPLY=true` (or run
  `pnpm db:migrate` in the deploy). Every tethr query goes through Drizzle in `server/src/tethr/**`.
- To move the data: restore the newest database backup (`data/backups/paperclip-<time>.sql.gz` in
  the instance folder) into the new database before the first start.

Postgres holds: companies, agents, tasks, schedules, budgets, cost events and activity (core); and
tethr's chat turns and cards, goals and measurements, people, memory notes, the change feed,
decisions, the Inbox, lessons, notifications, and **a copy of every instance-folder store**
(`tethr_store_mirror`).

## 2. The instance folder (a disk that must persist)

tethr keeps working files outside the database, in the instance folder
(`~/.paperclip/instances/default` on a Mac, `/paperclip/instances/default` in the container):

- `.env`: every setting and key. Not mirrored and not in any backup: carry it over by hand.
- About twenty stores, `tethr-*.json` (the chat list and Claude sessions, Integrations, setup, the
  pause switch, questions, checklists, studies, logins, the connector change log, and more). Each is
  **mirrored to Postgres** after every write and **written back at boot** when its file is missing,
  so they move with the database. The list is `instanceStores()` in `server/src/tethr/reset.ts`.
- The built-in memory files and learned skills: mirrored and written back the same way.
- `tethr-workspace/`: the chat's files (uploads, documents it made), used only when no Drive folder
  is set. **Not mirrored.** Copy it, or it starts empty.
- `logins/claude-<id>/`: each added Claude login's own folder. A sign-in does not move: sign in
  again on the new machine.
- `data/backups/`: the hourly database backup and tethr's `tethr-stores-<time>.zip`, seven days of
  each. `TETHR_BACKUP_COPY_DIR` copies the newest of each to another folder.
- `logs/`, and core's uploaded file bytes when storage is `local_disk`.

Also outside the database, in the home folder of the user the server runs as: `~/.claude` (the
Claude CLI's sign-in and each chat's session history) and, when Hermes is on, `~/.hermes`.

So on any host the instance folder must be on a disk that survives a restart and a redeploy. In the
container that is **a Volume mounted at `/paperclip`: required**. The image's home folder is
`/paperclip` as well, so the same Volume keeps the CLI's sign-in and sessions.

## 3. The chat's brain (a key, or a sign-in on the host)

The chat, the agents and the studies run on the Claude CLI, which must be installed on the host.
The container image pins it (`CLAUDE_CODE_VERSION` in the `Dockerfile`).

- **On a server, use the company key**: `TETHR_COMPANY_API_KEY`, then put each kind of work on it
  on the Integrations page. No sign-in to carry. The claude.ai connectors (Gmail, Calendar, Stripe,
  Mercury, Slack reading) do not load on a key.
- **A Claude subscription login** works only after an interactive sign-in on that host, as the user
  the server runs as. On an always-on Mac that is the normal way, and each person's own login is an
  added login (MANUAL-STEPS C6i).
- `ANTHROPIC_API_KEY` belongs to the classic engine (`server/src/tethr/llm/claude.ts`), which is off
  by default. The mock model (`llm/mock.ts`) is still what tests and a fresh install without Claude
  fall back to for that engine.

## 4. File storage (settings; the provider ships in core)

- Core's uploads: `PAPERCLIP_STORAGE_PROVIDER=local_disk` (bytes under the instance folder) or `s3`
  with `PAPERCLIP_STORAGE_S3_BUCKET/REGION/PREFIX`.
- The chat's own files are not in that storage: they are in the Drive folder or `tethr-workspace/`
  (section 2).

## 5. The shared Drive folder (does not move to a server)

`TETHR_MIRROR_DIR` points at a folder that Google Drive for Desktop syncs on a Mac. A server has no
such folder: leave the setting empty there. The chat then works in `tethr-workspace/`, the Inbox
(which watches `00 Inbox` in that folder) is off, and the Drive page shows tethr's own drive. A
service-account version is not built.

## 6. Slack (tokens; both directions are real)

- Posting: `SLACK_BOT_TOKEN`. Everything goes to one channel (`SLACK_SCOUT_CHANNEL`, default #tethr)
  or to a person's DM.
- Hearing, on a machine with no public address: Socket Mode, `SLACK_APP_TOKEN`.
- Hearing, on a hosted deploy: the Events address `/api/tethr/slack/events` with
  `SLACK_SIGNING_SECRET`. Without the signing secret every request there is refused.
- SMS and email senders are still stubs that log (`server/src/tethr/notify.ts`).

## 7. Sign-ins

A machine one person uses can stay as it is (nobody signs in; whoever opens it is the admin). Any
host a second person reaches runs in signed-in mode: `PAPERCLIP_DEPLOYMENT_MODE=authenticated`,
`BETTER_AUTH_SECRET`, `PAPERCLIP_PUBLIC_URL`, and the steps in MANUAL-STEPS C6g. The container image
defaults to signed-in mode.

## 8. Schedules

Schedules are core routines in the database and move with it. Each carries its own time zone from
setup. Schedules that came due while nothing was running are sorted at the first start: within six
hours they run once, older ones move on.

## 9. Documents

PDFs are printed by Chromium (through Playwright) and read by poppler's `pdftotext`. The container
image installs both (`INSTALL_TETHR_DOC_TOOLS`). On a Mac: `npx playwright install chromium` once in
`server/`, and `brew install poppler`.

## Known limits

- One server process per instance folder, and one replica: the stores' lock is in the process.
- The container image was not built or run when this was written.
- A hosted deploy has no Drive folder, no personal connectors on the key, and no Hermes unless it
  is installed on the host.

## Checklist for a new host

- [ ] Postgres provisioned, `DATABASE_URL` set, the newest database backup restored, migrations run
- [ ] A disk that persists for the instance folder (in the container: a Volume at `/paperclip`)
- [ ] `.env` carried over (or the same values set as service variables)
- [ ] `TETHR_COMPANY_API_KEY` set and the work put on it, or the Claude CLI signed in on the host
- [ ] Signed-in mode on, the owner's sign-in claimed, each teammate added and invited
- [ ] Slack tokens set; with the Events address, the signing secret too
- [ ] `TETHR_BACKUP_COPY_DIR` pointing somewhere off the host's disk
- [ ] An outside pinger on `/api/tethr/health/deep`, and the Health card on Integrations all ok
- [ ] One chat turn, one approval card and one scheduled run checked by hand
