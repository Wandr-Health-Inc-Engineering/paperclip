// What every Google Ads change is checked with before anything is sent (pure: no
// I/O). The builders in google-ads-ops.ts (campaigns, keywords, demographics)
// and google-ads-edits.ts (ads edited in place, URLs, assets, locations,
// schedules, bidding) share these, so a limit or a refusal reads the same
// wherever it comes from.

export const ADS_LIMITS = {
  name: 100,
  keywordChars: 80,
  keywordsPerCall: 50,
  negativesPerCall: 50,
  headlineChars: 30,
  minHeadlines: 3,
  maxHeadlines: 15,
  descriptionChars: 90,
  minDescriptions: 2,
  maxDescriptions: 4,
  pathChars: 15,
  changesPerCall: 20,
  maxDailyBudget: 10_000,
  maxCpc: 100,
  /** Final URL suffix and tracking template. */
  urlOptionChars: 2_000,
  customParameters: 8,
  customParameterKeyChars: 16,
  customParameterValueChars: 250,
  sitelinkTextChars: 25,
  sitelinkDescriptionChars: 35,
  calloutChars: 25,
  snippetValueChars: 25,
  minSnippetValues: 3,
  maxSnippetValues: 10,
  assetsPerChange: 20,
  locationsPerChange: 50,
  scheduleSlotsPerChange: 20,
  maxTargetCpa: 1_000,
  /** Target ROAS as a percent (350 = $3.50 of conversion value per $1). */
  minTargetRoasPercent: 1,
  maxTargetRoasPercent: 100_000,
};

export class AdsInputError extends Error {}

export type MutateOperation = Record<string, unknown>;

export const micros = (amount: number) => String(Math.round(amount * 1_000_000));

export function text(value: unknown, field: string, max: number): string {
  const s = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!s) throw new AdsInputError(`${field} is missing.`);
  if (s.length > max) throw new AdsInputError(`${field} is ${s.length} characters; Google allows ${max}: "${s}".`);
  return s;
}

export function money(value: unknown, field: string, max: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/[$,\s]/g, "")) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new AdsInputError(`${field} must be an amount above 0.`);
  if (n > max) throw new AdsInputError(`${field} is ${n}; the most tethr sets is ${max}.`);
  return Math.round(n * 100) / 100;
}

export function textList(raw: unknown, field: string, min: number, max: number, chars: number): string[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length < min || list.length > max) throw new AdsInputError(`Give ${min} to ${max} ${field}.`);
  return list.map((h, i) => text(h, `${field} ${i + 1}`, chars));
}

const ID = /^\d+$/;
const PAIR = /^\d+~\d+$/;
export function idOf(raw: unknown, field: string, pair = false): string {
  const s = String(raw ?? "").trim();
  if (!(pair ? PAIR : ID).test(s)) throw new AdsInputError(`${field} must be ${pair ? "adGroupId~id (from google_ads_report structure or ads)" : "a numeric id (from google_ads_report structure)"}.`);
  return s;
}

/**
 * Given and not empty: a missing field, null, "", [] and {} all mean "not given",
 * so a model that sends every field blank changes nothing it didn't mean to.
 * Taking something off is said with `clear`.
 */
export const given = (v: unknown) =>
  v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length) && !(typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length);

/** The company's own web domains, from Integrations' inside addresses. */
export function companyDomains(internalAddresses: string[]): string[] {
  return internalAddresses
    .map((e) => e.trim().toLowerCase().replace(/^.*@/, "").replace(/^\*\./, ""))
    .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
}

const onCompanySite = (host: string, domains: string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/** An ad's landing page: https, on the company's own website (a subdomain such as www. counts). */
export function landingUrl(raw: unknown, domains: string[], field = "final_url"): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new AdsInputError(`${field} must be a full web address (https://…).`);
  }
  if (url.protocol !== "https:") throw new AdsInputError(`${field} must start with https://.`);
  const host = url.hostname.toLowerCase();
  if (!onCompanySite(host, domains)) {
    throw new AdsInputError(`Ads only point at the company's own website (${domains.join(", ") || "set its domain in Integrations → inside addresses"}); ${host} isn't one.`);
  }
  return url.toString();
}

/** The tags Google replaces with the landing page in a tracking template. */
const LANDING_TAG = /\{(lpurl|unescapedlpurl|escapedlpurl|lpurl\+2|lpurl\+3)\}/i;

