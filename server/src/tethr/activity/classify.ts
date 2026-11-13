import type { TethrRouteHop } from "@paperclipai/db";
import { classifyStep, type ClassifiedStep } from "@paperclipai/shared/tethr-activity";
import { parseMcpTool } from "../assistant/policy.js";

// The live team map (phase 30b): one tool step of a turn (a run hop), sorted
// into the station it touches. The station idea follows alexeyw/lot-map (MIT).
// The rules live in @paperclipai/shared/tethr-activity so the chat map in the
// UI reads a step the same way; here the connector's label comes from the
// gate's own helper, never from the hop's text.
//
// Names only: a hop's `decision` and `reason` can quote a search, a message or
// a tool's input, so nothing of them is kept but a web host and a read file's
// name. Pure, no I/O.

export type StepHop = Pick<TethrRouteHop, "tool" | "file" | "status" | "decision">;

export function classifyHop(hop: StepHop): ClassifiedStep {
  const tool = hop.tool ?? "";
  return classifyStep({ tool, connector: parseMcpTool(tool)?.connector ?? null, file: hop.file, summary: hop.decision, status: hop.status });
}
