import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { agents } from "./agents.js";
import { tethrSubagents } from "./tethr_subagents.js";
import { heartbeatRuns } from "./heartbeat_runs.js";
import type { TethrRunMeta } from "@paperclipai/shared";

export interface TethrRouteHop {
  layer: "helm" | "agent" | "subagent" | "tool";
  actorTag: string;
  decision: string;
  reason: string;
  at: string;
  // Phase 18 chat turns (assistant runner) — optional, type-only additions.
  /** Raw tool name, e.g. "mcp__claude_ai_Gmail__search_threads". */
  tool?: string;
  /** Claude's tool_use id, to match the result to the call. */
  toolUseId?: string;
  status?: "running" | "ok" | "failed" | "blocked";
  /** For file writes/edits: path relative to the 00 Tethr folder. */
  file?: string;
}

export const tethrRouteRuns = pgTable(
  "tethr_route_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    requestText: text("request_text").notNull(),
    requestedByUserId: text("requested_by_user_id"),
    // Phase 31: the person on the team (tethr_members.id) a turn is from, in the
    // app or from Slack. Null for turns tethr starts and for runs from before this.
    requestedByMemberId: uuid("requested_by_member_id"),
    invocationSource: text("invocation_source").notNull().default("console"),
    // Console conversations: follow-ups share the first run's id as threadId.
    threadId: uuid("thread_id"),
    // Origin key for continuity across surfaces (e.g. "slack:<channel>:<threadTs>"
    // or "slack:im:<channel>"). Lets a reply in the same Slack thread/DM resume
    // the same conversation thread instead of starting a context-free run.
    sourceKey: text("source_key"),
    status: text("status").notNull().default("routing"),
    hops: jsonb("hops").$type<TethrRouteHop[]>().notNull().default([]),
    agentId: uuid("agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    subagentId: uuid("subagent_id").references(() => tethrSubagents.id, {
      onDelete: "set null",
    }),
    heartbeatRunId: uuid("heartbeat_run_id").references(() => heartbeatRuns.id, {
      onDelete: "set null",
    }),
    resultText: text("result_text"),
    error: text("error"),
    llmProvider: text("llm_provider"),
    durationMs: integer("duration_ms"),
    // Phase 29.1: what a chat turn ran on (model, effort, kind of work) and what
    // it used (all four token counts, and the cost at API rates). Null for runs
    // from before this, and for runs that never reached a model.
    runMeta: jsonb("run_meta").$type<TethrRunMeta>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    companyCreatedIdx: index("tethr_route_runs_company_created_idx").on(
      table.companyId,
      table.createdAt,
    ),
    companyStatusIdx: index("tethr_route_runs_company_status_idx").on(
      table.companyId,
      table.status,
    ),
    companySourceKeyIdx: index("tethr_route_runs_company_source_key_idx").on(
      table.companyId,
      table.sourceKey,
      table.createdAt,
    ),
  }),
);