/**
 * A tracking template: it must carry the landing page ({lpurl}, which Google
 * requires), and the click may only pass through the company's own website. A
 * third-party tracker (another domain) is a person's call in Google Ads.
 */
export function trackingTemplate(raw: unknown, domains: string[], field = "tracking_template"): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (s.length > ADS_LIMITS.urlOptionChars) throw new AdsInputError(`${field} is ${s.length} characters; the most is ${ADS_LIMITS.urlOptionChars}.`);
  if (/\s/.test(s)) throw new AdsInputError(`${field} can't contain spaces.`);
  if (!LANDING_TAG.test(s)) throw new AdsInputError(`${field} must contain {lpurl} (Google puts the landing page there), e.g. "{lpurl}?src=google".`);
  if (/^\{(lpurl|unescapedlpurl|escapedlpurl|lpurl\+2|lpurl\+3)\}/i.test(s)) return s;
  let host = "";
  try {
    const url = new URL(s);
    if (url.protocol !== "https:") throw new AdsInputError(`${field} must start with {lpurl} or https://.`);
    host = url.hostname.toLowerCase();
  } catch (err) {
    if (err instanceof AdsInputError) throw err;
    throw new AdsInputError(`${field} must start with {lpurl} or a full https:// address.`);
  }
  if (!onCompanySite(host, domains)) {
    throw new AdsInputError(
      `${field} sends the click through ${host}, which isn't the company's own website (${domains.join(", ") || "set its domain in Integrations → inside addresses"}). Start it with {lpurl}; a third-party tracker is a person's call in Google Ads.`,
    );
  }
  return s;
}

