// Google Ads — READ-ONLY analysis access for Tethr agents (Ledger, Tailwind).
// Ported from scout-wandr-app's raw-fetch client (no SDK). Deliberately ships
// ONLY read/analyze queries: agents can pull performance data and RECOMMEND
// changes, but cannot mutate the account or spend money. Any actual bid/budget/
// campaign change stays a human-approved, spend-gated recommendation (gating.ts)
// or is applied by a human in Google Ads / the Scout UI. Reuses the GOOGLE_ADS_*
// OAuth creds already in the env.

import { DEMOGRAPHICS, demographicOf, type DemographicDimension } from "./google-ads-ops.js";
import { dateRange, field, microsToAmount } from "./google-ads-rows.js";
import { adsView, assetsView, settingsView } from "./google-ads-views.js";

const OAUTH_URL = "https://oauth2.googleapis.com/token";

/** Clients a person uses (not the API tethr itself uses). */
export const PERSON_CLIENTS = new Set(["GOOGLE_ADS_WEB_CLIENT", "GOOGLE_ADS_MOBILE_APP", "GOOGLE_ADS_EDITOR"]);
const API_VERSIONS = ["v23", "v22", "v21"];

export interface AdsConfig {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  customerId: string;
  loginCustomerId?: string;
}

export function getConfig(): AdsConfig | null {
  const developerToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
  const clientId = process.env.GOOGLE_ADS_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_ADS_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_ADS_REFRESH_TOKEN?.trim();
  const customerId = process.env.GOOGLE_ADS_CUSTOMER_ID?.trim();
  if (!developerToken || !clientId || !clientSecret || !refreshToken || !customerId) return null;
  return {
    developerToken,
    clientId,
    clientSecret,
    refreshToken,
    customerId,
    loginCustomerId: process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.trim() || undefined,
  };
}

export function googleAdsConfigured(): boolean {
  if (process.env.VITEST || process.env.NODE_ENV === "test") return false; // never call live APIs in tests
  return getConfig() !== null;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getAccessToken(cfg: AdsConfig): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) return cachedToken.token;
  const res = await fetch(OAUTH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`google ads oauth failed: ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cachedToken.token;
}

/** The headers every Google Ads request carries. */
export async function adsHeaders(cfg: AdsConfig): Promise<Record<string, string>> {
  const token = await getAccessToken(cfg);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "developer-token": cfg.developerToken,
    "Content-Type": "application/json",
  };
  if (cfg.loginCustomerId) headers["login-customer-id"] = cfg.loginCustomerId;
  return headers;
}

export { API_VERSIONS };

/** Google's error, in a line or two (its own messages, the first few). */
export function googleError(body: unknown, status: number): string {
  const err = (body as { error?: { message?: string; details?: Array<{ errors?: Array<{ message?: string; trigger?: { stringValue?: string } }> }> } })?.error;
  const details = (err?.details ?? []).flatMap((d) => d.errors ?? []).map((e) => `${e.message ?? ""}${e.trigger?.stringValue ? ` ("${e.trigger.stringValue}")` : ""}`.trim());
  const text = (details.length ? details.slice(0, 5).join("; ") : err?.message) || `HTTP ${status}`;
  return text.slice(0, 600);
}

/** Run a GAQL SELECT. Tries API versions until one isn't a 404. READ-ONLY. */
export async function query(cfg: AdsConfig, gaql: string): Promise<Array<Record<string, unknown>>> {
  const headers = await adsHeaders(cfg);
  for (const v of API_VERSIONS) {
    const res = await fetch(
      `https://googleads.googleapis.com/${v}/customers/${cfg.customerId}/googleAds:search`,
      { method: "POST", headers, body: JSON.stringify({ query: gaql }) },
    );
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`google ads query failed: ${res.status} ${googleError(await res.json().catch(() => ({})), res.status)}`);
    const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
    return data.results ?? [];
  }
  throw new Error("google ads query failed: no supported API version answered");
}

export { field, microsToAmount } from "./google-ads-rows.js";

