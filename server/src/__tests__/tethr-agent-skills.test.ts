import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@paperclipai/db";
import { skillsForJob, matchSkillsToJob, AGENT_SKILLS_MAX } from "../tethr/growth-map/playbooks.ts";
import { loadedBy, recordSkillUse, skillUseSince } from "../tethr/learn/skill-use.ts";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

// Phase 28 (Mark, 2026-11-11): "ensure that sage is applying skills there and has
// capacity to truly learn and improve. it should also by default monitor the
// current agents to give them better skills to do their job. the main tethr agent
// should oversee it all and even recommend other agents…"

describe("an agent's skills", () => {
  const learned = [
    { name: "telehealth-search-campaign-structure", description: "Structure for small budgets" },
    { name: "telehealth-ad-certification-gate", description: "Certify before drug terms" },
    { name: "instagram-format-selection-by-goal", description: "Reels or carousels" },
  ];
  const areas = { "telehealth-search-campaign-structure": "paid_ads", "telehealth-ad-certification-gate": "paid_ads", "instagram-format-selection-by-goal": "content" };

  it("are the ones given to it first, then its job's area's; a given one that's gone is left out", () => {
    const skills = skillsForJob("Paid search lead: runs Google Ads campaigns", learned, areas, ["instagram-format-selection-by-goal", "deleted-skill"]);
    expect(skills).toEqual([
      { name: "instagram-format-selection-by-goal", description: "Reels or carousels", given: true },
      { name: "telehealth-search-campaign-structure", description: "Structure for small budgets", given: false },
      { name: "telehealth-ad-certification-gate", description: "Certify before drug terms", given: false },
    ]);
    // A job no area fits gets only what it was given.
    expect(skillsForJob("Keeps the shared drive tidy", learned, areas, [])).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `search-campaign-${i}`, description: "Search campaign steps" }));
    expect(skillsForJob("Paid search campaigns", many, Object.fromEntries(many.map((s) => [s.name, "paid_ads"])))).toHaveLength(AGENT_SKILLS_MAX);
    // Once the team has decided an agent's skills, that list is the whole list.
    expect(skillsForJob("Paid search lead: runs Google Ads campaigns", learned, areas, ["instagram-format-selection-by-goal"], { curated: true }).map((s) => s.name)).toEqual([
      "instagram-format-selection-by-goal",
    ]);
  });

  // Mark, 2026-11-11: "tighten it". His real agents and skills: each gets only what fits its job.
  it("matches skills to a job by the words they share, not the whole growth area", () => {
    const real = [
      ["blog-to-social-repurposing-workflow", "Turn one article into a week of social posts", "content"],
      ["condition-landing-page-structure", "One matched landing page per ad angle, not homepage", "conversion"],
      ["content-review-workflow", "Draft-to-published status via folders or labels", "content"],
      ["drive-maintenance-cadence", "Weekly/monthly/quarterly Drive upkeep rhythm", "content"],
      ["instagram-format-selection-by-goal", "Pick Reels/carousel/Stories by the job, not habit", "content"],
      ["lead-to-sale-conversion-tracking", "Tie ad clicks to sales without a custom API client", "paid_ads"],
      ["lesson-travel-assistance-and-insurance-companies-are-ac", "Travel assistance and insurance companies are actively look…", "partnerships"],
      ["low-traffic-landing-test-method", "How to A/B test condition pages without big traffic", "conversion"],
      ["organic-social-cadence-and-format-mix", "Cadence and Reels/carousel/Stories mix for lean IG/FB", "content"],
      ["shared-drive-folder-structure", "Shared Drive setup - function folders, naming, versions", "content"],
      ["telehealth-ad-certification-gate", "Certify before building drug-term telehealth search ads", "paid_ads"],
      ["telehealth-landing-copy-trust", "Plain-language copy and honest trust cues", "conversion"],
      ["telehealth-search-campaign-structure", "Match type, structure and negatives for small ad budgets", "paid_ads"],
    ];
    const skills = real.map(([name, description]) => ({ name: name!, description: description! }));
    const where = Object.fromEntries(real.map(([n, , a]) => [n!, a!]));
    const fits = (job: string) => matchSkillsToJob(job, skills, where).map((m) => m.name).sort();
    expect(fits("Workspace organization. Keep Tethr's files/ and Drive folder organized and consistent so nothing needs hunting, and answer placement/naming questions before new files are created.")).toEqual([
      "shared-drive-folder-structure",
    ]);
    expect(fits("Paid ads results reconciler. Reconcile reported Google Ads spend/clicks/conversions against Stripe's actual new-customer counts each week, so the team tracks real blended CPA.")).toEqual([
      "lead-to-sale-conversion-tracking",
    ]);
    expect(fits("Paid search keyword & query miner. Keep Google Search keyword and negative-keyword lists current for travel-health Rx terms, so paid-ads campaigns stay on high-intent, compliant queries.")).toEqual([
      "telehealth-ad-certification-gate",
      "telehealth-search-campaign-structure",
    ]);
    expect(fits("Conversion tracking spec & verification. Turn tracking/attribution gaps (like Google Ads conversion tracking) into dev-ready specs, then verify the implementation against Stripe and Google Ads data.")).toEqual([
      "lead-to-sale-conversion-tracking",
    ]);
  });
});

