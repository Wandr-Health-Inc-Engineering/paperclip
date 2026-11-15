// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrIntegrationConnector, TethrIntegrations } from "@/api/tethr";

const lendConnection = vi.fn(async () => ({ label: "Gmail", loginId: "mac", lentTo: ["@ads"] }));
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, lendConnection } };
});

const { ConnectionsCard } = await import("./ConnectionsCard");

const connector = (over: Partial<TethrIntegrationConnector>): TethrIntegrationConnector => ({ label: "Gmail", provider: "personal", logins: [], usedBy: [], ...over }) as TethrIntegrationConnector;
const mine = { loginId: "mac", login: "This computer's login", owner: { memberId: "m1", name: "Mark Karam" }, mine: true, seen: true, lentTo: ["@ads"] };
const integrations = (connectors: TethrIntegrationConnector[], people: TethrIntegrations["people"] = []) => ({ connectors, people }) as unknown as TethrIntegrations;

describe("whose connections, on Integrations", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    lendConnection.mockClear();
  });
  const show = (data: TethrIntegrations) => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <ConnectionsCard companyId="c1" integrations={data} />
        </QueryClientProvider>,
      ),
    );
  };
  const lendButton = (tag: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === tag)!;

  it("groups the company's and yours, and lends yours to an agent by name", async () => {
    show(
      integrations([
        connector({ label: "Tethr tools", provider: "company" }),
        connector({ label: "Stripe", provider: "company", viaCompanyKey: true }),
        connector({ label: "Gmail", logins: [mine], usedBy: ["@ads", "@scout"] }),
      ]),
    );
    expect(host.textContent).toContain("Tethr tools · Stripe (the company key)");
    expect(host.textContent).toContain("This computer's login");
    // Lent to @ads already; @scout has it as a tool and can be lent it.
    expect(lendButton("@ads").getAttribute("aria-pressed")).toBe("true");
    expect(lendButton("@scout").getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      lendButton("@scout").click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(lendConnection).toHaveBeenCalledWith("c1", "Gmail", { agentTag: "@scout", lent: true, loginId: "mac" });
    await act(async () => {
      lendButton("@ads").click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(lendConnection).toHaveBeenLastCalledWith("c1", "Gmail", { agentTag: "@ads", lent: false, loginId: "mac" });
  });

  it("says there is nobody to lend to when no agent has it as a tool", () => {
    show(integrations([connector({ label: "Google Calendar", logins: [{ ...mine, lentTo: [] }] })]));
    expect(host.textContent).toContain("No agent has it as a tool");
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("shows an admin what each person has connected by name only, with no way to lend it", () => {
    const alecs = { loginId: "l2", login: "Alec", owner: { memberId: "m2", name: "Alec Rivera" }, mine: false, seen: true, lentTo: ["@helper"] };
    show(integrations([connector({ label: "Tethr tools", provider: "company" }), connector({ label: "Gmail", logins: [alecs], usedBy: ["@helper"] })], [{ memberId: "m2", name: "Alec Rivera", login: "Alec", connections: ["Gmail", "Google Calendar"] }]));
    expect(host.textContent).toContain("Alec Rivera (Alec): Gmail, Google Calendar. Lent to @helper.");
    expect(host.textContent).toContain("Names only");
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("shows nothing when the server doesn't say whose connections are", () => {
    show(integrations([connector({ provider: null })]));
    expect(host.textContent).toBe("");
  });
});