/** Shared auth context for other Google Ads endpoints (e.g. Keyword Planner). */
export async function adsRequestContext(): Promise<
  { headers: Record<string, string>; customerId: string; version: string } | null
> {
  const cfg = getConfig();
  if (!cfg) return null;
  const token = await getAccessToken(cfg);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "developer-token": cfg.developerToken,
    "Content-Type": "application/json",
  };
  if (cfg.loginCustomerId) headers["login-customer-id"] = cfg.loginCustomerId;
  return { headers, customerId: cfg.customerId, version: API_VERSIONS[0] };
}

const money = (n: number) => `$${n.toFixed(2)}`;
const pct = (n: number) => `${(n * 100).toFixed(2)}%`;

// ---- Read reports ---------------------------------------------------------

async function accountOverview(cfg: AdsConfig, days: number): Promise<string> {
  const { startDate, endDate } = dateRange(days);
  const rows = await query(
    cfg,
    `SELECT metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions,
            metrics.conversions_value, metrics.ctr, metrics.average_cpc, metrics.cost_per_conversion
     FROM customer WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'`,
  );
  let imp = 0, clicks = 0, cost = 0, conv = 0, val = 0;
  for (const r of rows) {
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    imp += Number(m.impressions) || 0;
    clicks += Number(m.clicks) || 0;
    cost += microsToAmount(field(m, "cost_micros") as number);
    conv += Number(m.conversions) || 0;
    val += Number(field(m, "conversions_value")) || 0;
  }
  const cpa = conv > 0 ? cost / conv : 0;
  const roas = cost > 0 ? val / cost : 0;
  return [
    `Account overview (last ${days}d):`,
    `- Spend ${money(cost)} · Impr ${imp} · Clicks ${clicks} · CTR ${pct(clicks / (imp || 1))}`,
    `- Conversions ${conv.toFixed(1)} · CPA ${money(cpa)} · Value ${money(val)} · ROAS ${roas.toFixed(2)}x`,
  ].join("\n");
}

async function campaignMetrics(cfg: AdsConfig, days: number): Promise<string> {
  const { startDate, endDate } = dateRange(days);
  const rows = await query(
    cfg,
    `SELECT campaign.name, metrics.impressions, metrics.clicks, metrics.cost_micros,
            metrics.conversions, metrics.ctr, metrics.average_cpc, metrics.cost_per_conversion
     FROM campaign
     WHERE segments.date BETWEEN '${startDate}' AND '${endDate}' AND campaign.status != 'REMOVED'
     ORDER BY metrics.cost_micros DESC`,
  );
  const byName = new Map<string, { cost: number; clicks: number; conv: number; imp: number }>();
  for (const r of rows) {
    const c = (r.campaign ?? {}) as Record<string, unknown>;
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    const name = String(c.name ?? "?");
    const prev = byName.get(name) ?? { cost: 0, clicks: 0, conv: 0, imp: 0 };
    prev.cost += microsToAmount(field(m, "cost_micros") as number);
    prev.clicks += Number(m.clicks) || 0;
    prev.conv += Number(m.conversions) || 0;
    prev.imp += Number(m.impressions) || 0;
    byName.set(name, prev);
  }
  const lines = [...byName.entries()]
    .sort((a, b) => b[1].cost - a[1].cost)
    .slice(0, 15)
    .map(([name, s]) => `- ${name}: spend ${money(s.cost)}, clicks ${s.clicks}, conv ${s.conv.toFixed(1)}, CPA ${money(s.conv > 0 ? s.cost / s.conv : 0)}`);
  return `Campaigns (last ${days}d, top by spend):\n${lines.join("\n") || "(none)"}`;
}

