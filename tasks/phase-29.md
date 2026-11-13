# Phase 29: models, effort, logins and other engines (plan, 2026-11-12)

Mark: "I ran out of usage on my personal mark.karam Claude account. I have a new team account and we
need to implement the ability to change effort and the model if possible. I also have codex and
Gemini might be a good option. can you do a full plan out for this system and then we can roll it
out."

Status: **plan only, nothing built.** Each step below ships on its own and is verified on a throwaway
instance before the next starts. Nothing here runs on Mark's live tethr.

**Read with `tasks/enhancement-2026-11-12.md`** (the umbrella plan written the same day, after a full
audit). Where they differ, that one wins: 29.2 here is replaced by its Phase 32 (a company API key for
the company's work, each person's own login for their own chats), 29.1 gains a cost meter, and the
`run_meta` migration becomes 0101.

## The short version

1. **Today, no code:** sign the Mac's Claude CLI in to the team account and reconnect the connectors
   under it. tethr works again in about ten minutes (29.0).
2. **Model and effort, everywhere** (29.1, small): a default for the chat, a chip in each chat, a
   setting on each agent, and a row per kind of background work, so the heavy model is used where it
   matters and the cheap one where it doesn't. Claude only. This is also the main way to stop running
   out.
3. **Logins and limits** (29.2, medium): tethr holds more than one Claude login (personal and team),
   shows how much of each limit is left, and when one runs out it says so plainly and either asks or
   switches, instead of failing every scheduled job.
4. **Codex as a second engine** (29.3, large, starts with a spike): works on a ChatGPT plan. It can't
   reach the claude.ai connectors and its safety hook lets a call through when the hook fails, so it
   starts in the roles where that can't hurt: Sage's web research, a second opinion, and a limited
   backup chat when every Claude login is out.
5. **Gemini** (29.4, optional): its subscription no longer works from a command line tethr is allowed
   to drive, so it would be pay-per-use by API key. Not built unless Mark asks.

Claude stays tethr's main brain. It is the only engine with the connectors (Gmail, Slack, Drive,
Stripe, Calendar) and the only one whose approval gate fails closed.

## What is true today (mapped 2026-11-12)

- **One model for everything.** `integrations.ts` `assistant.model` (default `sonnet`) drives the main
  chat, side chats, every agent's turns, scheduled runs, the Slack idea check and all of Sage's rooms
  (`runner.ts` passes `model: cfg.assistant.model`). No per-chat, per-agent or per-room model.
- **No effort anywhere.** Core's Claude adapter already accepts `config.effort` and turns it into
  `--effort` (claude-local `execute.ts`); tethr never sets it.
- **One login, the Mac's own.** The runner sets no `CLAUDE_CONFIG_DIR`; the adapter would pass one
  through. `claude auth status` on this Mac today: the mark.karam account, org "Wandr", plan Max.
  That is the login that ran out.
- **No handling for "out of usage".** The runner special-cases only "log in again" and timeouts; a
  limit hit shows as raw error text, and every scheduled turn after it fails the same way. Core's
  adapter classifies some limit wordings (`claude_transient_upstream`, `retryNotBefore`) but tethr
  ignores those fields, and the adapter's patterns don't match Claude's current wording ("You've hit
  your session limit · resets 3:45pm").
- **No usage gauge in tethr.** Core has one (`GET /companies/:id/costs/quota-windows`, claude-local
  and codex-local `quota.ts`: session and weekly percent used, reset times) shown only on core's Costs
  page.
- **The model list is hard-coded** in `TethrSettings.tsx` (`MODELS`: sonnet, opus, haiku), and the
  model check in `integrations.ts` rejects ids with `[1m]`.
- **The fork ships Codex and Gemini adapters** (`packages/adapters/codex-local`, `gemini-local`).
  Codex: effort by config override, its own managed home folder, a usage reader. Gemini: no effort
  setting, approvals hard-coded off (`--approval-mode yolo`), no usage reader.
- **Codex and Gemini are not installed on this Mac.**

## What the research found

Checked by me on 2026-11-12 (local CLI and primary sources):

- Claude Code 2.1.252 on this Mac has `--effort <low|medium|high|xhigh|max>` and `--model`.
- Gemini CLI stopped serving Google AI Pro and Ultra subscribers on 2026-06-18; it "will remain
  accessible via paid Gemini and Gemini Enterprise Agent Platform API keys" (Google's developer blog).
