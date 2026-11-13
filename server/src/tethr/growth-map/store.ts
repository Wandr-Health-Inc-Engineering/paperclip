import { editStore, readStore, storePath, storeRef } from "../store-file.js";
import type { AreaId } from "./areas.js";

// What the growth map keeps (phase 26.9), per company, in the instance-dir
// tethr-growth-map.json: the audits tethr recorded for each area, which goal
// metrics and agents belong to it, the week's focus, hidden areas, and which
// area each saved skill is about. Levels are never stored: map.ts works them out
// from this and from what already exists (memory, goals, the team, connections).

export const AUDITS_KEPT = 20;

export interface AreaAudit {
  score: number;
  summary: string;
  nextSteps: string[];
  /** The audit write-up, relative to the workspace ("files/growth-map/seo.md"). */
  file?: string;
  at: string;
  /** "@tethr" or an agent's tag. */
  by: string;
  threadId?: string;
  runId?: string;
}

export interface AreaRecord {
  /** Oldest first, at most AUDITS_KEPT. */
  audits?: AreaAudit[];
  /** Goal metrics that measure this area (set by map_area). */
  metricIds?: string[];
  /** Team agents that work this area (set by map_area). */
  agentTags?: string[];
}

export interface MapFocus {
  area: AreaId;
  at: string;
  by: string;
  why?: string;
}

export interface CompanyMapState {
  areas?: Partial<Record<AreaId, AreaRecord>>;
  hidden?: AreaId[];
  focus?: MapFocus;
  /** Saved skill name → the area it's about. */
  skillAreas?: Record<string, AreaId>;
  /** Unlocks already announced as level-ups, per area (levels.ts). Absent = never checked. */
  announced?: Partial<Record<AreaId, string[]>>;
}

interface FileShape {
  [companyId: string]: CompanyMapState;
}

export const GROWTH_MAP_STORE = storeRef("TETHR_GROWTH_MAP_FILE", "tethr-growth-map.json");

export function growthMapFile(): string {
  return storePath(GROWTH_MAP_STORE);
}

function readFile(): FileShape {
  return readStore<CompanyMapState>(GROWTH_MAP_STORE);
}

export function getMapState(companyId: string): CompanyMapState {
  return readFile()[companyId] ?? {};
}

/** Serialized read-modify-write of one company's record (atomic write). */
export function updateMapState(companyId: string, fn: (s: CompanyMapState) => CompanyMapState): Promise<CompanyMapState> {
  return editStore<CompanyMapState, CompanyMapState>(GROWTH_MAP_STORE, (data) => {
    const next = fn({ ...(data[companyId] ?? {}) });
    data[companyId] = next;
    return { value: next, changed: true };
  });
}

/**
 * Link goal metrics or agents to one area. A metric or agent belongs to ONE
 * area, so linking it here unlinks it everywhere else: one number or one agent
 * can never lift every area at once. `undefined` leaves that kind of link alone.
 */
export function linkToArea(companyId: string, area: AreaId, links: { metricIds?: string[]; agentTags?: string[] }): Promise<CompanyMapState> {
  return updateMapState(companyId, (s) => {
    const areas: Partial<Record<AreaId, AreaRecord>> = {};
    for (const [id, record] of Object.entries(s.areas ?? {}) as Array<[AreaId, AreaRecord]>) {
      areas[id] = {
        ...record,
        ...(links.metricIds && record.metricIds ? { metricIds: record.metricIds.filter((m) => !links.metricIds!.includes(m)) } : {}),
        ...(links.agentTags && record.agentTags ? { agentTags: record.agentTags.filter((t) => !links.agentTags!.includes(t)) } : {}),
      };
    }
    areas[area] = {
      ...(areas[area] ?? {}),
      ...(links.metricIds ? { metricIds: links.metricIds } : {}),
      ...(links.agentTags ? { agentTags: links.agentTags } : {}),
    };
    return { ...s, areas };
  });
}

export function updateAreaRecord(companyId: string, area: AreaId, fn: (r: AreaRecord) => AreaRecord): Promise<CompanyMapState> {
  return updateMapState(companyId, (s) => ({ ...s, areas: { ...(s.areas ?? {}), [area]: fn({ ...(s.areas?.[area] ?? {}) }) } }));
}

export function setAreaHidden(companyId: string, area: AreaId, hidden: boolean): Promise<CompanyMapState> {
  return updateMapState(companyId, (s) => {
    const rest = (s.hidden ?? []).filter((a) => a !== area);
    return { ...s, hidden: hidden ? [...rest, area] : rest };
  });
}

export function setSkillArea(companyId: string, skill: string, area: AreaId): Promise<CompanyMapState> {
  return updateMapState(companyId, (s) => ({ ...s, skillAreas: { ...(s.skillAreas ?? {}), [skill]: area } }));
}