async function keywordMetrics(cfg: AdsConfig, days: number): Promise<string> {
  const { startDate, endDate } = dateRange(days);
  const rows = await query(
    cfg,
    `SELECT ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type,
            metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions,
            metrics.ctr, metrics.average_cpc, metrics.cost_per_conversion
     FROM keyword_view
     WHERE segments.date BETWEEN '${startDate}' AND '${endDate}'
       AND ad_group_criterion.status != 'REMOVED' AND ad_group_criterion.type = 'KEYWORD'
     ORDER BY metrics.cost_micros DESC LIMIT 500`,
  );
  const lines = rows.slice(0, 25).map((r) => {
    const k = field(field(r, "ad_group_criterion"), "keyword") as Record<string, unknown> | undefined;
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    const cost = microsToAmount(field(m, "cost_micros") as number);
    const conv = Number(m.conversions) || 0;
    return `- "${k?.text ?? "?"}" [${field(k, "match_type") ?? "?"}]: spend ${money(cost)}, clicks ${m.clicks ?? 0}, conv ${conv.toFixed(1)}, CPA ${money(conv > 0 ? cost / conv : 0)}`;
  });
  return `Keywords (last ${days}d, top 25 by spend):\n${lines.join("\n") || "(none)"}`;
}

async function searchTerms(cfg: AdsConfig, days: number): Promise<string> {
  const { startDate, endDate } = dateRange(days);
  const rows = await query(
    cfg,
    `SELECT search_term_view.search_term, metrics.impressions, metrics.clicks,
            metrics.cost_micros, metrics.conversions
     FROM search_term_view
     WHERE segments.date BETWEEN '${startDate}' AND '${endDate}' AND metrics.impressions > 0
     ORDER BY metrics.cost_micros DESC LIMIT 100`,
  );
  const lines = rows.slice(0, 25).map((r) => {
    const t = field(field(r, "search_term_view"), "search_term");
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    return `- "${t ?? "?"}": spend ${money(microsToAmount(field(m, "cost_micros") as number))}, clicks ${m.clicks ?? 0}, conv ${Number(m.conversions).toFixed(1)}`;
  });
  return `Search terms (last ${days}d, top 25 by spend):\n${lines.join("\n") || "(none)"}`;
}

/** Campaigns with their ids, status and daily budget; for one campaign also its ad groups, keywords and ads. What a change needs to name. */
async function accountStructure(cfg: AdsConfig, _days: number, campaignId?: string): Promise<string> {
  const campaigns = await query(
    cfg,
    `SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros, campaign_budget.explicitly_shared
     FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.name LIMIT 200`,
  );
  const lines = campaigns.map((r) => {
    const c = r.campaign as Record<string, unknown>;
    const b = field(r, "campaign_budget");
    return `- campaign ${c.id}: ${c.name} [${c.status}] budget ${money(microsToAmount(field(b, "amount_micros") as number))}/day${field(b, "explicitly_shared") ? " (shared)" : ""}`;
  });
  const out = [`Campaigns (${campaigns.length}):`, ...(lines.length ? lines : ["(none)"])];
  if (campaignId && /^\d+$/.test(campaignId)) {
    const groups = await query(cfg, `SELECT ad_group.id, ad_group.name, ad_group.status FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED' LIMIT 100`);
    out.push("", `Ad groups in campaign ${campaignId}:`);
    for (const g of groups) {
      const ag = field(g, "ad_group") as Record<string, unknown>;
      out.push(`- ad group ${ag.id}: ${ag.name} [${ag.status}]`);
    }
    const keywords = await query(
      cfg,
      `SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.cpc_bid_micros
       FROM keyword_view WHERE campaign.id = ${campaignId} AND ad_group_criterion.status != 'REMOVED' LIMIT 300`,
    );
    out.push("", "Keywords (id = adGroupId~criterionId):");
    for (const k of keywords) {
      const ag = field(k, "ad_group") as Record<string, unknown>;
      const crit = field(k, "ad_group_criterion") as Record<string, unknown>;
      const kw = field(crit, "keyword") as Record<string, unknown> | undefined;
      const bid = field(crit, "cpc_bid_micros");
      out.push(`- ${ag.id}~${field(crit, "criterion_id")}: "${kw?.text ?? "?"}" [${field(kw, "match_type") ?? "?"}] ${crit.status}${bid ? ` bid ${money(microsToAmount(bid as number))}` : ""}`);
    }
    const ads = await query(cfg, `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.status, ad_group_ad.policy_summary.approval_status FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group_ad.status != 'REMOVED' LIMIT 100`);
    out.push("", "Ads (id = adGroupId~adId):");
    for (const a of ads) {
      const ag = field(a, "ad_group") as Record<string, unknown>;
      const aga = field(a, "ad_group_ad") as Record<string, unknown>;
      const policy = field(aga, "policy_summary");
      out.push(`- ${ag.id}~${(aga.ad as Record<string, unknown>)?.id}: ${aga.status}${field(policy, "approval_status") ? `, Google review: ${field(policy, "approval_status")}` : ""}`);
    }
  }
  return out.join("\n");
}