- The subscription moved to Antigravity CLI, whose FAQ says wrapping it "inside third-party coding
  agents or applications is not supported under consumer plans" and that third-party access breaks its
  terms and can get the account suspended. tethr will not drive it.
- Codex's hooks page: a PreToolUse hook exists and covers shell, file edits and MCP tools, but not
  hosted web search; a hook "error, timeout, or malformed response can let the tool run"; "treat tool
  hooks as a useful guardrail, not a complete enforcement boundary."

From the docs, to confirm in a spike before relying on it:

- Claude: a long-lived token (`claude setup-token`) can only make model requests; it cannot load the
  account's claude.ai connectors. So each login must be a real sign-in.
- Claude: connectors are per account. The team account has to connect each one again at claude.ai.
- Claude: a separate login lives in its own folder (`CLAUDE_CONFIG_DIR`; the Mac keychain entry is
  keyed to the folder). Skills in `~/.claude/skills` don't load from another folder unless linked in.
- Claude: effort precedence is env var, then the flag, then settings; a new level applies from the
  next message. Whether `--resume` accepts a different `--model` is not documented.
- Claude: `--fallback-model` covers an overloaded model only, never a usage limit.
- Claude Team: every seat includes Claude Code; premium seats get more usage; no published multiple
  against Max. Fable is not a default on any plan and may bill to usage credits.
