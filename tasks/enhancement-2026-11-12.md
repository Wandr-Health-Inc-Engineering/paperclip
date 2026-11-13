# tethr for a team: audit and enhancement plan (2026-11-12)

Mark: "audit the entire system for tethr. this needs to be more robust than just using my
subscription if possible. I don't know how we accomplish it but I need to start preparing this for my
teammates to use and stuff. lastly I have an issue that one agent changed budget to 900 but my main
tethr thought budget was higher so there needs to be even better synergy between the agents. draft a
full enhancement for tethr."

Status: **plan only, nothing built, nothing changed on the live tethr.** This document is the
umbrella. `tasks/phase-29.md` (models, effort, logins, other engines) is one part of it; where the two
differ, this one wins.

## The short version

Five things stand between today's tethr and a team relying on it:

1. **tethr and its agents don't share one set of current facts.** The $900 against $1,200 budget is
   one case of a general gap. Fix: Phase 30, "One truth". Do this first; it is the problem Mark has
   today and it depends on nothing else.
2. **Everything runs on one person's Claude login.** It runs out, and Anthropic's terms don't support
   one person's login doing work for teammates or for a product. Fix: the company's own API key for
   the company's work, each person's own Claude login for their own chats, with model and effort
   settings and a cost meter first (Phase 29.1, then Phase 32).
3. **tethr doesn't know who is talking, and anyone signed in would act as Mark.** Fix: Phase 31
   (identity and roles), then Phase 33 (each person's own chat, notifications and connectors).
4. **The connectors belong to Mark's Claude account.** His Gmail, Calendar and Stripe access is what
   every chat and agent uses. Fix: connections owned by the company or by a named person (Phase 33).
5. **It lives on one laptop, and about twenty of its stores sit outside the database and outside every
   backup.** Fix: Phase 34.

Plus a short list of safety fixes that are wrong even with one user (Phase 30, alongside).

Order: **30 (one truth, safety fixes) → 30b (the live team map) → 29.1 (model, effort, cost meter) →
31 (identity, roles) →
32 (company key, personal logins, limits) → 33 (own chats, own connectors) → 34 (always on)**. A
teammate should not get a sign-in before 31 is done.

## How this was audited

Four read-only code audits (people and sign-in; shared facts between agents; operations and hosting;
model supply), a read-only look at the live tethr for the budget case and for token use, and the
official docs for terms and prices.

Checked directly by me: the budget timeline and notes on the live tethr; the token totals; Anthropic's
pricing page and its Claude Code legal page; the dropped memory save in `memory/notes.ts`; the route
guards named under Finding 5. The rest comes from the audit passes with file references; line numbers
should be re-checked when each fix is made.

## Finding 1: the budget mismatch

What happened, from the live data:

| When | What |
|---|---|
| Nov 10, 4:35 pm | In @paid-ads' chat, a $1,200 a month test budget is approved. |
| Nov 10, 11:16 pm | @tethr saves a note: one new Search campaign with three ad groups "sharing the one approved ~$1,200/mo budget". It is a decision note, so it loads into **every turn of every agent**. |
| Nov 11, 1:45 to 2:00 am | In @paid-ads' chat, Mark and @paid-ads cut the plan: two ad groups, $30 a day (about $900 a month). The card is approved, the campaign is built and switched on. |
| Nov 11, 2:47 am | @paid-ads saves a note with the new plan and figure. It reads like a status (live, a campaign id, a daily rate), so memory files it as "kept": it only appears when a message happens to match it. |
| Nov 12, 7:22 pm | The main chat: paid ads is "only spending 18% of its $1,200/mo cap". |

The ad account today: $30 a day, about $912 a month planned. The Google Ads spending cap in
Integrations: empty. So "the $1,200 cap" was never a setting anywhere.

Why, in the code:

1. **The old decision stays in every turn and its correction doesn't.** Memory keeps decision notes
   loaded and moves status-like notes out (`memory/notes.ts` `statusScore`, `chooseCore`). Nothing
   links the two or lets the newer one replace the older.
2. **An agent can't fix a note it didn't save**, and worse: when an agent saves a note that nearly
   duplicates someone else's, the save is silently dropped and the tool says "matched a note already
   kept (updated it)" (`notes.ts`, the near-duplicate branch; `assistant/memory-tools.ts`). The agent
   believes it corrected the record.
3. **The live figure is never in tethr's context.** The ad account's budgets are read only by the
   spend guard (`spend/guard.ts`). No section of the generated CLAUDE.md shows them. tethr sees the
   real number only if it decides to run `google_ads_report`.
4. **A change sends nothing to tethr.** An automatic or approved change is logged
   (`spend/log.ts`, the activity log) and that's all. tethr hears through the agent's report, whose
   note carries the task title and the agent's own one-line summary. An approval decided in an agent's
   chat notes only that chat.
5. **The rule meant to prevent this allows it.** tethr's instructions say to take a budget "from
   memory, the goals, the ad account or the person" and to say which; its own example is a figure from
   memory (`workspace.ts`, DECIDING). Sources aren't ranked and no fresh read is required.
6. **An approved budget has no home.** It lives in chat text and memory notes, not in the one setting
   the gate enforces.
7. **A long-running chat remembers what it said.** The main chat's Claude session is resumed for up to
   150k tokens; its own earlier "$1,200" statements stay in its history and nothing contradicts them.

The same gap exists for: campaign and ad states; an agent's own caps and tool settings (invisible to
tethr and to the agent itself); decisions made on cards in other chats; what each agent is working on
right now; goal targets that tethr adjusts by itself (a bell, but no note). There is also no rule
about who owns a campaign: tethr and an agent are held to different caps on the same account, and the
"a person changed this recently" check ignores changes made by another agent.