// ---- Demographics: who the ads reach, and who's excluded ------------------

/** Demographic exclusions (negative age, gender and household income criteria), narrowed by `where`. */
export function demographicExclusionsQuery(adGroupIds: string[] | null, where = ""): string {
  const groups = adGroupIds ? ` AND ad_group.id IN (${adGroupIds.join(", ")})` : "";
  return `SELECT campaign.id, ad_group.id, ad_group_criterion.resource_name, ad_group_criterion.age_range.type, ad_group_criterion.gender.type, ad_group_criterion.income_range.type
     FROM ad_group_criterion
     WHERE ad_group_criterion.negative = TRUE AND ad_group_criterion.type IN ('AGE_RANGE', 'GENDER', 'INCOME_RANGE')${groups}${where}`;
}

/** An exclusion row as `${adGroupId}|${type}` with its resource name, or null. */
export function exclusionKeyOf(row: unknown): { key: string; resourceName: string; adGroupId: string; campaignId: string; type: string } | null {
  const adGroupId = String((field(row, "ad_group") as Record<string, unknown> | undefined)?.id ?? "");
  const campaignId = String((field(row, "campaign") as Record<string, unknown> | undefined)?.id ?? "");
  const crit = field(row, "ad_group_criterion") as Record<string, unknown> | undefined;
  const type = [field(crit, "age_range"), field(crit, "gender"), field(crit, "income_range")]
    .map((v) => (v as Record<string, unknown> | undefined)?.type)
    .find((t): t is string => typeof t === "string");
  const resourceName = field(crit, "resource_name");
  if (!adGroupId || !type || typeof resourceName !== "string") return null;
  return { key: `${adGroupId}|${type}`, resourceName, adGroupId, campaignId, type };
}

export interface DemographicsData {
  days: number;
  campaigns: Array<{ id: string; name: string; status: string; adGroups: number }>;
  rows: Array<{ campaignId: string; type: string; impressions: number; clicks: number; cost: number; conversions: number }>;
  exclusions: Array<{ campaignId: string; adGroupId: string; type: string; byPersonOn: string | null }>;
}

const VIEW_OF: Record<DemographicDimension, { view: string; field: string; label: string }> = {
  age: { view: "age_range_view", field: "age_range", label: "Age" },
  gender: { view: "gender_view", field: "gender", label: "Gender" },
  income: { view: "income_range_view", field: "income_range", label: "Household income" },
};

/** "ages 65+" → "65+", "household income top 10%" → "top 10%", "unknown age" → "unknown". */
function shortWords(words: string): string {
  return words.startsWith("unknown") ? "unknown" : words.replace(/^(ages|household income) /, "");
}

