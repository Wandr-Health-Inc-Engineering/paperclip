import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Brain, FileText, Globe, Orbit as MapIcon, Pin, PinOff, Plug, ShieldCheck, Target, User, Users, Wrench, X, type LucideIcon } from "lucide-react";
import { isTethrPersonTurn } from "@paperclipai/shared";
import { agentNodeId, TETHR_NODE } from "@paperclipai/shared/tethr-activity";
import { activityApi, activityKeys } from "@/api/tethr-activity";
import type { TethrChatRun, TethrTeamAgent } from "@/api/tethr";
import { Nebula } from "@/components/tethr/Nebula";
import { tethrIcon } from "@/components/tethr/primitives";
import { cn } from "@/lib/utils";
import { beforeArrival, chatMap, dotOf, elapsedShort, type ChatStep, type LiveStates } from "@/lib/tethr-live-events";
import { CHAT_SHAPE, layoutMap, type PlacedNode } from "@/lib/tethr-live-map";
import { useDeviceFlag, useNow, usePlayback, useReducedMotion, useWidth } from "../team/live-hooks";
import { LiveFeed } from "../team/LiveFeed";
import { LiveMap, type NodeView } from "../team/LiveMap";

// The live map for one chat (phase 30b): the same drawing as the Team page,
// with what this chat's turn touches as the stations (you, memory, files, the
// web, the team, skills, approvals, and each connection it used), a pulse out
// and back for every step, and the ring for how full the chat's session is.
// It opens from the working pill into the chat's right-hand panel and closes
// when the turn ends, unless it's pinned. Names only: a step shows as the
// station it touched and a label (lib/tethr-live-events.ts chatMap).

const ACTIVE = new Set(["queued", "running"]);
/** Pinned maps stay open after the turn; this device remembers. */
const PINNED_KEY = "tethr.chat.mapPinned";

const STATION_ICONS: Record<string, LucideIcon> = {
  "station:you": User,
  "station:memory": Brain,
  "station:files": FileText,
  "station:web": Globe,
  "station:team": Users,
  "station:skills": BookOpen,
  "station:approvals": ShieldCheck,
  "station:goals": Target,
  "station:tools": Wrench,
};

/** A turn of the conversation (not a card): a person's message or answer, or one tethr started. */
const isTurn = (run: TethrChatRun) => run.invocationSource === "chat" && (isTethrPersonTurn(run.sourceKey) || run.sourceKey === "chat-system");

/**
 * Whether a chat's map is open, and which turn it follows: the one running,
 * else the chat's last. Another chat starts with it closed.
 */
export function useChatMap(runs: TethrChatRun[] | undefined, threadId: string | null) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [threadId]);
  const close = useCallback(() => setOpen(false), []);
  /** The pill's button. With a file open over the map, pressing it brings the map back instead of closing it. */
  const toggle = useCallback((covered: boolean) => setOpen((now) => covered || !now), []);
  const turns = (runs ?? []).filter(isTurn);
  const run = [...turns].reverse().find((r) => ACTIVE.has(r.status)) ?? turns.at(-1) ?? null;
  return { open, toggle, close, run };
}

/** The pill's button: open or close this turn's map. */
export function ChatMapToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={open}
      aria-label={open ? "Hide the map of this turn" : "Show the map of this turn"}
      title="What this turn touches, as a map"
      className={cn("tethr-touch-sized grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors pointer-coarse:h-9 pointer-coarse:w-9", open ? "bg-foreground text-background" : "tethr-text-3 hover:bg-[var(--accent)] hover:text-foreground")}
    >
      <MapIcon className="h-3.5 w-3.5" />
    </button>
  );
}

/**
 * How a chat map's node looks: the chat's own mark at the centre, an icon per
 * station, a plug per connection. Nothing on this map is a control (there are no
 * details to open), so no node takes the keyboard: each is read as an image.
 */
function chatNodeView(centre: { id: string; name: string; agent?: TethrTeamAgent }, states: LiveStates, context: string, now: number): (node: PlacedNode) => NodeView {
  return (node) => {
    const state = states[node.id];
    const working = state?.state === "working";
    if (node.id === centre.id) {
      const doing = working ? `working for ${elapsedShort(state?.since ?? null, now) || "a moment"}` : "idle";
      const aria = `${centre.name}, ${doing}${context ? `, ${context}` : ""}`;
      if (!centre.agent) return { look: "tethr", face: <Nebula still={!working} className="text-[40px] text-foreground" />, dot: null, working, sub: null, aria, inert: true };
      const Icon = tethrIcon(centre.agent.icon);
      return { look: "agent", face: <Icon className="h-5 w-5" />, dot: null, working, sub: null, aria, inert: true };
    }
    const Icon = STATION_ICONS[node.id] ?? Plug;
    const touched = (state?.count ?? 0) > 0;
    const words = working ? "in use now" : state?.state === "held" ? "stopped here" : touched ? `touched ${state!.count} ${state!.count === 1 ? "time" : "times"}` : "not touched";
    const size = Math.round(Math.min(16, node.r * 0.82));
    return { look: "station", face: <Icon style={{ width: size, height: size }} />, dot: dotOf(state), working, sub: null, aria: `${node.name}, ${words}`, dim: !touched, inert: true };
  };
}

