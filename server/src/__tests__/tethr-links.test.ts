import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureWorkspace } from "../tethr/assistant/workspace.js";
import { CHECKLIST_LIMITS, ChecklistInputError, parseChecklist } from "../tethr/assistant/checklists.js";
import { PERSON_TOOL_DEFS } from "../tethr/assistant/person-tools.js";
import { DEFAULT_TEAM } from "../tethr/integrations.js";
import { agentIdentityText } from "../tethr/team-spec.js";
import { teamContextText, type TeamAgent } from "../tethr/team.js";

// Phase 35 (Mark: "if tethr gives me a recommendation like go here or go there
// adding links and stuff would be super helpful so I can open the tab"): tethr and
// its agents link where they point, and a checklist step can name its page.

describe("tethr links where it points", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-links-"));
    process.env.TETHR_WORKSPACE_DIR = path.join(dir, "workspace");
    process.env.TETHR_ASSISTANT_HOME = path.join(dir, "home");
  });
  afterEach(() => {
    delete process.env.TETHR_WORKSPACE_DIR;
    delete process.env.TETHR_ASSISTANT_HOME;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("tells the chat to link the web page, the tethr page or the file it means, and never to make one up", async () => {
    const { claudePath } = await ensureWorkspace();
    const md = fs.readFileSync(claudePath, "utf8");
    expect(md).toMatch(/^<!-- tethr:generated v13\./);
    const talking = md.slice(md.indexOf("## Talking with the team"), md.indexOf("## Deciding what to do"));
    expect(talking).toContain("link it in Markdown so they can open it with a tap");
    expect(talking).toContain("[Needs you](/queue)");
    expect(talking).toContain("[Integrations](/tethr-settings)");
    expect(talking).toContain("[the plan](files/plans/next-steps.md)");
    expect(talking).toContain("Never make up an address");
    expect(talking).toContain("the page it happens on in url");
  });

  it("tells every agent the same, except the sealed learner", () => {
    const base = { tag: "@paid-ads", name: "Paid Ads", title: "Paid search lead", mission: "Run paid search.", instructions: "Test Google Ads.", connectors: [] };
    const identity = agentIdentityText(base);
    expect(identity).toContain("link it in Markdown");
    expect(identity).toContain("[Needs you](/queue)");
    expect(identity).toContain("Never make up an address");
    expect(identity).toContain("the page it happens on in url");
    expect(agentIdentityText({ ...base, tag: "@sage", sandbox: true })).not.toContain("link it in Markdown");
  });

  it("gives tethr each agent's chat link in Your team", () => {
    const agent = {
      agentId: "a1",
      tag: "@seo",
      name: "SEO",
      title: "SEO lead",
      mission: "Grows search traffic.",
      paused: false,
      threadId: "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f",
      lead: false,
      leadTag: null,
      sandbox: false,
      schedule: null,
      ownerRole: "growth",
      connectors: [],
      goalTitle: null,
    } as unknown as TeamAgent;
    expect(teamContextText([agent], { settings: DEFAULT_TEAM })).toContain("Active. Its chat: /chat?chat=5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f.");
  });
});

describe("a checklist step's page", () => {
  const steps = (url: unknown) => ({ title: "Fix the final URLs", steps: [{ do: "Open the campaign", url }, "Change the URL"] });

  it("keeps a plain https address, and leaves the step without one when none is given", () => {
    const parsed = parseChecklist(steps("https://ads.google.com/aw/campaigns?campaignId=123"));
    expect(parsed.steps[0]).toEqual({ do: "Open the campaign", detail: null, copy: null, url: "https://ads.google.com/aw/campaigns?campaignId=123" });
    expect(parsed.steps[1]).toEqual({ do: "Change the URL", detail: null, copy: null });
    expect("url" in parsed.steps[1]!).toBe(false);
    expect(parseChecklist(steps("")).steps[0]).not.toHaveProperty("url");
  });

  it("refuses anything but a public https page, and says how to fix it", () => {
    for (const bad of [
      "http://ads.google.com/",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,hi",
      "https://user:secret@ads.google.com/",
      "https://localhost:3100/queue",
      "https://127.0.0.1/",
      "https://192.168.1.5/admin",
      "https://intranet/",
      "ads.google.com/aw",
      `https://ads.google.com/${"a".repeat(CHECKLIST_LIMITS.url)}`,
      42,
    ]) {
      expect(() => parseChecklist(steps(bad)), String(bad)).toThrow(ChecklistInputError);
    }
    expect(() => parseChecklist(steps("http://ads.google.com/"))).toThrow(/must start with https:\/\//);
    expect(() => parseChecklist(steps("ads.google.com"))).toThrow(/or leave url out/);
  });

  it("is in the tool's own description, so the model knows to give it", () => {
    const def = PERSON_TOOL_DEFS.find((d) => d.name === "checklist")!;
    const step = (def.inputSchema as { properties: { steps: { items: { properties: Record<string, { description: string }> } } } }).properties.steps.items.properties;
    expect(step.url!.description).toContain("https://");
    expect(step.url!.description).toContain("Open button");
  });
});
