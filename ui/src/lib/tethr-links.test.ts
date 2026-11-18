import { describe, expect, it } from "vitest";
import { filePanelPath, linkHost, safeHttpsUrl, tethrLinkTarget, workspaceFilePath } from "./tethr-links";

// Phase 35: links in tethr's words go somewhere useful, and nothing else is a link.

const ORIGIN = "http://127.0.0.1:3100";

describe("where a link in tethr's words goes", () => {
  it("keeps a tethr page in the app", () => {
    expect(tethrLinkTarget("/queue", ORIGIN)).toEqual({ kind: "app", to: "/queue" });
    expect(tethrLinkTarget("/chat?chat=5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f", ORIGIN)).toEqual({ kind: "app", to: "/chat?chat=5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f" });
    // A full address on tethr itself is one of its pages too.
    expect(tethrLinkTarget("http://127.0.0.1:3100/tethr-settings#team", ORIGIN)).toEqual({ kind: "app", to: "/tethr-settings#team" });
  });

  it("opens a file tethr wrote in the side panel", () => {
    expect(tethrLinkTarget("files/plans/q4.md", ORIGIN)).toEqual({ kind: "file", path: "files/plans/q4.md" });
    expect(tethrLinkTarget("./files/plans/q4%20plan.md", ORIGIN)).toEqual({ kind: "file", path: "files/plans/q4 plan.md" });
    expect(tethrLinkTarget("files/report.md#numbers", ORIGIN)).toEqual({ kind: "file", path: "files/report.md" });
  });

  it("refuses a file path that climbs out or isn't a file", () => {
    for (const bad of ["files/../.claude/settings.json", "files/%2e%2e/x.md", "files/a%2Fb.md", "files/", "files//x.md", "files\\x.md", "files/a\\b.md", "plans/q4.md"]) {
      expect(workspaceFilePath(bad)).toBeNull();
    }
    expect(tethrLinkTarget("files/../secret.md", ORIGIN)).toEqual({ kind: "none" });
  });

  it("sends a page elsewhere on the web to a new tab", () => {
    expect(tethrLinkTarget("https://ads.google.com/aw/campaigns?ocid=1", ORIGIN)).toEqual({ kind: "web", url: "https://ads.google.com/aw/campaigns?ocid=1" });
    expect(tethrLinkTarget("http://example.com", ORIGIN)).toEqual({ kind: "web", url: "http://example.com/" });
  });

  it("makes nothing else a link", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<b>hi</b>",
      "mailto:someone@example.com",
      "vbscript:x",
      "//evil.example/x",
      "/\\evil.example",
      "https://user:pw@example.com/",
      "#top",
      "",
      "   ",
      null,
      undefined,
    ]) {
      expect(tethrLinkTarget(bad, ORIGIN)).toEqual({ kind: "none" });
    }
  });

  it("finds a workspace file in the side panel, and nowhere when there's no panel", () => {
    expect(filePanelPath("files/plans/q4.md", "tethr/files")).toBe("tethr/files/plans/q4.md");
    expect(filePanelPath("files/plans/q4.md", "tethr/files/")).toBe("tethr/files/plans/q4.md");
    expect(filePanelPath("files/plans/q4.md", null)).toBeNull();
  });

  it("takes only a plain https address for a checklist step, and names its site", () => {
    expect(safeHttpsUrl("https://ads.google.com/aw/overview")).toBe("https://ads.google.com/aw/overview");
    expect(safeHttpsUrl("http://ads.google.com/")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("https://a:b@ads.google.com/")).toBeNull();
    expect(safeHttpsUrl(undefined)).toBeNull();
    expect(linkHost("https://www.travelwithwandr.com/malaria")).toBe("travelwithwandr.com");
  });
});
