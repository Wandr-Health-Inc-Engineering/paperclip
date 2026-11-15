import type { ReactNode } from "react";
import { HelpCircle, Pencil, Plug, Settings2, X } from "lucide-react";
import { agentNodeId, TETHR_NODE, type ActivityAgent, type ActivityConnection, type ActivityNodes, type ActivityPerson } from "@paperclipai/shared/tethr-activity";
import { Nebula } from "@/components/tethr/Nebula";
import { StatusDot, formatRelative, tethrIcon, type StatusTone } from "@/components/tethr/primitives";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { nextRunShort } from "@/lib/tethr-cards";
import { agentLine, dotOf, elapsedShort, money, statesOf } from "@/lib/tethr-live-events";
import { KEY_SIZE } from "@/lib/tethr-live-map";

// Beside the live map (phase 30b): the map's key, three lines in its lower-left
// corner, and a selected node's details. The details say what the Team page's
// chart says (who it answers to, when it runs, its last report, its open tasks)
// and offer the same actions. They open in the feed's column, or under the map
// when that is stacked: nothing but the key ever sits over the map.

const CLOSE = "tethr-btn tethr-btn-glass tethr-touch-sized h-7 shrink-0 gap-1 px-2.5 text-[11.5px] pointer-coarse:h-9";

/** A pulse, drawn still: a dot with its short trail, heading out or back. */
function PulseGlyph({ back = false }: { back?: boolean }) {
  return (
    <svg viewBox="0 0 22 8" className={cn("h-2 w-[22px] shrink-0 text-foreground", back && "-scale-x-100")} aria-hidden="true">
      <line x1="1" y1="4" x2="15" y2="4" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1" strokeLinecap="round" />
      <line x1="9" y1="4" x2="15" y2="4" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="18" cy="4" r="2.25" fill="currentColor" />
    </svg>
  );
}

/** The map's key. Closing it is remembered on this device; a small button brings it back. */
export function LiveKey({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  if (!open) {
    return (
      <button type="button" onClick={onOpen} aria-label="Show the map's key" title="What the map shows" className="tethr-live-key tethr-btn tethr-btn-ghost tethr-touch-sized h-7 w-7 p-0 tethr-text-3 pointer-coarse:h-9 pointer-coarse:w-9">
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
    );
  }
  const lines: Array<[glyph: ReactNode, words: string]> = [
    [<PulseGlyph key="out" />, "A pulse out is work starting"],
    [<PulseGlyph key="back" back />, "A pulse back is a report"],
    [
      <span key="dot" className="grid w-[22px] shrink-0 place-items-center">
        <StatusDot tone="warn" />
      </span>,
      "An amber dot waits on a person",
    ],
  ];
  return (
    <section aria-label="The map's key" className="tethr-live-key tethr-panel bg-[var(--live-ground)] px-3 py-[7px]" style={{ width: KEY_SIZE.width, height: KEY_SIZE.height }}>
      <ul className="space-y-[3px] text-[11.5px] leading-[15px] text-muted-foreground">
        {lines.map(([glyph, words]) => (
          <li key={words} className="flex items-center gap-2">
            {glyph}
            {words}
          </li>
        ))}
      </ul>
      <button type="button" onClick={onClose} aria-label="Close the key" title="Close" className="tethr-btn tethr-btn-ghost tethr-touch-sized absolute right-1 top-1 h-6 w-6 p-0 pointer-coarse:h-9 pointer-coarse:w-9">
        <X className="h-3 w-3" />
      </button>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-[76px] shrink-0 tethr-text-3">{label}</dt>
      <dd className="min-w-0 flex-1">{children}</dd>
    </div>
  );
}

function CardHead({ tile, name, sub, tone, state, onClose }: { tile: ReactNode; name: string; sub: string | null; tone?: StatusTone | null; state?: string | null; onClose: () => void }) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--tethr-frost)] shadow-[inset_0_0_0_1px_var(--tethr-rim)]">{tile}</span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[14px] font-medium leading-tight tracking-[-0.01em]">{name}</h2>
        {sub ? <p className="mt-0.5 truncate text-[12px] text-muted-foreground">{sub}</p> : null}
        {state ? (
          <p className="mt-1 flex items-center gap-1.5 text-[12px]">
            {tone ? <StatusDot tone={tone} className="animate-none" /> : null}
            <span className="truncate">{state}</span>
          </p>
        ) : null}
      </div>
      <button type="button" onClick={onClose} aria-label="Close the details" title="Close (Esc)" className={CLOSE}>
        <X className="h-3 w-3" />
        Close
      </button>
    </div>
  );
}

const ACTION = "tethr-btn h-8 px-3.5 text-[12.5px]";

