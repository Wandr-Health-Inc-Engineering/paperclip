// What a tethr turn can run on (phase 29.1): the models, their tiers, the
// effort levels and the kinds of work that can have their own setting. One
// module, so the server (which decides) and the UI (which offers the choice)
// can never disagree.

export const TETHR_MODEL_TIERS = ["haiku", "sonnet", "opus", "fable"] as const;
export type TethrModelTier = (typeof TETHR_MODEL_TIERS)[number];

export interface TethrModelOption {
  /** What is passed to the CLI as --model. */
  id: string;
  label: string;
  tier: TethrModelTier;
  hint: string;
}

/** The models offered by name. A person may also type any other model id. */
export const TETHR_MODELS: readonly TethrModelOption[] = [
  { id: "haiku", label: "Haiku", tier: "haiku", hint: "Quickest and lightest on your limit. Good for simple, repeated work." },
  { id: "sonnet", label: "Sonnet", tier: "sonnet", hint: "The everyday model: fast and capable." },
  { id: "opus", label: "Opus", tier: "opus", hint: "Stronger on hard problems. Uses more of your limit." },
  { id: "fable", label: "Fable", tier: "fable", hint: "The most capable, and the heaviest on your limit." },
];

export const TETHR_DEFAULT_MODEL = "sonnet";

export const TETHR_EFFORTS = ["auto", "low", "medium", "high", "xhigh", "max"] as const;
/** "auto" sends no effort: the model's own default. */
export type TethrEffort = (typeof TETHR_EFFORTS)[number];

