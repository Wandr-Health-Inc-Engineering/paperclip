import { Plug } from "lucide-react";
import { agentNodeId, connectionNodeId, personNodeId, TETHR_NODE, type ActivityNodes } from "@paperclipai/shared/tethr-activity";
import { Nebula } from "@/components/tethr/Nebula";
import { tethrIcon } from "@/components/tethr/primitives";
import { agentAria, agentLine, budgetLine, connectionAria, dotOf, personAria, tethrAria, tethrLine, type LiveStates } from "@/lib/tethr-live-events";
import type { PlacedNode } from "@/lib/tethr-live-map";
import type { NodeView } from "./LiveMap";

// How each node on the Team page's live map is drawn: tethr as the nebula,
// a person as their initials, an agent as its own icon (a sub-agent the same,
// smaller), a connection as a port with its name inside.

/** An icon's size inside a node of radius `r`: a little larger, in proportion, in a sub-agent's small one. */
const glyphSize = (r: number) => Math.round(Math.min(18, r < 12 ? r * 1.15 : r * 0.86));
/** Initials never go under 10px, however small the node. */
const initialsSize = (r: number) => Math.max(10, Math.round(r * 0.55));

const UNKNOWN: NodeView = { look: "station", face: null, dot: null, working: false, sub: null, aria: "" };

/**
 * A function from a placed node to how it looks now. `states` decides the dots
 * and who is working (the server's states live, the replayed ones in a replay);
 * `timed` says whether the quiet lines may read the clock (not in a replay).
 */
export function teamNodeView(nodes: ActivityNodes, states: LiveStates, now: number, timed: boolean): (node: PlacedNode) => NodeView {
  const people = new Map(nodes.people.map((p) => [personNodeId(p.id), p]));
  const agents = new Map(nodes.agents.map((a) => [agentNodeId(a.tag), a]));
  const connections = new Map(nodes.connections.map((c) => [connectionNodeId(c.label), c]));

  return (node) => {
    const state = states[node.id];
    const dot = dotOf(state);
    const working = state?.state === "working";
    if (node.id === TETHR_NODE) {
      // Its line follows what the map shows: the clock only while its turn is drawn as running.
      const shown = { ...nodes, tethr: { ...nodes.tethr, running: working && timed } };
      return { look: "tethr", face: <Nebula still={!working} className="text-[40px] text-foreground" />, dot: null, working, sub: tethrLine(shown, now), aria: tethrAria(nodes, now) };
    }
    const person = people.get(node.id);
    if (person) {
      const waiting = state?.count ?? 0;
      return {
        look: "person",
        face: <span style={{ fontSize: initialsSize(node.r) }}>{person.initials}</span>,
        dot,
        working: false,
        sub: person.title || null,
        aria: personAria({ ...person, waiting }),
        count: waiting,
      };
    }
    const agent = agents.get(node.id);
    if (agent) {
      const sub = node.kind === "satellite";
      const size = glyphSize(node.r);
      const Icon = tethrIcon(agent.icon);
      return {
        look: sub ? "sub" : "agent",
        face: <Icon className="shrink-0" style={{ width: size, height: size }} />,
        dot,
        working,
        // While its pulse is still on the way (or in a replay) it reads as at rest: when it runs.
        sub: agent.paused ? "paused" : timed && state?.state === agent.state ? agentLine(agent, nodes, now) : node.sub,
        // A sub-agent has no label on the map, so its name leads what is read aloud.
        aria: sub ? `${agent.name}, ${agentAria(agent, nodes, now)}` : agentAria(agent, nodes, now),
        dim: agent.paused,
      };
    }
    const connection = connections.get(node.id);
    if (connection) return { look: "port", face: <Plug className="h-[11px] w-[11px] shrink-0" />, dot: null, working: false, sub: budgetLine(connection), aria: connectionAria(connection) };
    if (node.kind === "port") return { look: "port", face: null, dot: null, working: false, sub: null, aria: `${node.name} connections`, inert: true };
    return UNKNOWN;
  };
}