## Finding 2: one person's subscription

**It runs out.** Token use recorded since the reset (Nov 7 to 12, agents from Nov 10): 62.6 million
cache-read tokens and 0.77 million output tokens, almost no fresh input. @paid-ads (20.1M) and the
main chat (19.7M) are two thirds of it; the other eight agents share the rest. Every one of those
turns ran on Sonnet at the default effort, including scheduled runs and the Slack idea check.

**The terms.** Anthropic's Claude Code legal page (read 2026-11-12):

- Subscription sign-in "is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team,
  and Enterprise subscription plans and is designed to support ordinary use of Claude Code".
- "Developers building products or services … should use API key authentication through Claude
  Console or a supported cloud provider."
- "Each end user must authenticate with their own Anthropic API key, Claude subscription plan
  credentials, or 3P inference provider credential."
- A company may set up its own API key "for use by the customer's own authorized users", billed to the
  key's owner. And nothing prevents "an end user from signing in to the unmodified Claude Code binary
  with their own Claude subscription".
- "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage."

So the two supported routes for a team are: **the company's own API key**, and **each person signed in
with their own seat**. One person's login serving teammates is neither. Mark using his own login for
his own chats is fine. A team of agents running around the clock on a personal seat is the part that
is both fragile and outside "ordinary, individual usage". This is not legal advice; the page says to
ask Anthropic sales about a specific case, and that is a step in Phase 32.

For tethr as a product sold to other companies, the API key route is the only one.

**What an API key costs.** Prices from Anthropic's pricing page (per million tokens):

| Model | Input | Cache write (5 min) | Cache read | Output |
|---|---|---|---|---|
| Haiku 5.5 (prompts up to 100k) | $0.10 | $0.125 | $0.01 | $0.50 |
| Sonnet 5 (what tethr runs today) | $2 | $2.50 | $0.20 | $10 |
| Sonnet 5.5 | $2 | $2.50 | $0.10 | $10 |
| Opus 5.5 | $4 | $5 | $0.20 | $20 |

The recorded use above comes to about **$20** at Sonnet 5 rates ($12.50 of cache reads, $7.70 of
output). tethr does not record cache-write tokens, so the real figure is higher. My estimate, not a
measurement: a few hundred dollars a month for the whole team of agents at this week's pace on Sonnet,
and a fraction of that once scheduled and background work runs on Haiku, which is twenty times cheaper
per token. Phase 29.1 adds a meter that makes this exact before any decision.