export interface LiveDetailsProps {
  nodes: ActivityNodes;
  /** The selected node's id. */
  selected: string;
  now: number;
  /** The preview's people and agents are made up: nothing to open or change. */
  preview: boolean;
  /** The first line of an agent's last report, where the page has it. */
  reportOf?: (tag: string) => string | null;
  onSelect: (id: string | null) => void;
  /** Close: the page hands the keyboard back to the node they were about. */
  onClose: () => void;
  onSettings: (tag: string) => void;
  onEditPerson: (memberId: string) => void;
}

/** What the selected node is, what it's doing, and where to go from here. Null when the node is gone. */
export function LiveDetails(props: LiveDetailsProps) {
  const { nodes, selected } = props;
  const agent = nodes.agents.find((a) => agentNodeId(a.tag) === selected);
  const person = nodes.people.find((p) => `person:${p.id}` === selected);
  const connection = nodes.connections.find((c) => `connection:${c.label}` === selected);
  const body = agent ? (
    <AgentDetails agent={agent} {...props} />
  ) : person ? (
    <PersonDetails person={person} {...props} />
  ) : connection ? (
    <ConnectionDetails connection={connection} {...props} />
  ) : selected === TETHR_NODE ? (
    <TethrDetails {...props} />
  ) : null;
  if (!body) return null;
  return (
    <section aria-label="Details" className="tethr-live-details p-4 text-[12.5px] leading-snug">
      {body}
    </section>
  );
}

/** Whether a node id still names something on the map (it may have left since it was selected). */
export function isOnMap(nodes: ActivityNodes, id: string): boolean {
  return id === TETHR_NODE || nodes.agents.some((a) => agentNodeId(a.tag) === id) || nodes.people.some((p) => `person:${p.id}` === id) || nodes.connections.some((c) => `connection:${c.label}` === id);
}

function stateWords(agent: ActivityAgent, nodes: ActivityNodes, now: number): string {
  if (agent.paused) return "Paused";
  if (agent.state === "working") return `Working for ${elapsedShort(agent.since, now) || "a moment"}`;
  if (agent.state === "held") return agent.why ?? "Held";
  if (agent.state === "waiting") return agentLine(agent, nodes, now).replace(/^needs/, "Needs");
  return "Idle";
}

function AgentDetails({ agent, nodes, now, preview, reportOf, onSelect, onClose, onSettings }: LiveDetailsProps & { agent: ActivityAgent }) {
  const Icon = tethrIcon(agent.icon);
  const owner = nodes.people.find((p) => p.id === agent.ownerId);
  const lead = agent.leadTag ? nodes.agents.find((a) => a.tag === agent.leadTag) : undefined;
  const team = nodes.agents.filter((a) => a.leadTag === agent.tag);
  const report = reportOf?.(agent.tag);
  const next = agent.nextRunAt && !agent.paused ? nextRunShort(agent.nextRunAt, new Date(now)) : "";
  return (
    <div className="space-y-3">
      <CardHead tile={<Icon className="h-4 w-4" />} name={agent.name} sub={agent.title || agent.tag} tone={dotOf(statesOf(nodes)[agentNodeId(agent.tag)])} state={stateWords(agent, nodes, now)} onClose={onClose} />
      <dl className="space-y-1.5">
        <Fact label="Answers to">
          {owner ? owner.name : "The admin"}
          {lead ? <span className="tethr-text-3"> through {lead.tag}</span> : null}
        </Fact>
        <Fact label="Runs">{agent.schedule ?? `When ${lead?.tag ?? "tethr"} hands it work`}</Fact>
        {next ? <Fact label="Next run">{next}</Fact> : null}
        <Fact label="Last report">
          {agent.lastReportAt ? formatRelative(agent.lastReportAt) : "None yet"}
          {report ? <span className="mt-0.5 line-clamp-2 block text-muted-foreground">{report}</span> : null}
        </Fact>
        <Fact label="Open tasks">
          <span className="tabular-nums">{agent.openTasks}</span>
        </Fact>
        {team.length ? (
          <Fact label="Its team">
            <span className="flex flex-wrap gap-x-2 gap-y-0.5">
              {team.map((s) => (
                <button key={s.tag} type="button" onClick={() => onSelect(agentNodeId(s.tag))} className="tethr-touch-sized underline-offset-2 hover:underline">
                  {s.name}
                </button>
              ))}
            </span>
          </Fact>
        ) : null}
      </dl>
      {preview ? null : (
        <div className="flex flex-wrap gap-2">
          <Link to={`/chat?chat=${agent.threadId}`} className={cn(ACTION, "tethr-btn-glass")}>
            Open chat
          </Link>
          <button type="button" onClick={() => onSettings(agent.tag)} className={cn(ACTION, "tethr-btn-ghost")}>
            <Settings2 className="h-3.5 w-3.5" />
            Settings
          </button>
        </div>
      )}
    </div>
  );
}

