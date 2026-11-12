import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@paperclipai/db";
import { skillsForJob, AGENT_SKILLS_MAX } from "../tethr/growth-map/playbooks.ts";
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
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `s${i}`, description: "x" }));
    expect(skillsForJob("Paid ads", many, Object.fromEntries(many.map((s) => [s.name, "paid_ads"])))).toHaveLength(AGENT_SKILLS_MAX);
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
    const given = await runTethrTool("update_agent", { agent: agent.tag, skills: ["landing-page-trust"] }, ctx);
    expect(given.text).toContain(`${agent.tag} now has landing-page-trust`);
    expect((await team.get(companyId, agent.tag))!.skills.map((s) => [s.name, s.given])).toEqual([
      ["landing-page-trust", true],
      ["telehealth-search-campaign-structure", false],
    ]);
    expect((await runTethrTool("update_agent", { agent: agent.tag, skills: ["no-such-skill"] }, ctx)).isError).toBe(true);
    // team_list shows each agent's skills, for tethr's oversight.
    expect((await runTethrTool("team_list", {}, ctx)).text).toContain("Skills: landing-page-trust, telehealth-search-campaign-structure (its area's)");

    // The agent loads a skill in its own chat: noted with its tag. Sage's notes show it.
    const loaded = await runTethrTool("skill_view", { name: "telehealth-search-campaign-structure" }, { ...ctx, threadId: agent.threadId });
    expect(loaded.isError).toBeFalsy();
    const since = new Date(Date.now() - 3_600_000);
    expect(loadedBy(companyId, agent.tag, since).get("telehealth-search-campaign-structure")).toBe(1);
    const digest = (await teamDigest(db, companyId, since)).join("\n");
    expect(digest).toContain(`- ${agent.tag} (Paid search lead): Runs paid search ads.`);
    expect(digest).toContain("Skills: landing-page-trust (given), telehealth-search-campaign-structure.");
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
  });
});