**What an API key loses.** The claude.ai connectors (Gmail, Calendar, Drive, Slack, Stripe, Mercury)
load only under a subscription sign-in. Hooks, the approval gate, tethr's own tools, sessions and
settings all work the same. tethr's own connections are unaffected: Google Ads, the Slack bot, the
Drive folder, Jev, PostHog. So the connector question (Finding 4) decides which work can move to a key.

**Other engines.** Codex works on a ChatGPT plan but has no access to these connectors and its safety
hook lets a call through when the hook fails. Gemini's subscription can't be driven by another app.
Both are in `tasks/phase-29.md` and stay later, optional steps.

## Finding 3: people

tethr asks only "is this a person or an agent", and in a few places "is this an instance admin". It
never asks which person. Blockers before a second person signs in:

- **B1. Everyone would act through Mark's login and connectors.** The gate decides from the
  connector's mode and the agent's settings; the person isn't part of the decision
  (`assistant/hook-handler.ts`, the tools endpoint in `routes/tethr.ts`). Approvals are keyed by chat
  and call, not by person. Any teammate could read Mark's mail through the chat, and any other could
  approve what it asked for.
- **B2. The model is never told who is speaking.** `requestedByUserId` is stored on the run and never
  used when the turn is built. The company text says "You're talking with <the admin's first name>".
  The Slack asker is dropped before the turn starts.
- **B3. Nothing links a sign-in to a person on the team.** `tethr_members.user_id` exists and no code
  reads or writes it. The admin and member roles are used only for Slack approvers and wording.
- **B4. Any member can change who is in charge.** Adding, editing and removing people, and setting the
  admin's Slack ID, need only "a person" (`routes/tethr-setup.ts`). A member could make themselves
  admin, or point the admin's Slack ID at themselves and then drive the chat and approve from Slack.

High:

- Any person can decide any approval card; the agent's person is told, not required. The reviewer is
  recorded as a raw id (`gating.ts`).
- Integrations, autonomy, the spending cap, the shell switch, the chat engine, agent settings and
  pausing are open to every person.
- Every chat is company-wide: side chats have no owner, any chat's turns can be read by id (agents'
  chats and the admin's Slack DMs included), anyone can stop a turn, start a chat over, or edit
  someone else's queued message. The main chat is one Claude session shared by everyone.
- The synced Drive folder and all uploads are visible to every member.

Medium: notifications have one read state for the whole company; "Needs you" is everyone's list; the
people memory store (each person's preferences) is readable and editable by any member; setup,
questions and checklists are one per company.

What core already has and tethr doesn't use: invites and join requests, company memberships with
owner, admin, operator and viewer roles, permission grants, per-user state patterns, and the real
user id on every request in signed-in mode.

## Finding 4: connections belong to one person

| Connection | Whose it is today | Works on an API key |
|---|---|---|
| Google Ads | tethr's own tools, company credentials | yes |
| Slack (listen, post, DMs) | tethr's own bot | yes |
| Drive folder "00 Tethr" | Mark's Google Drive for Desktop on this Mac | yes, on this Mac only |
| Jev, PostHog | company keys | yes |
| Stripe | Mark's claude.ai connector | no; Stripe's own server with a restricted key replaces it |
| Slack (read and search as a user) | Mark's claude.ai connector | no |
| Gmail, Calendar, Drive files | Mark's claude.ai connectors, his personal accounts | no; these are personal by nature |
| Mercury | Mark's claude.ai connector | no |

Two kinds are mixed together today: things the company owns (ads, payments, the shared folder, the
Slack workspace) and things a person owns (their mail, their calendar). Agents and teammates should
reach the first kind through the company, and the second kind only in that person's own chats.

## Finding 5: operations and safety

Blockers for "a small team relies on this":

- **About twenty instance-folder stores are outside Postgres and outside every backup**: the chat
  list and Claude sessions, the taint record, Integrations and autonomy settings, the pause switch,
  setup, studies, questions, checklists, memory provenance, the growth map, the connector change log
  with the month's spend count, and the built-in memory files and learned skills. A corrupt file is
  read as empty and then overwritten (`company-store.ts`, `chats.ts`, `integrations.ts` and others).
  Losing the wrong one resets a safety: the taint record, the pause switch, the spend count.
- **Nothing runs while the Mac is asleep or off.** Missed schedules are skipped, not caught up. Slack
  messages sent while it's down are not replayed.

High:

- **Work in flight is lost on a restart.** Queued and running turns are marked failed at boot; a Slack
  turn never replies; a study is closed as failed.
- **No handling for usage limits or a missing CLI**: the person sees raw error text; a scheduled run
  fails; an agent's task goes to blocked (covered by Phase 32).
- **Monitoring doesn't see the chat.** Deep health checks the database and core's heartbeat only.
  Server errors reach the bell, not Slack. The only "server down" signal is the desktop app's post.
- **The container image can't run today's chat**: no sign-in path, no Chromium for PDFs, no PDF text
  reader, an unpinned CLI, and the stores above on a disk that is wiped on redeploy. `railway.toml`,
  RUNBOOK.md and MIGRATION-NOTES.md describe the old engine.
- **Database backups are hourly but stay on the same disk**, and cover Postgres only.

Safety items that are wrong even with one user:

- **Routes open to agent keys.** Several routes check only company access, which an agent's key
  passes: an agent's profile (including its own auto-approve switch), the overseer roster (which feeds
  Slack approvers), the pause switch, the engine mode, memory seeding, import, divisions, agent
  creation, reverting an org change, revising an output, adding Drive folders, marking notifications
  read (`routes/tethr.ts`).
