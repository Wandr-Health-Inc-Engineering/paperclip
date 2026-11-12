# Phase 28: skills that reach the agents, and tethr overseeing it all (2026-11-11)

Mark: "for the skills page ensure that sage is applying skills there and has capacity to truly
learn and improve. it should also by default monitor the current agents to give them better skills
to do their job. the main tethr agent should oversee it all and even recommend other agents or
whatever to improve the overall health of the business to close gaps."

What was already true: Sage's studies save skills and place them on a growth area (the Skills page
shows them; 13 on Mark's instance). What was missing: agents were told only about installed
playbooks, never the skills Sage made for their job; Sage never looked at what the agents did; nobody
could tell whether a skill was ever loaded; tethr's daily review didn't look at skills or Sage.

## Build

1. **Skill use is recorded** (`learn/skill-use.ts`, store `tethr-skill-use.json`, in the reset list):
   every `skill_view` (a learned skill) and every `Skill` call the hook sees (a playbook), with who
   loaded it (an agent's tag or @tethr; never Sage's own rooms). Kept: the last 500 uses.
2. **Agents have skills.** `TeamAgent.skills` = the ones given to it (`adapterConfig.skills`) plus the
   learned skills placed on its job's growth area (at most 8). Every task turn's identity text lists
   them with their one-line descriptions: load the ones that fit with skill_view before starting; a
   learned skill is about this company, so it wins over a playbook. `update_agent {skills}` (tethr or a
   lead) gives skills at once, no card: it's knowledge, not a new power.
3. **Sage watches the agents by default.** The observation digest gains "Your team's agents": each
   agent's job, its skills, which it loaded this week, its tasks (done / blocked / failed, titles
   masked) and its struggles (failed turns, blocked steps, cards turned down, questions it had to
   ask). The plan prompt puts agents first: a struggling agent, or one with no skill for the job it
   does every week, gets a study for that job (`plan_study {for_agent}`). A study for an agent hands
   every skill it saves to that agent, and the apply room is told whose job it's for.
4. **Sage keeps improving what it made.** The digest shows each of its skills with how often it was
   loaded and whether the agent using it still struggles, so a study can rewrite a skill that isn't
   working, and an unused one is visible.
5. **tethr oversees.** tethr's `study` tool takes `for_agent`. The daily review brief adds a health
   check: the Skills page's biggest gaps against the goals → propose an agent for an unowned one, ask
   Sage to study for a struggling agent, give an agent a skill it should be loading; one or two moves.
   CLAUDE.md's "Running the team" says the same in a line.
6. **Skills page:** a Sage line under the summary (watching N agents, last thing it learned, or that
   it's off, with a link to Learning). A learned skill's reader says who it's for and how often it was
   loaded this week; a chip shows a small count when it was loaded.

## Then: tighten it, and let the team do it (same day)

Mark: "Yes, tighten it", then mid-build: "all of what youre doing also should be done by the team itself
automatically going forward so it knows". So the word-matching rule is only the default until the team
decides; Sage's `fit` upkeep (when agents or skills change, at most daily) decides each agent's whole list,
and every skill Sage saves names the agents it fits. A list the team set replaces the guess for good.

## Not changed

Sage's sealed rooms and the crossing screen (only the topic and questions reach the web). Defaults on
Mark's instance: Sage, its pace and tethr's daily review stay as he set them; nothing is run there.