export const TETHR_EFFORT_LABELS: Record<TethrEffort, string> = {
  auto: "Auto",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export const TETHR_EFFORT_HINTS: Record<TethrEffort, string> = {
  auto: "The model's own default.",
  low: "Quickest and lightest on your limit.",
  medium: "A balance of speed and care.",
  high: "More thinking: slower, and heavier on your limit.",
  xhigh: "Deep thinking for hard problems. Slow and heavy.",
  max: "Slowest and heaviest on your limit.",
};

/** The most effort tethr or a lead may give an agent without asking a person. */
export const TETHR_EFFORT_FREE_UP_TO: TethrEffort = "high";

/** Kinds of work that can have their own model and effort. */
export const TETHR_MODEL_JOBS = ["chat", "agents", "scheduled", "quick", "study_plan", "study_research", "study_apply"] as const;
export type TethrModelJob = (typeof TETHR_MODEL_JOBS)[number];

export const TETHR_JOB_LABELS: Record<TethrModelJob, { label: string; hint: string }> = {
  chat: { label: "Chats", hint: "The main chat and side chats, when a person writes." },
  agents: { label: "Agents", hint: "Each agent's tasks, scheduled runs and its own chat." },
  scheduled: { label: "Scheduled work", hint: "The Monday plan, Friday scorecard, daily brief, daily review and check-ins." },
  quick: { label: "Quick checks", hint: "The Slack idea check and other private one-off turns." },
  study_plan: { label: "Sage: planning a study", hint: "Looks at the team's work and picks what to study." },
  study_research: { label: "Sage: research", hint: "Reads the web. The longest part of a study." },
  study_apply: { label: "Sage: writing skills", hint: "Compares what it found with what tethr knows and writes the skill." },
};

/** A model and effort for one kind of work, a chat or an agent. A missing field follows the next setting down. */
export interface TethrJobChoice {
  model?: string;
  effort?: TethrEffort;
}

/** Rows that differ from the chat out of the box. Every other kind of work follows the chat. */
export const TETHR_DEFAULT_JOB_CHOICES: Partial<Record<TethrModelJob, TethrJobChoice>> = {
  quick: { model: "haiku", effort: "low" },
};

/** Which setting decided a turn's model or effort. */
export type TethrChoiceSource =
  | { from: "chat" }
  | { from: "agent"; tag: string }
  | { from: "lead"; tag: string }
  | { from: "job"; job: TethrModelJob }
  | { from: "default" };

/** What a turn runs on, and which setting won for each part. */
export interface TethrModelChoice {
  model: string;
  effort: TethrEffort;
  why: { model: TethrChoiceSource; effort: TethrChoiceSource };
}

/** What a run ran on and what it used (tethr_route_runs.run_meta). */
export interface TethrRunMeta {
  /** The model tethr asked for (a listed name or a typed id). */
  model: string;
  /** The full model id the run reported, when it did. */
  modelId?: string | null;
  effort: TethrEffort;
  job: TethrModelJob;
  tokens: TethrRunTokens;
  /** What the run would cost at API rates, in dollars. Null when the model's price isn't known. */
  apiUsd: number | null;
  /** The person on the team the turn was from (phase 31); absent for turns tethr started. */
  from?: { memberId: string; name: string } | null;
  /** Phase 32: the brain the turn ran on (a Claude login or the company key), by its name at the time. */
  brain?: TethrRunBrain | null;
  /** What the turn really cost, in dollars: only a turn on the company key is billed. */
  billedUsd?: number | null;
  /** The usage limit that stopped this turn (the chat draws a limit card). */
  limit?: TethrRunLimit | null;
  /** The turn couldn't start or finish for want of a working sign-in (the chat draws a sign-in card). */
  signIn?: TethrRunSignIn | null;
  /** The turn ran on another brain because the first was out: the line above its answer. */
  switchedFrom?: { label: string; until: string } | null;
  /** A person sent this stopped message again from its card (ISO): it is sent once, and the card's buttons are gone. */
  sentAgain?: string | null;
  /** The task an agent's turn worked (team-run.ts): a lead's roll-up reads its sub-team's results here, never from a task's comments. */
  taskIssueId?: string | null;
}

export interface TethrRunBrain {
  kind: "login" | "company_key";
  /** The login's id (kind "login"). */
  loginId?: string;
  label: string;
}

export const TETHR_LIMIT_KINDS = ["session", "weekly", "model", "key_budget"] as const;
export type TethrLimitKind = (typeof TETHR_LIMIT_KINDS)[number];

export interface TethrRunLimit {
  kind: TethrLimitKind;
  /** The one model that ran out (kind "model"), as its family: "opus". */
  model?: string;
  /** The brain that ran out, by name. */
  brain: string;
  /** When it has room again (ISO). */
  until: string;
  /** Another brain this person's message can run on now, by name: the card offers to switch. */
  switchTo?: string | null;
  /** A lighter model to offer when only one model ran out. */
  lighterModel?: string | null;
  /** This person's own monthly share of the company key ran out (not the whole key). */
  personal?: boolean;
  /** A turn tethr started in a chat (an approval's follow-up, say) that is sent again by itself once its brain has room. */
  runsWhenFree?: boolean;
}

export interface TethrRunSignIn {
  /** needs_sign_in: the login's sign-in expired. no_brain: nothing this person may run on. missing: the CLI isn't installed. key_refused: the company key was refused. */
  reason: "needs_sign_in" | "no_brain" | "missing" | "key_refused";
  /** The login to sign in again. */
  loginId?: string;
  label?: string;
  /** The command to run in a terminal. */
  command?: string;
}

/** The next lighter listed model than this one, or null when it is already the lightest (or isn't a listed family). */
export function tethrLighterModel(model: string): string | null {
  const tier = tethrModelTier(model);
  const at = tier ? TETHR_MODEL_TIERS.indexOf(tier) : -1;
  return at > 0 ? TETHR_MODEL_TIERS[at - 1]! : null;
}

export interface TethrRunTokens {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

// A model name: letters, digits, dots and dashes, never starting with a dash
// (it is passed to the CLI as --model <value>), with an optional [1m] suffix
// for the long-context variant.
const MODEL_ID_RE = /^[a-z0-9][a-z0-9.-]{1,59}(\[1m\])?$/i;

export function isTethrModelId(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID_RE.test(value);
}

/** Is it one of the models offered by name? (What tethr and leads may pick from.) */
export function isListedTethrModel(value: unknown): value is string {
  return typeof value === "string" && TETHR_MODELS.some((m) => m.id === value);
}

export function isTethrEffort(value: unknown): value is TethrEffort {
  return typeof value === "string" && (TETHR_EFFORTS as readonly string[]).includes(value);
}

export function isTethrModelJob(value: unknown): value is TethrModelJob {
  return typeof value === "string" && (TETHR_MODEL_JOBS as readonly string[]).includes(value);
}

const LONG_CONTEXT = "[1m]";

function bareModelId(id: string): string {
  const lower = id.trim().toLowerCase();
  return lower.endsWith(LONG_CONTEXT) ? lower.slice(0, -LONG_CONTEXT.length) : lower;
}

/** The tier a model belongs to: a listed name, or the family word in a full id. Null when it has none. */
export function tethrModelTier(id: string): TethrModelTier | null {
  const bare = bareModelId(id);
  const listed = TETHR_MODELS.find((m) => m.id === bare);
  if (listed) return listed.tier;
  return TETHR_MODEL_TIERS.find((tier) => bare.split(/[^a-z]+/).includes(tier)) ?? null;
}

/** Is `model` a heavier tier than `than`? A model with no known tier counts as heavier (it can't be shown not to be). */
export function isHeavierTethrModel(model: string, than: string): boolean {
  const a = tethrModelTier(model);
  const b = tethrModelTier(than);
  if (!a || !b) return true;
  return TETHR_MODEL_TIERS.indexOf(a) > TETHR_MODEL_TIERS.indexOf(b);
}

/** Is this effort more than tethr or a lead may set without a person? */
export function isHeavyTethrEffort(effort: TethrEffort): boolean {
  return TETHR_EFFORTS.indexOf(effort) > TETHR_EFFORTS.indexOf(TETHR_EFFORT_FREE_UP_TO);
}

const titleCase = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** A model's name for people: "Sonnet", "Sonnet 5.5", "Opus (1M)". An id tethr can't read is shown as it is. */
export function tethrModelLabel(id: string): string {
  const bare = bareModelId(id);
  const long = id.trim().toLowerCase().endsWith(LONG_CONTEXT) ? " (1M)" : "";
  const listed = TETHR_MODELS.find((m) => m.id === bare);
  if (listed) return `${listed.label}${long}`;
  const full = /(?:^|[^a-z])(haiku|sonnet|opus|fable)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(bare);
  if (full) return `${titleCase(full[1]!)} ${full[2]}${full[3] ? `.${full[3]}` : ""}${long}`;
  return id.trim();
}

/** "Sonnet · Auto": a choice in a few words. */
export function tethrChoiceWords(choice: { model: string; effort: TethrEffort }): string {
  return `${tethrModelLabel(choice.model)} · ${TETHR_EFFORT_LABELS[choice.effort]}`;
}

/** Where a setting came from, in plain words. */
export function tethrSourceWords(source: TethrChoiceSource): string {
  switch (source.from) {
    case "chat":
      return "this chat's own setting";
    case "agent":
      return `${source.tag}'s own setting`;
    case "lead":
      return `its lead ${source.tag}'s setting`;
    case "job":
      return `the "${TETHR_JOB_LABELS[source.job].label}" row`;
    case "default":
      return "the default";
  }
}

/** Where a whole choice came from: one source when both parts share it, else each part's. */
export function tethrChoiceWhyWords(why: TethrModelChoice["why"]): string {
  const model = tethrSourceWords(why.model);
  const effort = tethrSourceWords(why.effort);
  return model === effort ? model : `model from ${model}, effort from ${effort}`;
}