- **Open from the Nov 11 security audit**, more serious with several people or a public address: every
  server secret reaches the Claude process's environment; in Slack, "ok" approves the newest card and
  anyone can pause or resume; the Slack events signature check is skipped when no secret is set;
  request bodies and cookies reach the logs; no size limit on a message; the spend cap's check and
  record aren't atomic; dependency updates (better-auth, sharp, vite, multer, dompurify).

Upgrade risk: the fork is 914 commits behind upstream, and about 46 changed core files are not in the
DECISIONS.md table of core changes.

## The enhancement

### Phase 30: one truth (first). Medium

Goal: the main chat, every agent and every person see the same current facts, and a change made by one
is known to the others on their next turn.

1. **"Right now" in every turn.** A new section of the generated CLAUDE.md, built from live sources
   each turn and never from saved text (`server/src/tethr/facts/live.ts`, new):
   - Google Ads, when connected: each live campaign with its daily budget, the planned monthly total,
     the approved budget and who set it, the last change and who made it. Read through the existing
     ad-account adapter, cached ten minutes, with the read time shown. If the read fails, the section
     says so and tells tethr to run a report before quoting a figure.
   - Budgets: one line per connection that can spend: the approved monthly budget, planned or spent
     against it.
   - The team now: per agent, running or waiting and on what, up to three open task titles, the last
     report time.
   It is company-level text, the same for every chat, so turns running side by side can't conflict.
2. **One change feed.** A `tethr_changes` table (migration 0100): when, who (agent, person or tethr),
   what kind, the subject, from, to, how (on its own, approved by whom, by hand), which chat. Written
   wherever something material changes: an outward action that ran (the gate and the tools endpoint),
   a cap or mode on Integrations or in an agent's settings, an agent paused, rescheduled or given a new
   person, a goal target moved, a money or outward approval decided. Read by:
   - a "Recent changes" section in CLAUDE.md (seven days, twelve lines, money and state first);
   - a note to each chat that should know: the main chat always, the lead, the agent that owns the
     thing changed. This also corrects what a long-running chat said earlier;
   - the check-in and daily review briefs ("changed since your last review");
   - the memory check below, and the Activity page.
3. **An approved budget is a setting, in one place.** Tool `set_budget {connection, monthly_usd, why}`
   for tethr and leads: raising is always a card for the agent's person or an admin; lowering applies
   at once. The approval writes the connection's monthly cap, the same number the gate enforces. One
   budget per ad account, shared by tethr and the agents that use it. With none set, "Right now" says
   so and Integrations shows "No approved budget. The account is planned at $912 a month."