/** The demographics report, from what was read (pure, so it's tested without Google). */
export function formatDemographics(data: DemographicsData): string {
  const out = [
    `Who the ads reached (last ${data.days}d), by campaign. Exclusions are per ad group: change them with ads_change exclude_demographics or include_demographics.`,
    "A group with only a few clicks says little on its own; weigh what the company knows about its own customers too.",
  ];
  const num = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  for (const c of data.campaigns) {
    out.push("", `Campaign ${c.id}: ${c.name} [${c.status}], ${num(c.adGroups, "ad group")}`);
    for (const dimension of Object.keys(DEMOGRAPHICS) as DemographicDimension[]) {
      const lines: string[] = [];
      for (const [type, words] of Object.values(DEMOGRAPHICS[dimension].values)) {
        const rows = data.rows.filter((r) => r.campaignId === c.id && r.type === type);
        const ex = data.exclusions.filter((e) => e.campaignId === c.id && e.type === type);
        if (!rows.length && !ex.length) continue;
        const sum = (k: "impressions" | "clicks" | "cost" | "conversions") => rows.reduce((s, r) => s + r[k], 0);
        const stats = `${sum("impressions")} impr, ${num(sum("clicks"), "click")}, $${sum("cost").toFixed(2)}, ${sum("conversions").toFixed(1)} conv`;
        const person = ex.map((e) => e.byPersonOn).filter(Boolean).sort().pop();
        const excluded = ex.length
          ? ` · EXCLUDED in ${ex.length === c.adGroups ? (c.adGroups === 1 ? "its ad group" : `all ${c.adGroups} ad groups`) : `${ex.length} of ${c.adGroups} ad groups (${ex.map((e) => e.adGroupId).join(", ")})`}${person ? ` (a person changed this in Google Ads on ${person}: leave it unless they say otherwise)` : ""}`
          : "";
        lines.push(`- ${shortWords(words)}: ${stats}${excluded}`);
      }
      out.push(`${VIEW_OF[dimension].label}:`, ...(lines.length ? lines : ["- no data in this window"]));
    }
  }
  if (!data.campaigns.length) out.push("", "No campaigns ran in this window.");
  return out.join("\n");
}

async function demographicsReport(cfg: AdsConfig, days: number, campaignId?: string): Promise<string> {
  const { startDate, endDate } = dateRange(days);
  const one = campaignId && /^\d+$/.test(campaignId) ? ` AND campaign.id = ${campaignId}` : "";
  const campaignRows = await query(cfg, `SELECT campaign.id, campaign.name, campaign.status FROM campaign WHERE campaign.status != 'REMOVED'${one}`);
  const groupRows = await query(cfg, `SELECT campaign.id, ad_group.id FROM ad_group WHERE campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED'${one}`);
  const rows: DemographicsData["rows"] = [];
  for (const dimension of Object.keys(VIEW_OF) as DemographicDimension[]) {
    const v = VIEW_OF[dimension];
    const found = await query(
      cfg,
      `SELECT campaign.id, ad_group_criterion.${v.field}.type, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
       FROM ${v.view} WHERE segments.date BETWEEN '${startDate}' AND '${endDate}' AND campaign.status != 'REMOVED'${one}`,
    );
    for (const r of found) {
      const type = (field(field(r, "ad_group_criterion"), v.field) as Record<string, unknown> | undefined)?.type;
      if (typeof type !== "string" || !demographicOf(type)) continue;
      const m = (r.metrics ?? {}) as Record<string, unknown>;
      rows.push({
        campaignId: String((r.campaign as Record<string, unknown>)?.id ?? ""),
        type,
        impressions: Number(m.impressions) || 0,
        clicks: Number(m.clicks) || 0,
        cost: microsToAmount(field(m, "cost_micros") as number),
        conversions: Number(m.conversions) || 0,
      });
    }
  }
  const exclusionRows = (await query(cfg, demographicExclusionsQuery(null, ` AND campaign.status != 'REMOVED'${one}`))).map(exclusionKeyOf).filter((e) => e !== null);
  const byPerson = await personCriterionEdits(cfg).catch(() => new Map<string, string>());
  // Live campaigns, and paused ones only if they ran in the window (old paused campaigns are noise here).
  const ran = new Set(rows.filter((r) => r.impressions > 0).map((r) => r.campaignId));
  const campaigns = campaignRows
    .map((r) => r.campaign as Record<string, unknown>)
    .filter((c) => one || c.status === "ENABLED" || ran.has(String(c.id)))
    .map((c) => ({
      id: String(c.id),
      name: String(c.name ?? ""),
      status: String(c.status ?? ""),
      adGroups: groupRows.filter((g) => String((g.campaign as Record<string, unknown>)?.id) === String(c.id)).length,
    }));
  return formatDemographics({
    days,
    campaigns,
    rows,
    exclusions: exclusionRows.map((e) => ({ campaignId: e.campaignId, adGroupId: e.adGroupId, type: e.type, byPersonOn: byPerson.get(e.resourceName) ?? null })),
  });
}

