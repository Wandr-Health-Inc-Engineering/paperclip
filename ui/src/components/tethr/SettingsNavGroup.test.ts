import { describe, expect, it } from "vitest";
import { inSettingsGroup } from "./SettingsNavGroup";

describe("the sidebar's Settings group", () => {
  it("opens by itself on one of its pages, with the company prefix", () => {
    expect(inSettingsGroup("/WD/budgets")).toBe(true);
    expect(inSettingsGroup("/WD/tethr-settings")).toBe(true);
    expect(inSettingsGroup("/WD/company/settings/access")).toBe(true);
    expect(inSettingsGroup("/WD/chat")).toBe(false);
    expect(inSettingsGroup("/WD/budgets-old")).toBe(false);
  });
});