4. **Memory stops contradicting the present.**
   - Fix the dropped save: an agent's near-duplicate of someone else's note is kept, as an update to
     the older one, and the tool reports what actually happened.
   - Replace on evidence: the `memory` tool's `add` takes `replaces` (a note id or quoted text). It
     applies at once when the same turn holds the evidence: the person's own message in that chat, or
     a change recorded in that turn. The older note is retired with "replaced by … on …, because …",
     never deleted. Without evidence it is a card. A note a person saved needs a person's message or a
     card.
   - Every note shows its date and who saved it wherever it is rendered ("11/10, @tethr").
   - On every save and every change record: an active note in the same area that states a different
     figure for the same thing is marked "may be out of date since …" at once, and one upkeep run
     proposes the patch (applied for the agent's own note, a card for anyone else's).
   - When memory is full, a note carrying a newer figure for something an every-turn note states is
     never the one moved out; the older note is patched instead.
   - A note about something with a live source (a budget, a campaign's state, a cap, a schedule) is
     stamped on save: "figure as of <date>; Right now has the live one".
5. **Rules of evidence.** tethr's "Deciding" text ranks sources: Right now, then Recent changes, then
   settings, then memory as history only. A budget, a spend or a state is never quoted from memory
   when Right now has it. Every figure in a report names its source and time.
6. **Reports and decisions carry the changes.** A report's note to tethr and to the lead lists what
   the turn changed, from the feed, in addition to the agent's summary. A decision a person makes while
   talking to an agent is recorded with `record_decision {what, value}` (allowed only when the
   person's message is in that turn) and reaches tethr through the feed.
7. **Who owns what.** A connection an agent can change has one owning agent (the ad account:
   @paid-ads). A change to it by tethr or another agent goes to the owner as a task, or is a card. The
   "someone changed this recently" check covers changes by any other actor, not only people.
8. **Safety fixes alongside:** person-only guards (admin-only where right) on the routes open to
   agent keys; admin-only for people, the admin's Slack ID, Integrations, autonomy, the shell switch,
   the engine and setup; the activity log names the agent that acted (it says @tethr for every
   automatic action today); the connector change log joins the reset list.

Tests: `tethr-one-truth.test.ts` replays the incident (tethr saves the $1,200 note; an agent changes
the plan and the budget in its own chat with an approval; the main chat's next turn shows $912
planned, the change line and the note; the old note is marked and then replaced; the agent's save is
not dropped), plus `set_budget`, ownership, the route guards, and the rules text.

Done when: on a throwaway with a stand-in ad account, the main chat asked "how is paid doing against
its budget" answers with the new figure and its source, with no tool call, right after an agent
changed it in another chat.

### Phase 30b: the live team map. Medium (right after Phase 30, on its change feed)

Mark, on github.com/alexeyw/lot-map: "I found this and love the UI for tethr on the team and all that
figure out how to use it best."

What it is: a Claude Code plugin (MIT) that draws a live map beside the chat: a centre, a ring of
stations (Memory, Files, Shell, Network, Agents, Skills), a pulse out when a call starts and back when
it ends, red for a refusal or failure, clock hands for a long call, a ring for how full the context
is, and a feed of the last 16 events.

What tethr takes from it: the idea and the reading rules, drawn in tethr's own React and brand. Its
classifier (`hooks/classify.ts`) is plain TypeScript that sorts a tool call into a station and keeps
names only (a file's last two path parts, a web host without its path); tethr's turns use the same
tool names, so that logic ports with the license notice. Its drawing code targets Claude Code's
plugin pane and doesn't.

What tethr doesn't do: install the plugin into tethr's own Claude sessions. Those are headless (no
pane to draw in), and a plugin there receives every tool call's full input. Mark can install it in
his own Claude Code if he wants it there; that is separate from tethr.

Why this isn't the galaxy again (removed Nov 11 as "an overwhelming bunch of dots"): the stations are
the people and agents already on the Team page, nothing moves unless something is happening, and the
feed says in words what each pulse was.

1. **Team page, "Live"** (the org chart becomes the map): tethr in the centre, people above, agents
   below, the connections that can change things at the sides (the ad account with its budget
   against the approved one). A run starting sends a pulse from tethr (or the lead) to the agent,
   which stays lit with its elapsed time; a change sends a pulse from the agent to the connection,
   then one to everyone who was told (Phase 30's feed, made visible); a card sends a pulse to the
   person it waits on, who stays amber until they answer; a failure or a limit hold is red. Under it,
   the feed: the last 16 events in plain words with times. Tapping a node opens what the Team page
   opens today.
2. **In a chat**: the working pill opens the same map for that one chat, with what it touches as the
   stations (you, memory, files, the web, each connection, the team, skills, approvals), the context
   ring (tethr already tracks it for the 150k rotation), and the model and effort it is running on.
3. **Data**: one `GET /tethr/:c/activity?since=` (and core's live-events socket for push) merging run
   starts and ends, each step sorted into a station, cards made and decided, reports, the change feed
   and holds. Labels are names only, never content. Under Phase 33 a member sees only the agents and
   chats they may see.
4. **Brand**: monochrome pulses; color only in the status dots tethr already uses (working, needs a
   person, stopped). Reduced motion shows states without travel. On a phone the map folds to the feed.

Tests: the classifier (ported cases plus tethr's own tools and connectors), the activity route (names
only, per-person visibility), UI lib tests for the event-to-pulse rules.

### Phase 29.1: model, effort and a cost meter. Small

As written in `tasks/phase-29.md` (a default, a chip per chat, a setting per agent, a row per kind of
background work), plus:

- **A cost meter.** Every run records all four token counts (cache writes included, read from the
  stream in tethr's own parser) and what it would cost at API rates (`llm/pricing.ts` gets the current
  table). Integrations shows "this week would cost $X on an API key", by agent and by kind of work.
  One week of this turns the estimate in Finding 2 into a number.
- The migration there becomes 0101 (`tethr_changes` takes 0100).

### Phase 31: people, part 1: identity and roles. Medium

Nobody new signs in before this is done.

1. **Who is calling.** `currentMember(req)` beside `requirePerson`: a signed-in user is linked to a
   `tethr_members` row (`user_id`), set when an invite is accepted. "Add someone" on the Team page
   sends a real invite (core's invites and memberships). On a single-user local install the implicit
   user is the admin.
2. **Rights in one small map** (`rights.ts`): admin (everything), member (chat, their own cards, their
   own agents' settings inside the limits), viewer (read). Money and outward approvals: an admin, or
   the agent's person up to the approved budget. Every decision records the member and their name.
3. **tethr knows who is speaking.** Every turn opens with who it's from ("From Alec, COO"), in the app
   and from Slack. The persona and the generated text stop assuming one person. People notes in memory
   are private to that person and the admins.
4. **The app knows who you are**: "you" is right on cards, in the bell and in Needs you.
5. Signed-in mode (`authenticated`) becomes the supported way to run with more than one person.

### Phase 32: brains for a team. Medium to large

Replaces 29.2 in `tasks/phase-29.md` and keeps its limit handling.

1. **The company brain: the company's own API key**, in a Console workspace with a monthly limit, set
   on the Environment page. It runs what is done for the company: agents' tasks, scheduled work, Sage,
   idea checks, and the chats of anyone without a login of their own. With real dollars, the budgets
   tethr already has (the company line, each agent's hard stop) start to mean something: "This month:
   $41 of $300."
2. **Personal brains: each person's own Claude login.** A member links their own seat (their own
   folder, one command in the terminal, a Check button; tethr never sees a password). Their own chats
   run on it, with their own limits and their own claude.ai connectors. When it runs out, their chats
   fall back to the company key if an admin allows it, under a per-person monthly cap.
3. **Which brain runs what** is a setting per kind of work (the rows from 29.1 gain "runs on: the
   company key, or the owner's login").
4. **Limits**: the gauge, the limit card, holds for background work, and the switch, as in 29.2.
5. **Moving agents to the key** happens agent by agent, once nothing they use is a personal connector.
   Today @paid-ads uses the Stripe connector from Mark's account; it moves after Stripe is a company
   connection (Phase 33). Agents that use only tethr's tools and the web can move at once.
6. **Ask Anthropic sales** to confirm the per-person seat pattern for an internal tool.

### Phase 33: people, part 2, and connections with an owner. Large

1. **Your own chat.** Each member has their own ongoing chat with tethr. Side chats have an owner and
   are private unless shared with the team. An agent's chat is open to its person and the admins.
   Today's main chat becomes the admin's.
2. **Yours, not everyone's**: notifications have a recipient and their own read state; Needs you shows
   yours (admins can switch to everyone's); a queued message can be changed only by its sender;
   uploads follow their chat.
3. **Connections have an owner.** Company: Google Ads, the Slack bot, the shared folder, Jev, PostHog,
   and Stripe through Stripe's own server with a restricted key. Personal: a member's Gmail, Calendar
   and Drive files, reachable only in that member's own chats on their own login, never by an agent
   unless that member lends it to a named agent. The gate checks the person as well as the connection.
   A connection is known by its label whichever server provides it, so modes and rules carry over.
4. **Slack**: each member links their Slack account (matched by email). A DM to tethr is their own
   chat. Approving from Slack works for their own cards only.

### Phase 34: always on. Medium (the first step is small and can ship with Phase 30)

1. **Now:** a store that can't be parsed fails loudly and keeps a copy; it is never read as empty. The
   instance stores, the built-in memory files and the learned skills go into the hourly backup, and
   the backup is copied off the Mac.
2. **Stores into Postgres**: one small key-value table behind `companyStore` for most, real tables for
   the ones that grow (chats and sessions, questions, checklists, studies). The taint record, the pause
   switch and the spend count go first.
3. **Restart-safe work**: queued turns are kept and sent again at boot; an interrupted Slack turn says
   so in its thread; a schedule missed by a few hours runs once.
4. **Health**: deep health covers the brain (signed in, key valid, on hold), the Slack connection, the
   Drive folder and the turn failure rate; repeated failures post to Slack; an outside pinger watches
   the health address.
5. **A host that stays up.** First: one always-on Mac (a mini), running a production build as a
   service; everything works as it does today. Later, once agents are on the company key: a container
   or cloud host with a pinned CLI, Chromium and a PDF reader in the image, managed Postgres, signed-in
   mode, file storage in S3, and the Drive folder through a service account. For teammates' access
   before that: Tailscale, never an ngrok address.
6. **Paperwork**: RUNBOOK.md, MIGRATION-NOTES.md and `railway.toml` updated; the DECISIONS.md table of
   core changes reconciled with the real diff; a merge window with upstream before hosting.

### Later, optional

Codex as a second engine and Gemini by API key (`tasks/phase-29.md`, 29.3 and 29.4). The remaining
security audit items are folded into the phase that touches their code; the ones marked for several
people or a public address must be closed before Phase 34's cloud step.

## What is safe today

- **Don't give a teammate a sign-in yet.** Anyone signed in acts as Mark, with his mail, his Stripe
  access and every setting.
- Teammates can already be an agent's person (reports and approval notes reach them in Slack) and use
  the shared Drive folder.
- **The stale budget note**: on the Memory page, edit tethr's Nov 10 note to say the plan is two ad
  groups at $30 a day (about $900 a month, cut Nov 11). One minute, and the main chat is right again
  until Phase 30 makes this automatic.
- To get tethr running again: sign the Mac's Claude CLI in to the team account and reconnect the
  connectors (`tasks/phase-29.md`, 29.0).

## Decisions for Mark (my pick first)

1. **Start with Phase 30 and the safety fixes.** Yes.
2. **A company API key for the company's work**, with a monthly limit. Yes, after one week of the cost
   meter; start the limit at $300.
3. **Teammates' chats:** each on their own Claude seat with the company key as a fallback (they keep
   their own mail and calendar connectors), or the company key only (simpler, no personal
   connectors). My pick: their own seat with the fallback.
4. **Chats:** private by default and shareable, or everything open to the team. My pick: private by
   default; an agent's chat open to its person and the admins.
5. **Who approves money:** admins only, or also the agent's person up to the approved budget. My pick:
   both.
6. **The host:** an always-on Mac first, cloud after Phase 33. My pick: the Mac first.
7. **Ask Anthropic sales** about per-person seats for an internal tool. Mark's to send.

## Not in this plan

- Any change to the patient-data wall or to what counts as medical.
- Running a team of agents on one person's subscription as the long-term setup.
- Anything on the live tethr: every step is built in a worktree, checked on a throwaway instance, and
  committed locally on `mark-sandbox`; nothing is pushed.