function PersonDetails({ person, nodes, preview, onSelect, onClose, onEditPerson }: LiveDetailsProps & { person: ActivityPerson }) {
  const theirs = nodes.agents.filter((a) => a.ownerId === person.id && !a.leadTag);
  return (
    <div className="space-y-3">
      <CardHead
        tile={<span className="text-[12px] font-medium tracking-[0.02em]">{person.initials}</span>}
        name={person.name}
        sub={person.title || null}
        tone={person.waiting ? "warn" : null}
        state={person.waiting ? `${person.waiting} waiting on them` : "Nothing waiting on them"}
        onClose={onClose}
      />
      <dl className="space-y-1.5">
        <Fact label="Their agents">
          {theirs.length ? (
            <span className="flex flex-wrap gap-x-2 gap-y-0.5">
              {theirs.map((a) => (
                <button key={a.tag} type="button" onClick={() => onSelect(agentNodeId(a.tag))} className="tethr-touch-sized underline-offset-2 hover:underline">
                  {a.name}
                </button>
              ))}
            </span>
          ) : (
            "None answer to them yet"
          )}
        </Fact>
      </dl>
      {preview ? null : (
        <div className="flex flex-wrap gap-2">
          {person.waiting ? (
            <Link to="/queue" className={cn(ACTION, "tethr-btn-glass")}>
              Needs you
            </Link>
          ) : null}
          <button type="button" onClick={() => onEditPerson(person.id)} className={cn(ACTION, person.waiting ? "tethr-btn-ghost" : "tethr-btn-glass")}>
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </button>
        </div>
      )}
    </div>
  );
}

function TethrDetails({ nodes, now, preview, onClose }: LiveDetailsProps) {
  const { running, since, context, runsOn } = nodes.tethr;
  const on = [runsOn?.model, runsOn?.effort].filter(Boolean).join(", ");
  return (
    <div className="space-y-3">
      <CardHead
        tile={<Nebula still className="text-[22px] text-foreground" />}
        name="tethr"
        sub="Runs the team"
        tone={running ? "live" : null}
        state={running ? `Working for ${elapsedShort(since, now) || "a moment"}` : "Idle"}
        onClose={onClose}
      />
      <dl className="space-y-1.5">
        <Fact label="Main chat">
          {context ? (
            <span className="tabular-nums">
              {Math.round(context.fill * 100)}% full <span className="tethr-text-3">({Math.round(context.tokens / 1000)}k of {Math.round(context.limit / 1000)}k)</span>
            </span>
          ) : (
            "A fresh session"
          )}
        </Fact>
        {on ? <Fact label="Runs on">{on}</Fact> : null}
        <Fact label="Team">
          {nodes.agents.length === 1 ? "1 agent" : `${nodes.agents.length} agents`}, {nodes.people.length === 1 ? "1 person" : `${nodes.people.length} people`}
        </Fact>
      </dl>
      {preview ? null : (
        <div className="flex flex-wrap gap-2">
          <Link to="/chat" className={cn(ACTION, "tethr-btn-glass")}>
            Open chat
          </Link>
        </div>
      )}
    </div>
  );
}

function ConnectionDetails({ connection, nodes, preview, onSelect, onClose }: LiveDetailsProps & { connection: ActivityConnection }) {
  const owner = connection.owner ? nodes.agents.find((a) => a.tag === connection.owner) : undefined;
  const used = connection.planned ?? connection.spent;
  return (
    <div className="space-y-3">
      <CardHead tile={<Plug className="h-4 w-4" />} name={connection.label} sub="A connection agents can change" onClose={onClose} />
      <dl className="space-y-1.5">
        <Fact label="Run by">
          {owner ? (
            <button type="button" onClick={() => onSelect(agentNodeId(owner.tag))} className="tethr-touch-sized underline-offset-2 hover:underline">
              {owner.name}
            </button>
          ) : (
            "Nobody in particular"
          )}
        </Fact>
        <Fact label="Budget">
          <span className="tabular-nums">{connection.approvedMonthly !== null ? `${money(connection.approvedMonthly, connection.currency)} a month approved` : "None approved"}</span>
        </Fact>
        {used !== null ? (
          <Fact label={connection.planned !== null ? "Planned" : "Spent"}>
            <span className="tabular-nums">
              {money(used, connection.currency)} this month
            </span>
          </Fact>
        ) : null}
      </dl>
      {preview ? null : (
        <div className="flex flex-wrap gap-2">
          <Link to="/tethr-settings" className={cn(ACTION, "tethr-btn-glass")}>
            Integrations
          </Link>
        </div>
      )}
    </div>
  );
}