describe("skill use", () => {
  it("counts loads per skill and per agent, and keeps only the newest", async () => {
    const company = "00000000-0000-4000-8000-00000000beef";
    const t0 = new Date("2026-11-11T10:00:00.000Z");
    await recordSkillUse(company, { name: "paid-ads", kind: "playbook", by: "@paid-ads" }, t0);
    await recordSkillUse(company, { name: "telehealth-search-campaign-structure", kind: "learned", by: "@paid-ads" }, t0);
    await recordSkillUse(company, { name: "telehealth-search-campaign-structure", kind: "learned", by: "@tethr" }, new Date(t0.getTime() + 60_000));
    const since = new Date(t0.getTime() - 1);
    const uses = skillUseSince(company, since);
    expect(uses.get("learned:telehealth-search-campaign-structure")).toMatchObject({ count: 2, by: ["@paid-ads", "@tethr"] });
    expect(uses.get("playbook:paid-ads")?.count).toBe(1);
    expect([...loadedBy(company, "@paid-ads", since).entries()]).toEqual([
      ["paid-ads", 1],
      ["telehealth-search-campaign-structure", 1],
    ]);
    // Later than every use: nothing.
    expect(skillUseSince(company, new Date(t0.getTime() + 3_600_000)).size).toBe(0);
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describePg = support.supported ? describe : describe.skip;

describePg("Sage gives agents skills, and tethr oversees it", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let companyId!: string;
  let dir!: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-agent-skills-"));
    for (const [env, name] of [
      ["TETHR_LEARNING_FILE", "learning.json"],
      ["TETHR_STUDIES_FILE", "studies.json"],
      ["TETHR_MEMORY_FILE", "memory.json"],
      ["TETHR_GROWTH_MAP_FILE", "map.json"],
      ["TETHR_SETUP_FILE", "setup.json"],
      ["TETHR_CHATS_FILE", "chats.json"],
      ["TETHR_INTEGRATIONS_FILE", "integrations.json"],
      ["TETHR_PAUSED_FILE", "paused.json"],
      ["TETHR_QUESTIONS_FILE", "questions.json"],
      ["TETHR_SKILL_USE_FILE", "skill-use.json"],
    ] as const) {
      process.env[env] = path.join(dir, name);
    }
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_MEMORY_DIR = path.join(dir, "memory");
    process.env.TETHR_SKILLS_DIR = path.join(dir, "playbooks");
    fs.mkdirSync(path.join(dir, "playbooks", "paid-ads"), { recursive: true });
    fs.writeFileSync(path.join(dir, "playbooks", "paid-ads", "SKILL.md"), "---\nname: paid-ads\ndescription: Paid ads\n---\nStart with one campaign.\n");
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-tethr-agent-skills-");
    db = createDb(tempDb.connectionString);
    const { seedTethrCore } = await import("../tethr/seed/tethr-core.ts");
    companyId = (await seedTethrCore(db)).companyId;
  }, 60_000);

  afterAll(async () => {
    delete process.env.TETHR_SKILLS_DIR;
    await tempDb?.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("an agent is told its skills, can be given more at once, and Sage sees what it did", async () => {
    const { teamService, teamConnectorLabels } = await import("../tethr/team.ts");
    const { validateTeamSpec, agentTaskText } = await import("../tethr/team-spec.ts");
    const { saveSkill } = await import("../tethr/hermes/memory-layer.ts");
    const { setSkillArea } = await import("../tethr/growth-map/store.ts");
    const { runTethrTool } = await import("../tethr/assistant/tethr-tools.ts");
    const { teamDigest } = await import("../tethr/learn/observe.ts");
    const team = teamService(db);
    const agent = await team.create(
      companyId,
      validateTeamSpec(
        { name: "Paid Ads", title: "Paid search lead", mission: "Runs paid search ads.", instructions: "Plan and run paid search campaigns for the company.", connectors: ["Gmail"] },
        { takenTags: await team.takenTags(companyId), connectors: teamConnectorLabels(companyId) },
      ),
      { userId: "mark", via: "approval" },
    );
    const body = "# Steps\n\n1. One campaign.\n2. Exact and phrase match.\n3. Negatives from day one.";
    await saveSkill(companyId, { name: "telehealth-search-campaign-structure", description: "Structure for small budgets", body });
    await setSkillArea(companyId, "telehealth-search-campaign-structure", "paid_ads");
    await saveSkill(companyId, { name: "landing-page-trust", description: "Trust cues on landing pages", body });
    await setSkillArea(companyId, "landing-page-trust", "conversion");

    // Its area's skill reaches it; every task lists it.
    const before = (await team.get(companyId, agent.tag))!;
    expect(before.skills.map((s) => s.name)).toEqual(["telehealth-search-campaign-structure"]);
    const task = agentTaskText(before, { identifier: "WD-9", title: "Build the first campaign", brief: null });
    expect(task).toContain("Skills tethr learned for your job: telehealth-search-campaign-structure (Structure for small budgets)");
    expect(task).toContain("load the ones that fit this work with skill_view");

    // tethr gives it another at once (no card); an unknown name is refused.
    const ctx = { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: companyId };
    const given = await runTethrTool("update_agent", { agent: agent.tag, skills: ["landing-page-trust", "telehealth-search-campaign-structure"] }, ctx);
    expect(given.text).toContain(`${agent.tag} now loads landing-page-trust, telehealth-search-campaign-structure`);
    // tethr decided: that list is now its whole list (no word-matching on top).
    expect((await team.get(companyId, agent.tag))!.skills.map((s) => [s.name, s.given])).toEqual([
      ["landing-page-trust", true],
      ["telehealth-search-campaign-structure", true],
    ]);
    expect((await runTethrTool("update_agent", { agent: agent.tag, skills: ["no-such-skill"] }, ctx)).isError).toBe(true);
    // team_list shows each agent's skills, for tethr's oversight.
    expect((await runTethrTool("team_list", {}, ctx)).text).toContain("Skills: landing-page-trust, telehealth-search-campaign-structure");

    // The agent loads a skill in its own chat: noted with its tag. Sage's notes show it.
    const loaded = await runTethrTool("skill_view", { name: "telehealth-search-campaign-structure" }, { ...ctx, threadId: agent.threadId });
    expect(loaded.isError).toBeFalsy();
    const since = new Date(Date.now() - 3_600_000);
    expect(loadedBy(companyId, agent.tag, since).get("telehealth-search-campaign-structure")).toBe(1);
    const digest = (await teamDigest(db, companyId, since)).join("\n");
    expect(digest).toContain(`- ${agent.tag} (Paid search lead): Runs paid search ads.`);
    expect(digest).toContain("Skills: landing-page-trust (given), telehealth-search-campaign-structure (given).");
    expect(digest).toContain("Loaded since then: telehealth-search-campaign-structure ×1.");

    // tethr asks Sage to study for an agent that isn't there: refused before anything starts.
    expect((await runTethrTool("study", { topic: "How small telehealth teams run search ads", for_agent: "@nobody" }, ctx)).text).toMatch(/no agent @nobody/);
  });

  it("a study for an agent gives it every skill the study saves", async () => {
    const { teamService } = await import("../tethr/team.ts");
    const { studiesStore } = await import("../tethr/learn/studies.ts");
    const { recordSkillChange } = await import("../tethr/learn/study.ts");
    const team = teamService(db);
    const agent = (await team.get(companyId, "@paid-ads"))!;
    const study = {
      id: crypto.randomUUID(),
      kind: "learn" as const,
      trigger: "observed" as const,
      by: "@sage",
      forAgent: agent.tag,
      asked: null,
      status: "applying" as const,
      depth: "quick" as const,
      topic: "Negative keywords for small search budgets",
      why: "@paid-ads kept wasting spend",
      area: "paid_ads",
      questions: [],
      baseline: null,
      findings: [],
      researchSummary: null,
      verdicts: [],
      summary: null,
      skills: [],
      reason: null,
      runs: {},
      cardRunId: null,
      mainCardRunId: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    await studiesStore.update(companyId, (s) => ({ ...s, studies: [study as never, ...(s.studies ?? [])] }));
    await recordSkillChange(
      db,
      companyId,
      study as never,
      { name: "negative-keywords-small-budget", description: "Negatives that save a small budget", area: "paid_ads", body: "# Steps\n\n1. Add the obvious negatives on day one.\n2. Review search terms weekly." } as never,
      { applyMode: "auto", agent: { agentId: agent.agentId, tag: "@sage" } },
    );
    const after = (await team.get(companyId, agent.tag))!;
    expect(after.skills.find((s) => s.name === "negative-keywords-small-budget")).toMatchObject({ given: true });

    // Sage names the other agents a new skill fits (for_agents): they get it too.
    const writer = await team.create(
      companyId,
      (await import("../tethr/team-spec.ts")).validateTeamSpec(
        { name: "Ad Writer", title: "Search ad copywriter", mission: "Writes search ads.", instructions: "Write and refresh responsive search ads each week." },
        { takenTags: await team.takenTags(companyId), connectors: [] },
      ),
      { userId: "mark", via: "approval" },
    );
    await recordSkillChange(
      db,
      companyId,
      study as never,
      { name: "search-ad-headlines", description: "Headlines that pass review", area: "paid_ads", body: "# Steps\n\n1. Lead with the condition.\n2. One claim per headline.", forAgents: [writer.tag] } as never,
      { applyMode: "auto", agent: { agentId: agent.agentId, tag: "@sage" } },
    );
    expect((await team.get(companyId, writer.tag))!.skills.map((s) => s.name)).toContain("search-ad-headlines");
  });

  // Mark: "all of what you're doing also should be done by the team itself automatically going forward".
  it("Sage matches skills to agents on its own when the team or the skills change", async () => {
    const { teamService } = await import("../tethr/team.ts");
    const { studiesStore } = await import("../tethr/learn/studies.ts");
    const { fitDue, fitContext } = await import("../tethr/learn/study.ts");
    const { learningStore } = await import("../tethr/learn/store.ts");
    const { runTethrTool } = await import("../tethr/assistant/tethr-tools.ts");
    const team = teamService(db);
    // Something changed since the last fit (there was none): due.
    expect(await fitDue(db, companyId)).toBe(true);
    const { listing, key } = await fitContext(db, companyId);
    expect(listing).toContain("@ad-writer · Search ad copywriter");
    expect(listing).toContain("- search-ad-headlines [Paid ads]: Headlines that pass review");
    await learningStore.update(companyId, (s) => ({ ...s, fitKey: key }));
    expect(await fitDue(db, companyId)).toBe(false);

    // The fit itself: Sage sets each agent's whole list.
    const fit = {
      id: crypto.randomUUID(), kind: "fit", trigger: "observed", by: "@sage", asked: "Match skills to agents", status: "applying", depth: "quick",
      topic: "Match skills to agents", why: null, area: null, questions: [], baseline: null, findings: [], researchSummary: null, verdicts: [],
      summary: null, skills: [], reason: null, runs: {}, cardRunId: null, mainCardRunId: null, startedAt: new Date().toISOString(), finishedAt: null,
    };
    await studiesStore.update(companyId, (s) => ({ ...s, studies: [fit as never, ...(s.studies ?? [])] }));
    const ctx = { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: companyId, studyId: fit.id, room: "apply" };
    const res = await runTethrTool("fit_skills", { agents: [{ tag: "@ad-writer", skills: ["search-ad-headlines", "no-such-skill"], why: "It writes the ads." }, { tag: "@nobody", skills: [] }] }, ctx as never);
    expect(res.text).toContain("Set skills for @ad-writer (1)");
    expect(res.text).toContain("@ad-writer: no skill called no-such-skill");
    expect(res.text).toContain("no agent @nobody");
    const writer = (await team.get(companyId, "@ad-writer"))!;
    expect(writer.skills.map((s) => [s.name, s.given])).toEqual([["search-ad-headlines", true]]);
    // Outside a fit, fit_skills does nothing.
    const notFit = await runTethrTool("fit_skills", { agents: [{ tag: "@ad-writer", skills: [] }] }, { ...ctx, studyId: undefined } as never);
    expect(notFit.isError).toBe(true);
  });

  // Code review, 2026-11-11: upkeep used Sage's pace, and a failed fit tried again on every run.
  it("upkeep never takes Sage's daily learning, and a fit that failed waits a day", async () => {
    const { studiesStore } = await import("../tethr/learn/studies.ts");
    const { fitDue, studyAllowed } = await import("../tethr/learn/study.ts");
    const { learningStore } = await import("../tethr/learn/store.ts");
    await studiesStore.update(companyId, () => ({ studies: [] }));
    await learningStore.update(companyId, (s) => ({ ...s, pace: { preset: "light" }, fitKey: "changed-since", fittedAt: undefined, fitTriedAt: undefined }));
    const upkeep = (kind: "fit" | "tidy") => ({
      id: crypto.randomUUID(), kind, trigger: "observed", by: "@sage", asked: null, status: "failed", depth: "quick", topic: kind, why: null, area: null,
      questions: [], baseline: null, findings: [], researchSummary: null, verdicts: [], summary: null, skills: [], reason: "it failed", runs: {},
      cardRunId: null, mainCardRunId: null, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    });
    await studiesStore.update(companyId, (s) => ({ ...s, studies: [upkeep("fit") as never, upkeep("tidy") as never] }));
    // Light pace is one study a day: a fit and a tidy today still leave it.
    expect(studyAllowed(companyId, "observed")).toBeNull();
    // The team changed, so a fit is due; once one was tried (even one that failed), not again for a day.
    expect(await fitDue(db, companyId)).toBe(true);
    await learningStore.update(companyId, (s) => ({ ...s, fitTriedAt: new Date().toISOString() }));
    expect(await fitDue(db, companyId)).toBe(false);
    expect(await fitDue(db, companyId, new Date(Date.now() + 25 * 3_600_000))).toBe(true);
  });

  it("update_agent applies whole or not at all, skills: null brings back the match, and a newer gift always reaches the agent", async () => {
    const { teamService, GIVEN_SKILLS_MAX } = await import("../tethr/team.ts");
    const { saveSkill } = await import("../tethr/hermes/memory-layer.ts");
    const { runTethrTool } = await import("../tethr/assistant/tethr-tools.ts");
    const team = teamService(db);
    const ctx = { workspaceDir: path.join(dir, "workspace"), db, companyId, threadId: companyId };
    const agent = (await team.get(companyId, "@paid-ads"))!;
    expect(agent.paused).toBe(false);
    const before = agent.skills.map((s) => s.name);

    // A bad field: nothing applies, not the pause or the skills that came with it.
    const bad = await runTethrTool("update_agent", { agent: agent.tag, pause: true, skills: [], title: "x" }, ctx);
    expect(bad.isError).toBe(true);
    const unchanged = (await team.get(companyId, agent.tag))!;
    expect(unchanged.paused).toBe(false);
    expect(unchanged.skills.map((s) => s.name)).toEqual(before);

    // An empty list means none at all, and says so; null goes back to the automatic match.
    const none = await runTethrTool("update_agent", { agent: agent.tag, skills: [] }, ctx);
    expect(none.text).toContain("not even ones that fit its job");
    expect((await team.get(companyId, agent.tag))!.skills).toEqual([]);
    const back = await runTethrTool("update_agent", { agent: agent.tag, skills: null }, ctx);
    expect(back.text).toContain("back to the automatic match");
    expect((await team.get(companyId, agent.tag))!.skills.some((s) => !s.given)).toBe(true);

    // At the limit, the newest skill given (a study for this agent) still reaches it; the oldest goes.
    const names = Array.from({ length: GIVEN_SKILLS_MAX + 1 }, (_, i) => `gift-${i}`);
    for (const name of names) await saveSkill(companyId, { name, description: `Gift ${name}`, body: "# Steps\n\n1. Do the thing well." });
    await runTethrTool("update_agent", { agent: agent.tag, skills: names.slice(0, GIVEN_SKILLS_MAX) }, ctx);
    expect((await runTethrTool("update_agent", { agent: agent.tag, skills: names }, ctx)).isError).toBe(true);
    await team.giveSkill(companyId, agent.tag, names[GIVEN_SKILLS_MAX]!);
    const told = (await team.get(companyId, agent.tag))!.skills.map((s) => s.name);
    expect(told).toContain(names[GIVEN_SKILLS_MAX]);
    expect(told).not.toContain(names[0]);
    expect(told).toHaveLength(GIVEN_SKILLS_MAX);
  });
});