export function ChatMapPanel({
  companyId,
  threadId,
  run,
  agent,
  onClose,
}: {
  companyId: string;
  threadId: string;
  /** The turn the map follows: the one running, else the chat's last. */
  run: TethrChatRun | null;
  /** Set in an agent's own chat. */
  agent?: TethrTeamAgent;
  onClose: () => void;
}) {
  const [pinned, setPinned] = useDeviceFlag(PINNED_KEY);
  const running = !!run && ACTIVE.has(run.status);
  const stage = useRef<HTMLDivElement>(null);
  const width = useWidth(stage);
  const reduced = useReducedMotion();
  const now = useNow(running);

  // The turn is over: the map goes with it, unless it was pinned open.
  useEffect(() => {
    if (!running && !pinned) onClose();
  }, [running, pinned, onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // How full this chat's session is (and what it runs on, where that is recorded). A session's
  // size is written when a turn ends, so it is read on opening and again when the turn is over.
  const { data } = useQuery({ queryKey: [...activityKeys.thread(companyId, threadId), run?.id ?? null, running], queryFn: () => activityApi.thread(companyId, threadId) });
  const fill = data?.thread?.context?.fill ?? null;
  const runsOn = [data?.thread?.runsOn?.model, data?.thread?.runsOn?.effort].filter(Boolean).join(", ");
  const context = fill !== null ? `${Math.round(fill * 100)}% of context` : "";

  const centre = useMemo(() => ({ id: agent ? agentNodeId(agent.tag) : TETHR_NODE, name: agent?.tag ?? "tethr", agent }), [agent]);
  // The same steps make the same map: the chat refreshes twice a second while a turn runs.
  const stepsJson = JSON.stringify((run?.hops ?? []).filter((h) => h.layer === "tool").map(({ tool, toolUseId, actorTag, decision, file, status, at }) => ({ tool, toolUseId, actorTag, decision, file, status, at })));
  const since = run?.createdAt ?? null;
  const chat = useMemo(() => chatMap(JSON.parse(stepsJson) as ChatStep[], centre, running, since), [stepsJson, centre, running, since]);
  const steps = chat.rows.length;
  const modelKey = JSON.stringify(chat.model);
  const layout = useMemo(() => (width ? layoutMap(JSON.parse(modelKey), { width, height: chatMapHeight(width) }, CHAT_SHAPE) : null), [modelKey, width]);
  const live = usePlayback(chat.events, layout, reduced);
  const states = beforeArrival(chat.states, live.arriving);
  const title = agent ? `${agent.name}'s turn` : "This turn";

  return (
    <aside aria-label="A map of what this turn touches" className="tethr-live tethr-window tethr-window-lifted absolute inset-y-0 right-0 z-30 flex w-full flex-col overflow-hidden md:w-[min(600px,52%)]">
      <div className="tethr-window-bar flex h-12 shrink-0 items-center gap-2 border-b tethr-rule pl-4 pr-2">
        <MapIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium">{title}, as a map</p>
          <p className="truncate font-mono text-[10.5px] tethr-text-3">{[running ? `running ${elapsedShort(run?.createdAt ?? null, now)}` : "finished", context, runsOn].filter(Boolean).join(" · ")}</p>
        </div>
        <BarButton label={pinned ? "Unpin: close when the turn ends" : "Pin: keep open after the turn ends"} pressed={pinned} onClick={() => setPinned(!pinned)}>
          {pinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
        </BarButton>
        <BarButton label="Close the map (Esc)" onClick={onClose}>
          <X className="h-4 w-4" />
        </BarButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div ref={stage} className="shrink-0">
          {layout ? (
            <LiveMap
              layout={layout}
              view={chatNodeView(centre, states, context, now)}
              pulses={live.pulses}
              highlight={null}
              selected={null}
              onSelect={() => {}}
              contextFill={fill}
              alt={`${centre.name} at the centre, the things a turn can touch around it. ${steps} ${steps === 1 ? "step" : "steps"} so far.`}
            />
          ) : null}
        </div>
        <LiveFeed events={chat.rows} names={[centre.name]} className="border-t tethr-rule" empty="No steps yet. Each one shows here as it happens." />
      </div>
    </aside>
  );
}

/** A chat's map is a little squarer than the team's: it shares its panel with the steps. */
function chatMapHeight(width: number): number {
  return Math.round(Math.min(460, Math.max(340, width * 0.78)));
}

function BarButton({ label, pressed, onClick, children }: { label: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={cn("tethr-touch-sized grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors hover:bg-[var(--tethr-select-blur)] hover:text-foreground pointer-coarse:h-9 pointer-coarse:w-9", pressed ? "text-foreground" : "text-foreground/70")}
    >
      {children}
    </button>
  );
}