/** A final URL suffix: what's added after the landing page's "?", e.g. "utm_source=google&utm_medium=cpc". */
export function urlSuffix(raw: unknown, field = "final_url_suffix"): string {
  const s = (typeof raw === "string" ? raw.trim() : "").replace(/^[?&]+/, "");
  if (!s) throw new AdsInputError(`${field} is empty; to take it off, send null.`);
  if (s.length > ADS_LIMITS.urlOptionChars) throw new AdsInputError(`${field} is ${s.length} characters; the most is ${ADS_LIMITS.urlOptionChars}.`);
  if (/[\s#]/.test(s)) throw new AdsInputError(`${field} can't contain spaces or "#".`);
  if (!s.includes("=")) throw new AdsInputError(`${field} is name=value pairs joined by "&", e.g. "utm_source=google&utm_medium=cpc".`);
  return s;
}

/** Custom parameters ({_season} in a URL): { season: "spring" } or [{ key, value }]. Letters and digits for names, no spaces in values. */
export function customParameters(raw: unknown, field = "custom_parameters"): Array<{ key: string; value: string }> {
  if (!raw || typeof raw !== "object") throw new AdsInputError(`${field} is a list of { key, value }, or null to take them off.`);
  const pairs: Array<[unknown, unknown]> = Array.isArray(raw)
    ? raw.map((p) => {
        const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
        return [o.key, o.value];
      })
    : Object.entries(raw as Record<string, unknown>);
  if (pairs.length > ADS_LIMITS.customParameters) throw new AdsInputError(`${field}: at most ${ADS_LIMITS.customParameters}.`);
  const seen = new Set<string>();
  return pairs.map(([k, v], i) => {
    const key = String(k ?? "").trim().replace(/^_/, "");
    const value = String(v ?? "").trim();
    if (!/^[A-Za-z0-9]+$/.test(key) || key.length > ADS_LIMITS.customParameterKeyChars) {
      throw new AdsInputError(`${field} ${i + 1}: a name is letters and digits only, up to ${ADS_LIMITS.customParameterKeyChars} ("season", used in a URL as {_season}).`);
    }
    if (seen.has(key.toLowerCase())) throw new AdsInputError(`${field}: "${key}" is given twice.`);
    seen.add(key.toLowerCase());
    if (!value || /\s/.test(value) || value.length > ADS_LIMITS.customParameterValueChars) {
      throw new AdsInputError(`${field} "${key}": the value can't be empty or contain spaces, and is at most ${ADS_LIMITS.customParameterValueChars} characters.`);
    }
    return { key, value };
  });
}

// ---- One change, already checked ------------------------------------------

export type DemographicDimension = "age" | "gender" | "income";

export interface Demographic {
  dimension: DemographicDimension;
  /** Google's type, e.g. AGE_RANGE_65_UP. */
  type: string;
  /** In words: "ages 65+". */
  words: string;
}

export type AdsAction =
  | "pause"
  | "enable"
  | "add_keywords"
  | "add_negatives"
  | "add_ad"
  | "add_ad_group"
  | "set_keyword_bid"
  | "rename"
  | "exclude_demographics"
  | "include_demographics"
  | "update_ad"
  | "set_url_options"
  | "set_keyword_url"
  | "set_ad_group_bid"
  | "add_sitelinks"
  | "add_callouts"
  | "add_structured_snippet"
  | "pause_asset_link"
  | "enable_asset_link"
  | "unlink_asset"
  | "target_locations"
  | "exclude_locations"
  | "remove_locations"
  | "add_ad_schedule"
  | "remove_ad_schedule"
  | "set_bid_adjustment"
  | "set_device_bid"
  | "set_bidding"
  | "set_networks"
  | "set_dates";

/** One change, already checked, and what it does to spending (read by the spend adapter). */
export interface AdsChange {
  action: AdsAction;
  /** For pause/enable/rename: what it applies to. */
  target?: "campaign" | "ad_group" | "keyword" | "ad";
  id?: string;
  /** For demographics: every ad group in this campaign, or this one ad group. For locations: the campaign. */
  campaignId?: string;
  adGroupId?: string;
  demographics?: Demographic[];
  /** remove_locations: the places to take off (geo target ids); target_locations: the places it adds. */
  locations?: string[];
  /**
   * Some changes read the account before they become operations (demographics:
   * which ad groups, who's already excluded; taking a location off: never the
   * last one): `operations` stays empty until resolveAccountChanges
   * (google-ads-write.ts) fills it.
   */
  needsAccount?: boolean;
  operations: MutateOperation[];
  summary: string;
}

// ---- One batch: Google takes each resource once per request -----------------

/**
 * Google refuses a request that changes one resource twice ("Cannot mutate the
 * same resource twice in one request"), so several changes to one campaign in
 * a call (its networks, then its URL suffix) become one update with both
 * fields. Two changes that set the same field to different values are refused;
 * the same remove twice is sent once.
 */
export function mergeUpdates(operations: MutateOperation[]): MutateOperation[] {
  type Update = { kind: string; update: Record<string, unknown>; mask: string[] };
  const out: Array<{ op: MutateOperation } | Update> = [];
  const byResource = new Map<string, Update>();
  const removes = new Set<string>();
  for (const op of operations) {
    const [kind, body] = Object.entries(op)[0] ?? [];
    const b = body as { update?: Record<string, unknown>; updateMask?: string; remove?: string } | undefined;
    if (kind && typeof b?.remove === "string") {
      const key = `${kind}|${b.remove}`;
      if (!removes.has(key)) out.push({ op });
      removes.add(key);
      continue;
    }
    const resource = b?.update?.resourceName;
    if (!kind || !b?.update || typeof resource !== "string") {
      out.push({ op });
      continue;
    }
    const mask = String(b.updateMask ?? "").split(",").filter(Boolean);
    const seen = byResource.get(`${kind}|${resource}`);
    if (!seen) {
      const entry: Update = { kind, update: structuredClone(b.update), mask };
      byResource.set(`${kind}|${resource}`, entry);
      out.push(entry);
      continue;
    }
    for (const path of mask) {
      if (!seen.mask.includes(path)) seen.mask.push(path);
      else if (JSON.stringify(valueAt(seen.update, path)) !== JSON.stringify(valueAt(b.update, path))) {
        throw new AdsInputError(`two changes in this call set ${path} on ${resource.replace(/^customers\/\d+\//, "")} differently; send one.`);
      }
    }
    deepMerge(seen.update, b.update);
  }
  return out.map((o) => ("op" in o ? o.op : { [o.kind]: { update: o.update, updateMask: o.mask.join(",") } }));
}

function valueAt(obj: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function deepMerge(into: Record<string, unknown>, from: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(from)) {
    const cur = into[k];
    if (v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object" && !Array.isArray(cur)) deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>);
    else into[k] = structuredClone(v);
  }
}