/** Ad group criteria a person changed in Google Ads in the last 14 days: resource name → day. */
async function personCriterionEdits(cfg: AdsConfig): Promise<Map<string, string>> {
  const { startDate } = dateRange(14);
  const endDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const rows = await query(
    cfg,
    `SELECT change_event.change_date_time, change_event.client_type, change_event.change_resource_name
     FROM change_event
     WHERE change_event.change_date_time >= '${startDate}' AND change_event.change_date_time <= '${endDate}'
       AND change_event.change_resource_type = 'AD_GROUP_CRITERION'
     ORDER BY change_event.change_date_time DESC LIMIT 1000`,
  );
  const out = new Map<string, string>();
  for (const r of rows) {
    const e = field(r, "change_event") as Record<string, unknown> | undefined;
    const name = field(e, "change_resource_name");
    if (typeof name !== "string" || out.has(name) || !PERSON_CLIENTS.has(String(field(e, "client_type")))) continue;
    out.set(name, String(field(e, "change_date_time") ?? "").slice(0, 10));
  }
  return out;
}

const REPORTS: Record<string, (cfg: AdsConfig, days: number, campaignId?: string) => Promise<string>> = {
  structure: accountStructure,
  demographics: demographicsReport,
  overview: accountOverview,
  campaigns: campaignMetrics,
  keywords: keywordMetrics,
  search_terms: searchTerms,
  // Phase 35: what an ad says and where it sends people, every setting, and every linked asset.
  ads: (cfg, days, campaignId) => adsView((q) => query(cfg, q), days, campaignId),
  settings: (cfg, _days, campaignId) => settingsView((q) => query(cfg, q), campaignId),
  assets: (cfg, _days, campaignId) => assetsView((q) => query(cfg, q), campaignId),
};

/** The report names google_ads_report takes. */
export const GOOGLE_ADS_REPORTS = Object.keys(REPORTS);

import type { TethrTool } from "./types.js";

export const googleAdsReportTool: TethrTool = {
  name: "google_ads_report",
  description:
    "READ-ONLY Google Ads report for analysis and recommendations. report ∈ overview|campaigns|keywords|search_terms|structure|demographics|ads|settings|assets; days = lookback (default 30). Cannot change the account or spend — recommend changes for human approval.",
  inputSchema: {
    type: "object",
    properties: {
      report: { type: "string", enum: Object.keys(REPORTS), description: "which report" },
      campaign_id: { type: "string", description: "structure: one campaign's ad groups, keywords and ads; demographics, ads, settings, assets: one campaign only" },
      days: { type: "number", description: "lookback window in days (default 30)" },
    },
    required: ["report"],
    additionalProperties: false,
  },
  async execute(_ctx, input) {
    const cfg = getConfig();
    if (!cfg) return { output: "Google Ads is not configured (GOOGLE_ADS_* env unset).", summary: "google_ads: unconfigured" };
    const report = String(input.report ?? "overview");
    const days = Math.max(1, Math.min(365, Number(input.days) || 30));
    const fn = REPORTS[report] ?? accountOverview;
    try {
      const output = await fn(cfg, days, input.campaign_id ? String(input.campaign_id) : undefined);
      return { output, summary: `google_ads: ${report} (${days}d)` };
    } catch (err) {
      return { output: `Google Ads query failed: ${err instanceof Error ? err.message : String(err)}`, summary: "google_ads: error" };
    }
  },
};