- Codex: `codex exec --json` works on a ChatGPT plan login, resumes a session, takes a model and
  `model_reasoning_effort`; MCP tool calls under `exec` have an open cancellation bug
  (openai/codex #24135); there is no allowlist of built-in tools; confining file reads is a beta
  feature.

## Design

### One place decides what a turn runs on

`server/src/tethr/assistant/model-choice.ts` (new). For every turn it returns
`{ provider, login, model, effort, why }`. Nothing else reads the model setting. Order, first match
wins:

1. the chat's own pick (a person set it on this chat);
2. the agent's own setting, else its lead's;
3. the row for this kind of work (below);
4. the chat default.

Kinds of work (`job`):

| Job | What runs under it | Default |
|---|---|---|
| `chat` | the main chat and side chats, a person's messages | Sonnet, effort Auto |
| `agents` | team agents' tasks and follow-ups | same as chat |
| `scheduled` | Monday plan, Friday scorecard, daily brief, daily review, check-ins | same as chat |
| `quick` | the Slack idea check and other private one-off turns | same as chat (see decision 2) |
| `study_plan`, `study_research`, `study_apply` | Sage's three rooms | same as chat |

Effort is `auto` (send nothing; the model's own default) or `low | medium | high | xhigh | max`.

`why` is shown in the UI ("from this chat", "from @paid-ads' settings", "the default"), so nobody has
to guess which setting won.

Every run records what it ran on. Migration **0100** adds a nullable `run_meta` jsonb to
`tethr_route_runs`: `{ provider, login, model, effort, job, tokensIn, tokensOut, limit?, switchedFrom? }`.
The usage breakdown and the limit card read it.

### Who can set what

- **A person** sets everything: the default, each job row, a chat's pick, an agent's setting. A person
  can also type a model id that isn't in the list.
- **tethr and leads** can set an agent's model and effort with `create_agent` / `update_agent`
  (`model`, `effort`), from the known list only. At or below the chat's model tier (haiku, sonnet,
  opus, fable) and effort up to High it applies at once. Above that it is a `team_change` card: a
  heavier model spends the shared limit faster, and that is the person's call.
- **A sub-agent can have its own** (a keyword sub-agent on Haiku under a lead on Sonnet). Unlike tool
  settings, this doesn't live on the lead.
- tethr can't change the default, a job row, the login, or the engine.

### Sessions

A saved Claude session records the provider, login and model it was made with. tethr resumes it only
when all three match the turn's choice. Otherwise the turn starts a fresh session with the recap
(the path that already exists for a changed prompt bundle). Effort never resets a session. If the
29.1 spike shows `--resume` with another model keeps the conversation, a model change stops resetting.

### Logins

`server/src/tethr/assistant/logins.ts` (new), store `tethr-logins.json` (in the reset list):

- a list of logins: `{ id, label, provider, configDir }`. "This Mac's login" (`configDir: null`,
  `~/.claude`) is always there. Added ones get a folder tethr makes,
  `<instance>/logins/claude-<id>/` (mode 700), with `skills` (and whatever else the spike shows is
  needed) linked in from `~/.claude`, so the playbooks still load;
- which one is active, the order to try them in, and `onLimit: "ask" | "switch"`;
- holds: `{ login: { kind: session | weekly | model, model?, until } }`.

Adding a login never passes a password through tethr. tethr makes the folder and shows one command
to run in the desktop app's terminal (`CLAUDE_CONFIG_DIR="<folder>" claude auth login`). "Check" runs
`claude auth status --json` against that folder and shows the email, the organization and the plan.
The runner passes `CLAUDE_CONFIG_DIR` for a login with a folder. The login folders are added to the
gate's secret deny list, and the reset wipes their transcripts like the default ones.

Connectors belong to a login. The card says so, and a connector tethr has not yet seen work on a
login is marked "not seen on this login yet" (from the tools seen on real turns, kept per login).

### Limits

`server/src/tethr/assistant/limits.ts` (new): one function reads a finished turn (the adapter's
`errorCode` and `retryNotBefore`, the result text, retry events) and returns
`{ kind, model?, resetsAt }` or nothing. It knows the old wordings and the current one. An expired
sign-in is a separate case with its own card ("Sign in again", naming the login and the command).

What happens on a limit:

- **A person's message.** With "switch" on and another signed-in login that isn't on hold, the same
  message runs once on that login (fresh session, recap), with a line above the answer: "Switched to
  Team: Personal is out until 3:45 pm." At most one switch per message. Otherwise the turn ends in a
  **limit card**, not red error text: what ran out, until when, and buttons (Switch to another login;
  Use a lighter model, when only one model's weekly limit ran out). The bell rings when the limit
  resets.
- **Background work** (scheduled runs, agents' tasks, check-ins, the daily review, idea checks,
  studies) while no login has room: held, not failed. A scheduled run is `skipped`, an agent's task
  waits and starts by itself after the reset (the way a task waits on a connection today), a study
  isn't started. One bell and one Slack note to the admin per hold, not one per skipped run.
- **Slack.** A turn that hit a limit answers "Claude's limit is used up until 3:45 pm" in the thread.
- The pause switch (throttle) stays the manual one. A hold is automatic and lifts itself.

### Usage

`server/src/tethr/assistant/usage.ts` (new) and `GET /tethr/:c/usage`: per login, the session and
weekly windows (percent used, reset time), cached five minutes, read with core's parsers
(`fetchClaudeQuota`, `parseClaudeCliUsageText`) but spawned by tethr with the login's folder (core's
reader uses the server's own environment). Plus "this week by job": turns and tokens per job and
model from `run_meta`, so it is plain where the limit goes (for example, how much Sage's studies
take).

Optional, off by default: "Keep the last N% of each window for my own chats": background work holds
once the session window passes that mark. Decide after seeing the gauge on real data.

### Engines

`server/src/tethr/assistant/engines/`: `types.ts` (what an engine must provide), `claude.ts` (today's
runner code moved, no behavior change, locked by the existing runner tests), `codex.ts`, later
`gemini.ts`. An engine provides: how to build the run (adapter type, config, env, files), how to read
its stream into tethr's steps and text, how to recognise a limit or a sign-in failure, how to write
the instructions file, and what it can do:

| | Claude | Codex (per docs) | Gemini |
|---|---|---|---|
| Subscription login tethr may drive | yes | yes (ChatGPT plan) | no (API key only) |
| claude.ai connectors | yes | no | no |
| Approval hook | fails closed | lets the call run on a hook failure | not planned |
| tethr's own tools (gated on the server) | yes | yes, if MCP under `exec` works | not planned |
| Built-in tools limited to a list | yes | no allowlist; sandbox only | n/a |
| Effort | low to max | by config override | settings only |

The point that makes a second engine possible at all: tethr's own tools (goals, memory, recall, team,
documents, Google Ads) are decided on the server by the same rules as the hook, so they stay gated
whatever the engine's hook does. What an engine's own hook can't be trusted with is its built-in
tools (shell, files, web). On Codex those have to be held by its sandbox, and the spike has to prove
that before Codex sees private data and the web in the same run.

## Roll out

### 29.0 Today, by Mark, no code

1. In Terminal: `claude auth login`, sign in to the team account (pick the team organization if the
   same email belongs to both). `claude auth status` should then show the team organization and plan.
   This also moves the Mac's own Claude Code to the team account.
2. At claude.ai, signed in to the team account: Settings, Connectors, connect each one tethr uses
   (the ones not Off on tethr's Integrations page).
3. Send tethr a message that needs a connector (for example "what's on my calendar tomorrow").

If a chat comes back blank about earlier conversation after the switch, tell me; the recap path
should cover it but this exact case (same folder, different account) hasn't been run.

### 29.1 Model and effort (Claude only). Small

**Built 2026-11-12** with the cost meter from `tasks/enhancement-2026-11-12.md` (migration 0102; CLAUDE.md
"Model and effort everywhere, and a cost meter"; DECISIONS E1-E9). Not done: the spike below (it needs real
Claude on a throwaway), so a model change always starts a fresh session with the recap, and the "done when"
check on a throwaway.

Server:
- `model-choice.ts` with the resolver, the job list, the model list and tiers (shared with the UI
  through `packages/shared`), the effort list.
- `integrations.ts`: `assistant.effort`, `assistant.jobs`; the model check accepts a `[1m]` suffix.
- `chats.ts`: a chat's pick (`choices`), and `provider`, `login`, `model` on the saved session.
- `runner.ts`: every turn asks the resolver; passes `model` and `effort` to the adapter; resumes only
  on a match; writes `run_meta`. Callers say which job a system turn is (`rhythm.ts`,
  `team-brain.ts`, `watch.ts`, `learn/study.ts`).
- `team.ts` / `team-spec.ts` / `routes/tethr-team.ts`: `model`, `effort` on an agent (null = follow),
  in the settings route and in `create_agent` / `update_agent` with the tier rule; the roster and
  `team_list` show each agent's choice.
- Routes: `PUT /tethr/:c/chats/:threadId/model-choice` (people only; null clears); integrations
  routes carry the new fields.
- Migration 0100 (`run_meta`).

UI:
- **Chat:** a quiet chip in the composer's hint row, "Sonnet · Auto". It opens a glass popover: model
  pills, effort (Auto, Low, Medium, High, Extra high, Max, each with a one-line hint), "applies to
  this chat from your next message", Reset. In an agent's chat the chip edits the agent's setting.
- **A finished turn** says what it ran on in its steps line ("Sonnet · High · 42s").
- **Integrations, Chat section:** default model and effort, then "Where tethr thinks": one row per
  job, "Same as chat" or its own.
- **Agent settings sheet:** a "Model and effort" section by Limits: "Same as tethr (Sonnet · Auto)"
  or its own.

Spike inside this step (on a throwaway, a few turns of real Claude): does `--resume` with a different
`--model` keep the conversation; does a changed `--effort` apply on a resumed session.

Tests: `tethr-model-choice.test.ts` (resolver order; sanitizing; the fake Claude receives the model
and effort; a model change starts fresh with the recap and an effort change doesn't; agent, lead and
default; tethr's tier rule: at once or a card; people-only routes), UI lib and chip tests.

Done when: on a throwaway, the same question on Haiku · Low and Opus · High shows the right
`--model` / `--effort` in the run log and on the turn; an agent set to Haiku runs on Haiku while the
chat stays on Sonnet; the idea check follows its row.

### 29.2 Logins, usage and limits. Medium

- `logins.ts`, `limits.ts`, `usage.ts` as designed above; routes `GET|POST /tethr/:c/logins`,
  `POST /logins/:id/check`, `POST /logins/:id/use`, `DELETE /logins/:id` (instance admins), `GET /usage`.
- Runner: the login's folder in the child env; the limit path (switch once, or the card); holds
  checked before any background turn; `team-run.ts` and `rhythm.ts` treat a hold like the throttle
  (skipped or waiting, never failed or blocked).
- UI: an **Accounts and usage** card at the top of Integrations: each login (label, email, plan,
  which is in use), two meters with reset times, Use this one, Add a login (the command, Copy, Check),
  "When one runs out: ask me / switch to the next", "This week by job". A top-bar pill while every
  login is out ("CLAUDE LIMIT · back 3:45 pm"), like AGENTS PAUSED. The limit card and the sign-in
  card in the chat. Setup, Connections: a "Claude is signed in" check (there is none today).
- Spike inside this step: a second login folder with linked skills behaves like the default one
  (skills load, connectors load, sessions resume); the usage read works per folder; the real shape of
  a limit hit in `-p` output.

Tests: `tethr-logins.test.ts` (the store; the folder env reaches the fake Claude; no resume across
logins; both limit wordings and the reset time in the setup time zone; one switch, no loop; holds
lift; background work skipped not failed; one notification per hold; routes), UI tests for the card
wording.

Done when: on a throwaway with a fake Claude that returns a limit error for login A, a person's
message is answered from login B with the switch line; with "ask" it ends in the card; a scheduled
run during a hold is skipped and the next one after the reset runs.

### 29.3 Codex. Large, spike first

Needs from Mark: install Codex and sign in with the ChatGPT plan (and which plan it is).

**Spike** (`tasks/phase-29-3-spike.md`, throwaway, a private Codex home folder so nothing of Mark's
own Codex setup is read or changed). Pass or fail:
1. Can a run have no command execution and no file access outside one folder?
2. Does a per-run MCP server work under `exec` (the open cancellation bug), with the turn's token?
3. Do hooks fire under `exec`, and what happens when the hook fails?
4. Can web search be off for a run, and is there any other way out to the network?
5. Stream shape (does text arrive as it's written), usage, resume, the limit error.
6. The current model ids and effort values, read from the CLI itself (the fork's list is old).

**Roles, in this order, each only if the spike allows it:**
- **A second opinion** (needs nothing from the spike but 5): tethr tool `second_opinion {question,
  context}`: Codex with no tools, no MCP, web off, an empty folder; the answer comes back as data.
  The text is screened first (a person's health details, keys, card numbers never leave).
- **Sage's research room on Codex** (needs 1 and 4): the room holds nothing private by design and its
  output is already screened by `submit_findings`. Deep studies are the heaviest single use of the
  Claude limit (45 minutes, 150 steps), so this saves the most.
- **A backup chat in limited mode** (needs 1, 2, 3), used only when every Claude login is out and the
  person has allowed it: tethr's own tools, no connectors, web off unless the spike clears it, and a
  banner in the chat: "Running on Codex until 3:45 pm. It can't reach Gmail, Slack, Drive or Stripe."
  Outward actions keep their approval cards (decided on the server).
- **An agent on Codex** (later): an agent whose job needs only the web and tethr's tools.

Build: the `engines/` split; `codex.ts` on core's `codex_local` adapter with a tethr-owned home
folder; `AGENTS.md` written from the same text as `CLAUDE.md` (the generator in `workspace.ts` split
into content and file); effort mapped to Codex's values; Codex in the logins card with its own usage
meters (core's reader) and the same limit and hold handling; the engine as a choice in the job rows
that allow it (never in `chat` while a Claude login has room).

### 29.4 Gemini. Optional, pay-per-use

Only by API key (`GEMINI_API_KEY` on the Environment page), with a monthly dollar cap like Jev's and
real costs in the cost record. Scope if built: the second opinion, and research through the API with
Google Search grounding (no command line, no local tools, so nothing to gate). Not started unless
Mark asks; Codex comes first.

## Decisions for Mark (my pick first)

1. **When a login runs out:** ask me (a card with Switch), or switch to the next login by itself.
   My pick: ask, until the gauge has been seen working; then switch.
2. **Background work defaults:** keep everything "same as chat" (no behavior change) and let the
   usage breakdown show where to cut, or start the Slack idea check on Haiku · Low now. My pick: the
   idea check on Haiku · Low now, everything else the same until there is data.
3. **Codex:** go ahead with the spike, and may OpenAI see company data (not patient data, which never
   leaves) in the second-opinion and backup-chat roles? Sage's research room sends none either way.
   My pick: yes to the spike; research room first; decide the other two after it.
4. **Gemini:** skip for now (it would be API billing, and the standing rule is subscription, not API).
5. **Team plan and an always-on agent:** whether Anthropic's Team terms cover tethr running on a seat
   around the clock is Mark's to check. Billing by API key (`TETHR_ASSISTANT_BILLING=api`) is the path
   that is always allowed if it comes to that.

## What this plan won't do

- Drive Antigravity on a consumer plan, or any tool whose terms forbid being wrapped.
- Use a long-lived Claude token for the chat (it can't load the connectors).
- Put another engine behind the main chat while a Claude login has room.
- Let tethr change its own login, engine or defaults.
- Switch anything to API billing by default.
- Change the patient-data wall, the approval gate, or the classic engine.

## Housekeeping when building

- Core files: none planned (the Claude adapter already takes `effort` and an env). Anything that
  turns out to need one is a one-liner logged in DECISIONS.md.
- New stores go in the reset list; new decisions get DECISIONS.md entries; CLAUDE.md gets a section
  per step; MANUAL-STEPS.md gets 29.0 and the Codex install.
- Big steps are built in a git worktree and merged to `mark-sandbox` once; throwaways start with
  `pnpm --filter @paperclipai/server dev`; nothing is pushed.
