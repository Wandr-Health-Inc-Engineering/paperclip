# Phase 36: PostHog stops asking, and tethr gets its own Claude sign-in

Mark, 2026-12-01: "I keep getting prompts to connect posthog. I am not sure why its asking this over and over
again? We can maybe also start the transition to allow for my team account to be the main LLM engine instead of my
personal? Its the same login so not sure how to go about it. I also want to make sure it doesnt affect my work"

## What we found (read-only, live instance and this Mac)

- Nine "connect PostHog" cards since Nov 16; Mark answered "I've connected it" five times; three were open on
  Dec 1 (@error-reports, @paid-ads-reporting, @paid-ads-keyword-resear), one per agent for the same problem.
- Three different causes, all shown as the same "connect it" card:
  1. **The connector isn't there.** `claude mcp list` on this Mac's login shows every claude.ai connector
     connected except PostHog, which is gone from claude.ai. The only PostHog that works is the server added to
     Claude Code itself (`posthog`, `https://mcp.posthog.com/mcp`, connected), and tethr denies it to every turn
     (`denyRulesFor`: "the stray user-scope PostHog server", since phase 18.2). tethr counts PostHog as connected
     whenever its mode isn't Off, so "I've connected it" releases the agent, which hits the same wall and asks
     again.
  2. **The lending rule.** Alec (Nov 21) and Frank (Nov 23) joined, so personal connections now follow the loan
     rules. A sub-agent working a task its lead (@paid-ads) handed it is "work someone else asked for", so it is
     refused Mark's PostHog even though the lead's work was Mark's.
  3. **Not lent.** @error-reports has PostHog in its tools but no loan (it answers to someone other than Mark).
- The Claude CLI's startup line lists every connector's real state (`mcp_servers: [{name, status}]`, status
  `connected` / `needs-auth` / `failed`); tethr never reads it.
- This Mac's Claude login is org "Wandr", plan Max, and every tethr turn runs on it (no other login is set up), so
  tethr uses the same login as Mark's own Claude Code work. A separate `CLAUDE_CONFIG_DIR` starts signed out and
  keeps its own keychain entry ("Claude Code-credentials-<hash>"), so a tethr-only folder signed in to the Team org
  leaves Mark's own Claude Code untouched.

## Build (two lanes)

P. **Connections tell the truth** (server): the Claude Code `posthog` server is the PostHog connection (no more
   blanket deny); each turn's startup line records which connectors loaded on that login (names and states only);
   need_connection says the real cause and keeps one open card per connection for the whole team, closing it by
   itself when a later turn sees the connector loaded; a sub-agent's task inherits who asked for its lead's task.
L. **tethr's own sign-in** (server + UI): "This computer's login" can get a folder of its own: tethr makes it,
   gives the sign-in command (Mark picks the Team org in the browser), Check shows the org and plan, Check
   connectors lists what that sign-in has (`claude mcp list`), and Switch moves tethr onto it (every turn that used
   this computer's login, so agents, loans and teammates keep working); Switch back returns. Mark's own Claude
   Code keeps `~/.claude`. Saved sessions and holds on that login start over at a switch.

Then: merge, suites, docs, MANUAL-STEPS, commit to mark-sandbox. Nothing pushed.
