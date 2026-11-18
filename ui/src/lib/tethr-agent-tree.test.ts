import { describe, expect, it } from "vitest";
import { agentChatHref, agentTree, descendantCount, isAgentChatActive, isTethrAgent, nodeHolds } from "./tethr-agent-tree";

const a = (id: string, reportsTo: string | null = null) => ({ id, reportsTo });
const shape = (nodes: ReturnType<typeof agentTree<{ id: string; reportsTo: string | null }>>): unknown =>
  nodes.map((n) => (n.children.length ? [n.agent.id, shape(n.children)] : n.agent.id));

describe("the sidebar's agent tree", () => {
  it("nests a sub-team under its lead, and leaves the top of the org flat", () => {
    const agents = [a("tethr"), a("paid-ads", "tethr"), a("sage", "tethr"), a("keywords", "paid-ads"), a("reporting", "paid-ads")];
    expect(shape(agentTree(agents))).toEqual(["tethr", ["paid-ads", ["keywords", "reporting"]], "sage"]);
  });

  it("is the flat list it always was when nobody has a sub-team", () => {
    const agents = [a("tethr"), a("scout", "tethr"), a("sage", "tethr")];
    expect(shape(agentTree(agents))).toEqual(["tethr", "scout", "sage"]);
  });

  it("keeps the order it was given, at every level", () => {
    const agents = [a("reporting", "paid-ads"), a("sage", "tethr"), a("paid-ads", "tethr"), a("tethr"), a("keywords", "paid-ads")];
    expect(shape(agentTree(agents))).toEqual(["sage", ["paid-ads", ["reporting", "keywords"]], "tethr"]);
  });

  it("shows an agent whose lead isn't in the list at the top, and survives a reporting loop", () => {
    expect(shape(agentTree([a("orphan", "gone"), a("tethr")]))).toEqual(["orphan", "tethr"]);
    const looped = agentTree([a("tethr"), a("x", "y"), a("y", "x")]);
    expect(looped.map((n) => n.agent.id).sort()).toEqual(["tethr", "x", "y"]);
  });

  it("knows what's under a node", () => {
    const [, lead] = agentTree([a("tethr"), a("paid-ads", "tethr"), a("keywords", "paid-ads"), a("deep", "keywords")]);
    expect(descendantCount(lead!)).toBe(2);
    expect(nodeHolds(lead!, (agent) => agent.id === "deep")).toBe(true);
    expect(nodeHolds(lead!, (agent) => agent.id === "paid-ads")).toBe(false);
  });
});

describe("tethr in the sidebar", () => {
  it("knows tethr by its tag, not its name or icon", () => {
    expect(isTethrAgent({ adapterConfig: { agentTag: "@tethr", heartbeatMode: "digest" } })).toBe(true);
    expect(isTethrAgent({ adapterConfig: { agentTag: "@paid-ads" } })).toBe(false);
    expect(isTethrAgent({ adapterConfig: null })).toBe(false);
    expect(isTethrAgent({})).toBe(false);
  });
});

describe("an agent's row opens its chat (phase 35)", () => {
  const thread = "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";

  it("sends tethr to the ongoing chat, a team agent to its own, and anything else to its page", () => {
    expect(agentChatHref({ adapterConfig: { agentTag: "@tethr" } })).toBe("/chat");
    expect(agentChatHref({ adapterConfig: { agentTag: "@paid-ads", engine: "session", threadId: thread } })).toBe(`/chat?chat=${thread}`);
    // A classic agent, a hidden configuration, and a thread id that isn't one.
    expect(agentChatHref({ adapterConfig: { agentTag: "@radar", heartbeatMode: "digest" } })).toBeNull();
    expect(agentChatHref({ adapterConfig: {} })).toBeNull();
    expect(agentChatHref({ adapterConfig: { engine: "session", threadId: "../../x" } })).toBeNull();
    expect(agentChatHref({ adapterConfig: { engine: "routing", threadId: thread } })).toBeNull();
  });

  it("is active only while that chat is the one open", () => {
    const agent = `/chat?chat=${thread}`;
    expect(isAgentChatActive(agent, { pathname: "/WD/chat", search: `?chat=${thread}` })).toBe(true);
    expect(isAgentChatActive(agent, { pathname: "/WD/chat", search: `?chat=${thread}&focus=r1` })).toBe(true);
    expect(isAgentChatActive(agent, { pathname: "/WD/chat", search: "" })).toBe(false);
    expect(isAgentChatActive(agent, { pathname: "/WD/queue", search: `?chat=${thread}` })).toBe(false);
    expect(isAgentChatActive("/chat", { pathname: "/chat", search: "" })).toBe(true);
    expect(isAgentChatActive("/chat", { pathname: "/WD/chat", search: "?focus=r1" })).toBe(true);
    expect(isAgentChatActive("/chat", { pathname: "/WD/chat", search: `?chat=${thread}` })).toBe(false);
    expect(isAgentChatActive("/chat", { pathname: "/WD/chat", search: "?chat=new" })).toBe(false);
  });
});
