import { eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { companies } from "@paperclipai/db";
import { logFailure } from "../best-effort.js";
import { MINUTE } from "../time.js";
import type { AreaId } from "./areas.js";
import type { GrowthMapView } from "./map.js";
import { getMapState, updateMapState } from "./store.js";

// Level-ups on the growth map (Mark, 2026-11-10: "I would like the system to buzz
// me when I level up"). Every few minutes the map is computed and compared with
// the unlocks already announced; a newly earned one becomes a bell notification
// (kind "level"), and the sidebar marks Growth map until it's opened. The first
// check only records where things stand, so switching this on never announces a
// backlog. An unlock is announced once: one lost and earned again stays quiet.

export const LEVEL_CHECK_MS = 5 * MINUTE;

export interface LevelUp {
  area: AreaId;
  name: string;
  unlock: string;
  /** What earned it, in the map's words. */
  detail: string;
  level: number;
  levelName: string;
}

export type Announced = Partial<Record<AreaId, string[]>>;

/** Pure: what was earned since `announced`, and the record to keep. `announced` undefined = the first check. */
export function newUnlocks(map: GrowthMapView, announced: Announced | undefined): { ups: LevelUp[]; next: Announced } {
  const next: Announced = {};
  const ups: LevelUp[] = [];
  for (const area of map.areas) {
    const earned = area.unlocks.filter((u) => u.earned);
    const before = new Set(announced?.[area.id] ?? []);
    next[area.id] = [...new Set([...before, ...earned.map((u) => u.key)])];
    // Hidden areas are recorded, never announced (showing one again doesn't replay its unlocks).
    if (!announced || area.hidden) continue;
    for (const u of earned) {
      if (!before.has(u.key)) ups.push({ area: area.id, name: area.name, unlock: u.label, detail: u.detail, level: area.level, levelName: area.levelName });
    }
  }
  return { ups, next };
}

/** The bell notification for a batch of level-ups. */
export function levelUpNotice(ups: LevelUp[], company: GrowthMapView["company"]): { title: string; body: string; href: string } {
  const standing = `Company level ${company.level} of ${company.max}.`;
  if (ups.length === 1) {
    const u = ups[0]!;
    return {
      title: `${u.name} leveled up: ${u.unlock}`,
      body: `${u.detail.replace(/\.?$/, ".")} ${u.name} is level ${u.level}, ${u.levelName}. ${standing}`,
      href: `/growth-map?area=${u.area}`,
    };
  }
  const areas = new Set(ups.map((u) => u.area));
  return {
    title: areas.size === 1 ? `${ups[0]!.name} leveled up ${ups.length} times` : `${areas.size} growth areas leveled up`,
    body: `${ups.map((u) => `${u.name}: ${u.unlock}`).join(". ")}. ${standing}`,
    href: areas.size === 1 ? `/growth-map?area=${ups[0]!.area}` : "/growth-map",
  };
}

/** Compare one company's map with what was announced; notify and record. */
export async function checkLevelUps(db: Db, companyId: string, now: Date = new Date()): Promise<LevelUp[]> {
  const { growthMap } = await import("./evidence.js");
  const map = await growthMap(db, companyId, now);
  const { ups, next } = newUnlocks(map, getMapState(companyId).announced);
  const same = JSON.stringify(next) === JSON.stringify(getMapState(companyId).announced ?? null);
  if (!same) await updateMapState(companyId, (s) => ({ ...s, announced: next }));
  if (ups.length) {
    const { notificationService } = await import("../notify.js");
    const notice = levelUpNotice(ups, map.company);
    await notificationService(db).send({ companyId, kind: "level", ...notice, agentTag: "@tethr" });
  }
  return ups;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Every few minutes, for every active company. Never under tests. */
export function startLevelWatch(db: Db): void {
  if (process.env.VITEST || process.env.NODE_ENV === "test" || timer) return;
  const tick = async () => {
    const rows = await db.select({ id: companies.id }).from(companies).where(eq(companies.status, "active"));
    for (const { id } of rows) await checkLevelUps(db, id).catch(logFailure("growth map level check", { companyId: id }));
  };
  void tick().catch(logFailure("growth map level check"));
  timer = setInterval(() => void tick().catch(logFailure("growth map level check")), LEVEL_CHECK_MS);
  timer.unref?.();
}
