// Everything an agent needs to read before it changes a Google Ads account
// (Mark, 2026-11-17: the ads agent couldn't see an ad's final URL, the
// account's final URL suffix or its settings, so it couldn't fix or check
// anything). Three report views (ads, settings, assets), the read-only
// ads_query for anything they miss, and place names for locations. Each view
// takes a `search` (googleAds:search), so the formatting is tested with fake
// rows; the formatters are pure.

import { AdsInputError } from "./google-ads-input.js";
import { dateRange, field, microsToAmount, path } from "./google-ads-rows.js";

export type Row = Record<string, unknown>;
export type Search = (gaql: string) => Promise<Row[]>;

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const money = (n: number) => `$${n.toFixed(2)}`;
const words = (v: string) => v.toLowerCase().replace(/_/g, " ");
const oneOf = (campaignId?: string) => (campaignId && /^\d+$/.test(campaignId) ? ` AND campaign.id = ${campaignId}` : "");

function customParamsWords(v: unknown): string {
  const params = list(v).map((p) => `${str(field(p, "key"))}=${str(field(p, "value"))}`);
  return params.length ? params.join(", ") : "none";
}

/** "final URL suffix: …; tracking template: none; custom parameters: none", for an ad, a campaign or the account. */
function urlOptionWords(o: unknown, withParams = true): string {
  const suffix = str(field(o, "final_url_suffix"));
  const template = str(field(o, "tracking_url_template"));
  const parts = [`final URL suffix: ${suffix ? `"${suffix}"` : "none"}`, `tracking template: ${template ? `"${template}"` : "none"}`];
  if (withParams) parts.push(`custom parameters: ${customParamsWords(field(o, "url_custom_parameters"))}`);
  return parts.join("; ");
}

// ---- ads: every ad, what it says and where it sends people -----------------

const ADS_FIELDS = [
  "campaign.id",
  "campaign.name",
  "campaign.status",
  "ad_group.id",
  "ad_group.name",
  "ad_group.status",
  "ad_group_ad.ad.id",
  "ad_group_ad.ad.type",
  "ad_group_ad.status",
  "ad_group_ad.policy_summary.approval_status",
  "ad_group_ad.policy_summary.review_status",
  "ad_group_ad.ad.final_urls",
  "ad_group_ad.ad.final_mobile_urls",
  "ad_group_ad.ad.final_url_suffix",
  "ad_group_ad.ad.tracking_url_template",
  "ad_group_ad.ad.url_custom_parameters",
  "ad_group_ad.ad.responsive_search_ad.headlines",
  "ad_group_ad.ad.responsive_search_ad.descriptions",
  "ad_group_ad.ad.responsive_search_ad.path1",
  "ad_group_ad.ad.responsive_search_ad.path2",
].join(", ");

/** How many ads one view shows; past that, narrow it with campaign_id. */
export const ADS_VIEW_MAX = 60;

function assetTexts(v: unknown): string {
  return list(v)
    .map((h) => {
      const pin = str(field(h, "pinned_field")).replace(/^(HEADLINE|DESCRIPTION)_/, "");
      return `"${str(field(h, "text"))}"${pin ? ` [pin ${pin}]` : ""}`;
    })
    .join(" | ");
}

/** The ads view, from what was read (pure). `metrics`: ad id → clicks and conversions in the window. */
export function formatAds(rows: Row[], metrics: Map<string, { clicks: number; conversions: number }>, days: number, max = ADS_VIEW_MAX): string {
  const out = [
    `Ads that aren't removed (${rows.length}), with clicks and conversions over the last ${days}d. Edit one in place with ads_change update_ad (ad_id is adGroupId~adId): final URL, mobile final URL, path1/path2, headlines and descriptions (each list replaces the whole list; pins kept as you give them), final URL suffix, tracking template, custom parameters. Google reviews an edited ad again.`,
  ];
  let campaign = "";
  let adGroup = "";
  for (const row of rows.slice(0, max)) {
    const c = field(row, "campaign");
    const g = field(row, "ad_group");
    const aga = field(row, "ad_group_ad");
    const ad = field(aga, "ad");
    const cid = str(field(c, "id"));
    const gid = str(field(g, "id"));
    if (cid !== campaign) {
      out.push("", `Campaign ${cid}: ${str(field(c, "name"))} [${str(field(c, "status"))}]`);
      campaign = cid;
      adGroup = "";
    }
    if (gid !== adGroup) {
      out.push(`Ad group ${gid}: ${str(field(g, "name"))} [${str(field(g, "status"))}]`);
      adGroup = gid;
    }
    const adId = str(field(ad, "id"));
    const m = metrics.get(adId) ?? { clicks: 0, conversions: 0 };
    const policy = field(aga, "policy_summary");
    const review = [str(field(policy, "approval_status")), str(field(policy, "review_status"))].filter(Boolean).join(", ");
    out.push(`- ad ${gid}~${adId} [${str(field(aga, "status"))}] ${words(str(field(ad, "type")))}${review ? ` · Google review: ${review}` : ""} · ${m.clicks} clicks, ${m.conversions.toFixed(1)} conv`);
    const urls = list(field(ad, "final_urls")).map(str);
    out.push(`  final URL: ${urls.join(", ") || "none"}`);
    const mobile = list(field(ad, "final_mobile_urls")).map(str);
    if (mobile.length) out.push(`  mobile final URL: ${mobile.join(", ")}`);
    const rsa = field(ad, "responsive_search_ad");
    if (rsa) {
      const p1 = str(field(rsa, "path1"));
      const p2 = str(field(rsa, "path2"));
      out.push(`  display path: ${p1 ? `/${p1}${p2 ? `/${p2}` : ""}` : "none"}`);
      const headlines = list(field(rsa, "headlines"));
      const descriptions = list(field(rsa, "descriptions"));
      if (headlines.length) out.push(`  headlines (${headlines.length}): ${assetTexts(headlines)}`);
      if (descriptions.length) out.push(`  descriptions (${descriptions.length}): ${assetTexts(descriptions)}`);
    }
    out.push(`  ${urlOptionWords(ad)}`);
  }
  if (rows.length > max) out.push("", `${rows.length - max} more ads not shown: ask again with campaign_id for one campaign.`);
  if (!rows.length) out.push("", "No ads.");
  return out.join("\n");
}

export async function adsView(search: Search, days: number, campaignId?: string): Promise<string> {
  const one = oneOf(campaignId);
  const live = "campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED' AND ad_group_ad.status != 'REMOVED'";
  const rows = await search(`SELECT ${ADS_FIELDS} FROM ad_group_ad WHERE ${live}${one} ORDER BY campaign.id, ad_group.id LIMIT 1000`);
  const { startDate, endDate } = dateRange(days);
  const metricRows = await search(
    `SELECT ad_group_ad.ad.id, metrics.clicks, metrics.conversions FROM ad_group_ad WHERE segments.date BETWEEN '${startDate}' AND '${endDate}' AND ${live}${one}`,
  );
  const metrics = new Map<string, { clicks: number; conversions: number }>();
  for (const r of metricRows) {
    const id = str(path(r, "ad_group_ad.ad.id"));
    const m = field(r, "metrics");
    const prev = metrics.get(id) ?? { clicks: 0, conversions: 0 };
    metrics.set(id, { clicks: prev.clicks + (Number(field(m, "clicks")) || 0), conversions: prev.conversions + (Number(field(m, "conversions")) || 0) });
  }
  return formatAds(rows, metrics, days);
}

// ---- settings: the account and each campaign --------------------------------

const CAMPAIGN_FIELDS = [
  "campaign.id",
  "campaign.name",
  "campaign.status",
  "campaign.advertising_channel_type",
  "campaign.bidding_strategy_type",
  "campaign.bidding_strategy",
  "campaign.manual_cpc.enhanced_cpc_enabled",
  "campaign.target_spend.cpc_bid_ceiling_micros",
  "campaign.maximize_conversions.target_cpa_micros",
  "campaign.maximize_conversion_value.target_roas",
  "campaign.target_cpa.target_cpa_micros",
  "campaign.target_roas.target_roas",
  "campaign.target_impression_share.location",
  "campaign.target_impression_share.location_fraction_micros",
  "campaign.target_impression_share.cpc_bid_ceiling_micros",
  "campaign_budget.amount_micros",
  "campaign_budget.explicitly_shared",
  "campaign.network_settings.target_google_search",
  "campaign.network_settings.target_search_network",
  "campaign.network_settings.target_content_network",
  "campaign.final_url_suffix",
  "campaign.tracking_url_template",
  "campaign.url_custom_parameters",
  "campaign.start_date_time",
  "campaign.end_date_time",
].join(", ");

const CRITERION_FIELDS = [
  "campaign.id",
  "campaign.status",
  "campaign_criterion.criterion_id",
  "campaign_criterion.type",
  "campaign_criterion.negative",
  "campaign_criterion.bid_modifier",
  "campaign_criterion.location.geo_target_constant",
  "campaign_criterion.language.language_constant",
  "campaign_criterion.device.type",
  "campaign_criterion.ad_schedule.day_of_week",
  "campaign_criterion.ad_schedule.start_hour",
  "campaign_criterion.ad_schedule.start_minute",
  "campaign_criterion.ad_schedule.end_hour",
  "campaign_criterion.ad_schedule.end_minute",
].join(", ");

export interface SettingsData {
  customer: Row | null;
  campaigns: Row[];
  criteria: Row[];
  /** Geo target id → its full name ("Chicago,Illinois,United States"). */
  places: Map<string, string>;
  /** Language constant id → its name. */
  languages: Map<string, string>;
}

/** A bid adjustment (Google's multiplier) in words: 1.2 → "+20%", 0 on a device → "-100% (never shown)". */
function adjustmentWords(modifier: unknown): string {
  if (modifier === undefined || modifier === null || modifier === "") return "";
  const m = Number(modifier);
  if (!Number.isFinite(m)) return "";
  if (m === 0) return " -100% (never shown)";
  const pct = Math.round((m - 1) * 1000) / 10;
  return pct === 0 ? "" : ` ${pct > 0 ? "+" : ""}${pct}%`;
}

function biddingWords(c: unknown): string {
  const type = str(field(c, "bidding_strategy_type"));
  const cents = (v: unknown) => (v === undefined || v === null || v === "" ? null : money(microsToAmount(v as string)));
  let out: string;
  if (type === "MANUAL_CPC") out = "Manual CPC (bids set per ad group or keyword)";
  else if (type === "TARGET_SPEND") {
    const ceiling = cents(path(c, "target_spend.cpc_bid_ceiling_micros"));
    out = `Maximize clicks${ceiling ? ` (at most ${ceiling} a click)` : ""}`;
  } else if (type === "MAXIMIZE_CONVERSIONS") {
    const cpa = cents(path(c, "maximize_conversions.target_cpa_micros"));
    out = `Maximize conversions${cpa ? ` (target ${cpa} per conversion)` : ""}`;
  } else if (type === "MAXIMIZE_CONVERSION_VALUE") {
    const roas = Number(path(c, "maximize_conversion_value.target_roas"));
    out = `Maximize conversion value${roas ? ` (target return on ad spend ${Math.round(roas * 100)}%)` : ""}`;
  } else if (type === "TARGET_CPA") out = `Target CPA ${cents(path(c, "target_cpa.target_cpa_micros")) ?? ""}`.trim();
  else if (type === "TARGET_ROAS") out = `Target ROAS ${Math.round(Number(path(c, "target_roas.target_roas")) * 100)}%`;
  else if (type === "TARGET_IMPRESSION_SHARE") {
    const share = Number(path(c, "target_impression_share.location_fraction_micros")) / 10_000;
    const where = words(str(path(c, "target_impression_share.location")));
    const ceiling = cents(path(c, "target_impression_share.cpc_bid_ceiling_micros"));
    out = `Target impression share (${share ? `${share}%` : "?"}${where ? ` ${where}` : ""}${ceiling ? `, at most ${ceiling} a click` : ""})`;
  } else out = type ? words(type) : "unknown";
  if (str(field(c, "bidding_strategy"))) out += "; a portfolio strategy shared with other campaigns (set_bidding moves this campaign to its own)";
  return out;
}

const MINUTE: Record<string, string> = { ZERO: "00", FIFTEEN: "15", THIRTY: "30", FORTY_FIVE: "45" };
const clock = (hour: unknown, minute: unknown) => `${String(Number(hour) || 0).padStart(2, "0")}:${MINUTE[str(minute)] ?? "00"}`;
const NO_END = /^2037-12-30/;

/** The settings view, from what was read (pure). */
export function formatSettings(data: SettingsData): string {
  const out: string[] = [];
  const cu = field(data.customer, "customer");
  if (cu) {
    out.push(
      `Account: currency ${str(field(cu, "currency_code")) || "?"}, time zone ${str(field(cu, "time_zone")) || "?"}, auto-tagging ${field(cu, "auto_tagging_enabled") === true ? "on" : "off"}`,
      `- ${urlOptionWords(cu, false)} (the whole account; a campaign, ad group or ad with its own wins). Change with ads_change set_url_options level account.`,
    );
  }
  out.push("", "Campaigns that aren't removed. Change these with ads_change: set_bidding, set_networks, set_dates, set_url_options, target_locations / exclude_locations / remove_locations, add_ad_schedule / remove_ad_schedule, set_bid_adjustment, set_device_bid.");
  for (const row of data.campaigns) {
    const c = field(row, "campaign");
    const id = str(field(c, "id"));
    const budget = field(row, "campaign_budget");
    const net = field(c, "network_settings");
    const start = str(field(c, "start_date_time")).slice(0, 10);
    const end = str(field(c, "end_date_time"));
    out.push(
      "",
      `Campaign ${id}: ${str(field(c, "name"))} [${str(field(c, "status"))}] · ${words(str(field(c, "advertising_channel_type")) || "?")}`,
      `- bidding: ${biddingWords(c)}`,
      `- daily budget: ${money(microsToAmount(field(budget, "amount_micros") as string))}${field(budget, "explicitly_shared") === true ? " (shared with other campaigns)" : ""}`,
      `- networks: Google Search ${field(net, "target_google_search") === false ? "off" : "on"}, search partners ${field(net, "target_search_network") === true ? "on" : "off"}, display expansion ${field(net, "target_content_network") === true ? "on" : "off"}`,
      `- dates: ${start ? `starts ${start}` : "no start date"}, ${!end || NO_END.test(end) ? "no end date" : `ends ${end.slice(0, 10)}`}`,
      `- ${urlOptionWords(c)}`,
    );
    const mine = data.criteria.filter((r) => str(path(r, "campaign.id")) === id).map((r) => field(r, "campaign_criterion"));
    const ofType = (t: string) => mine.filter((k) => str(field(k, "type")) === t);
    const place = (k: unknown) => {
      const geo = str(path(k, "location.geo_target_constant")).replace(/^geoTargetConstants\//, "");
      return `${data.places.get(geo) ?? `place ${geo}`} (${geo})${adjustmentWords(field(k, "bid_modifier"))}`;
    };
    const locations = ofType("LOCATION");
    const targeted = locations.filter((k) => field(k, "negative") !== true);
    const excluded = locations.filter((k) => field(k, "negative") === true);
    const radius = ofType("PROXIMITY").map((k) => `a radius around a point (criterion ${str(field(k, "criterion_id"))})`);
    out.push(`- locations targeted: ${[...targeted.map(place), ...radius].join("; ") || "everywhere (none set)"}`);
    if (excluded.length) out.push(`- locations excluded: ${excluded.map(place).join("; ")}`);
    const languages = ofType("LANGUAGE").map((k) => {
      const lang = str(path(k, "language.language_constant")).replace(/^languageConstants\//, "");
      return data.languages.get(lang) ?? `language ${lang}`;
    });
    out.push(`- languages: ${languages.join(", ") || "all"}`);
    const slots = ofType("AD_SCHEDULE").map((k) => {
      const s = field(k, "ad_schedule");
      return `${words(str(field(s, "day_of_week"))).slice(0, 3)} ${clock(field(s, "start_hour"), field(s, "start_minute"))}-${clock(field(s, "end_hour"), field(s, "end_minute"))}${adjustmentWords(field(k, "bid_modifier"))} (criterion ${str(field(k, "criterion_id"))})`;
    });
    out.push(`- ad schedule: ${slots.join("; ") || "none (all hours)"}`);
    const devices = ofType("DEVICE").map((k) => `${words(str(path(k, "device.type")))}${adjustmentWords(field(k, "bid_modifier")) || " no adjustment"}`);
    if (devices.length) out.push(`- devices: ${devices.join(", ")}`);
  }
  if (!data.campaigns.length) out.push("", "No campaigns.");
  return out.join("\n");
}

export async function settingsView(search: Search, campaignId?: string): Promise<string> {
  const one = oneOf(campaignId);
  const [customer] = await search(
    "SELECT customer.id, customer.currency_code, customer.time_zone, customer.final_url_suffix, customer.tracking_url_template, customer.auto_tagging_enabled FROM customer LIMIT 1",
  );
  const campaigns = await search(`SELECT ${CAMPAIGN_FIELDS} FROM campaign WHERE campaign.status != 'REMOVED'${one} ORDER BY campaign.id LIMIT 200`);
  const criteria = await search(
    `SELECT ${CRITERION_FIELDS} FROM campaign_criterion WHERE campaign.status != 'REMOVED' AND campaign_criterion.status != 'REMOVED' AND campaign_criterion.type IN ('LOCATION', 'PROXIMITY', 'LANGUAGE', 'DEVICE', 'AD_SCHEDULE')${one} LIMIT 5000`,
  );
  const ids = (key: string, prefix: string) =>
    [...new Set(criteria.map((r) => str(path(r, `campaign_criterion.${key}`)).replace(prefix, "")).filter((v) => /^\d+$/.test(v)))].slice(0, 500);
  const places = new Map<string, string>();
  const geoIds = ids("location.geo_target_constant", "geoTargetConstants/");
  if (geoIds.length) {
    for (const r of await search(`SELECT geo_target_constant.id, geo_target_constant.canonical_name FROM geo_target_constant WHERE geo_target_constant.id IN (${geoIds.join(", ")})`)) {
      places.set(str(path(r, "geo_target_constant.id")), str(path(r, "geo_target_constant.canonical_name")));
    }
  }
  const languages = new Map<string, string>();
  const langIds = ids("language.language_constant", "languageConstants/");
  if (langIds.length) {
    for (const r of await search(`SELECT language_constant.id, language_constant.name FROM language_constant WHERE language_constant.id IN (${langIds.join(", ")})`)) {
      languages.set(str(path(r, "language_constant.id")), str(path(r, "language_constant.name")));
    }
  }
  return formatSettings({ customer: customer ?? null, campaigns, criteria, places, languages });
}

// ---- assets: sitelinks, callouts, snippets and anything else linked ---------

const ASSET_FIELDS = [
  "asset.id",
  "asset.type",
  "asset.name",
  "asset.final_urls",
  "asset.sitelink_asset.link_text",
  "asset.sitelink_asset.description1",
  "asset.sitelink_asset.description2",
  "asset.callout_asset.callout_text",
  "asset.structured_snippet_asset.header",
  "asset.structured_snippet_asset.values",
].join(", ");

export interface AssetsData {
  account: Row[];
  campaigns: Row[];
  adGroups: Row[];
}

/** How many links one view shows. */
export const ASSETS_VIEW_MAX = 300;

function assetLine(row: Row, link: string): string {
  const a = field(row, "asset");
  const l = field(row, link);
  const type = str(field(a, "type"));
  const url = list(field(a, "final_urls")).map(str)[0];
  let what: string;
  if (type === "SITELINK") {
    const s = field(a, "sitelink_asset");
    const d1 = str(field(s, "description1"));
    what = `"${str(field(s, "link_text"))}"${url ? ` → ${url}` : ""}${d1 ? ` ("${d1}" / "${str(field(s, "description2"))}")` : ""}`;
  } else if (type === "CALLOUT") what = `"${str(path(a, "callout_asset.callout_text"))}"`;
  else if (type === "STRUCTURED_SNIPPET") {
    const s = field(a, "structured_snippet_asset");
    what = `${str(field(s, "header"))}: ${list(field(s, "values")).map(str).join(", ")}`;
  } else what = `${words(type)}${str(field(a, "name")) ? ` "${str(field(a, "name"))}"` : ""}${url ? ` → ${url}` : ""}`;
  return `- asset_id ${str(field(a, "id"))}, field_type ${str(field(l, "field_type"))} [${str(field(l, "status"))}]: ${what}`;
}

/** The assets view, from what was read (pure). */
export function formatAssets(data: AssetsData, max = ASSETS_VIEW_MAX): string {
  const out = [
    "Assets linked to the account, its campaigns and ad groups (sitelinks, callouts, structured snippets and the rest). Add with ads_change add_sitelinks / add_callouts / add_structured_snippet (level account, campaign or ad_group). Pause, turn on or take off a link with pause_asset_link / enable_asset_link / unlink_asset, giving the heading's level and id with the line's asset_id and field_type: the asset itself is never deleted.",
  ];
  let shown = 0;
  const push = (line: string) => {
    if (shown++ < max) out.push(line);
  };
  out.push("", "Level account (every campaign without its own):");
  if (!data.account.length) out.push("- none");
  for (const r of data.account) push(assetLine(r, "customer_asset"));
  let current = "";
  for (const r of data.campaigns) {
    const c = field(r, "campaign");
    const id = str(field(c, "id"));
    if (id !== current) {
      out.push("", `Level campaign, id ${id}: ${str(field(c, "name"))} [${str(field(c, "status"))}]`);
      current = id;
    }
    push(assetLine(r, "campaign_asset"));
  }
  current = "";
  for (const r of data.adGroups) {
    const g = field(r, "ad_group");
    const id = str(field(g, "id"));
    if (id !== current) {
      out.push("", `Level ad_group, id ${id}: ${str(field(g, "name"))} (campaign ${str(path(r, "campaign.id"))})`);
      current = id;
    }
    push(assetLine(r, "ad_group_asset"));
  }
  if (shown > max) out.push("", `${shown - max} more links not shown: ask again with campaign_id for one campaign.`);
  return out.join("\n");
}

export async function assetsView(search: Search, campaignId?: string): Promise<string> {
  const one = oneOf(campaignId);
  const account = await search(`SELECT ${ASSET_FIELDS}, customer_asset.field_type, customer_asset.status FROM customer_asset WHERE customer_asset.status != 'REMOVED' LIMIT 500`);
  const campaigns = await search(
    `SELECT campaign.id, campaign.name, campaign.status, ${ASSET_FIELDS}, campaign_asset.field_type, campaign_asset.status FROM campaign_asset WHERE campaign_asset.status != 'REMOVED' AND campaign.status != 'REMOVED'${one} ORDER BY campaign.id LIMIT 1000`,
  );
  const adGroups = await search(
    `SELECT campaign.id, campaign.status, ad_group.id, ad_group.name, ad_group.status, ${ASSET_FIELDS}, ad_group_asset.field_type, ad_group_asset.status FROM ad_group_asset WHERE ad_group_asset.status != 'REMOVED' AND campaign.status != 'REMOVED' AND ad_group.status != 'REMOVED'${one} ORDER BY ad_group.id LIMIT 1000`,
  );
  return formatAssets({ account, campaigns, adGroups });
}

// ---- ads_query: any GAQL SELECT, read only ----------------------------------

export const QUERY_LIMITS = { rows: 200, chars: 40_000, queryChars: 10_000 };

/**
 * A GAQL query ads_query will run: one SELECT … FROM …, nothing else (it goes
 * to googleAds:search, which only reads). Without a LIMIT one is added, one row
 * past the cap so the reply can say there were more.
 */
export function checkSelect(raw: unknown): string {
  let q = typeof raw === "string" ? raw.trim() : "";
  q = q.replace(/;\s*$/, "").trim();
  if (!q) throw new AdsInputError("give a GAQL query: SELECT fields FROM resource [WHERE …] [ORDER BY …] [LIMIT n].");
  if (q.length > QUERY_LIMITS.queryChars) throw new AdsInputError(`the query is ${q.length} characters; the most is ${QUERY_LIMITS.queryChars}.`);
  if (!/^select\s/i.test(q)) throw new AdsInputError("ads_query only reads: the query must be a single SELECT (to change something, use ads_change).");
  if (q.includes(";")) throw new AdsInputError("one query at a time: no \";\" inside it.");
  if (!/\sfrom\s+[a-z_]+/i.test(q)) throw new AdsInputError("the query needs FROM and a resource (campaign, ad_group, ad_group_ad, keyword_view…).");
  if (/\blimit\s+\d+/i.test(q)) return q;
  const params = /\sparameters\s/i.exec(q);
  const limit = ` LIMIT ${QUERY_LIMITS.rows + 1}`;
  return params ? `${q.slice(0, params.index)}${limit}${q.slice(params.index)}` : `${q}${limit}`;
}

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function flatten(value: unknown, prefix: string, out: string[], keepResourceNames: boolean): void {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "resourceName" && !keepResourceNames) continue;
      flatten(v, prefix ? `${prefix}.${snake(k)}` : snake(k), out, keepResourceNames);
    }
    return;
  }
  const shown = Array.isArray(value) ? (value.every((v) => typeof v !== "object") ? `[${value.map(String).join(", ")}]` : JSON.stringify(value)) : String(value);
  out.push(`${prefix}=${shown.length > 600 ? `${shown.slice(0, 600)}…` : shown}`);
}

/** Rows as compact lines ("campaign.id=1 | campaign.name=Brand | metrics.clicks=3"), capped in rows and characters. */
export function formatQueryRows(rows: Row[], opts: { keepResourceNames?: boolean; rows?: number; chars?: number } = {}): string {
  const cap = opts.rows ?? QUERY_LIMITS.rows;
  const chars = opts.chars ?? QUERY_LIMITS.chars;
  const out: string[] = [];
  let size = 0;
  let shown = 0;
  for (const row of rows.slice(0, cap)) {
    const pairs: string[] = [];
    flatten(row, "", pairs, opts.keepResourceNames === true);
    const line = `- ${pairs.join(" | ")}`;
    if (size + line.length > chars) break;
    out.push(line);
    size += line.length + 1;
    shown++;
  }
  const head = rows.length ? `${rows.length > cap ? `More than ${cap}` : rows.length} row${rows.length === 1 ? "" : "s"}${shown < rows.length ? `; the first ${shown} shown (narrow the query with WHERE or LIMIT for the rest)` : ""}:` : "No rows.";
  return [head, ...out].join("\n");
}

// ---- places, for target_locations / exclude_locations ----------------------

/** Google's place suggestions for names, as lines an agent can pick an id from (pure). */
export function formatPlaces(suggestions: Row[], perName = 5): string {
  const byTerm = new Map<string, Row[]>();
  for (const s of suggestions) {
    const term = str(field(s, "search_term"));
    byTerm.set(term, [...(byTerm.get(term) ?? []), s]);
  }
  if (!byTerm.size) return "Google found no places by those names. Try a fuller name (\"Austin, Texas\") or a country code.";
  const out = ["Places Google knows (use the id with ads_change target_locations or exclude_locations):"];
  for (const [term, list] of byTerm) {
    out.push("", `"${term}":`);
    for (const s of list.slice(0, perName)) {
      const g = field(s, "geo_target_constant");
      const reach = Number(field(s, "reach"));
      out.push(`- ${str(field(g, "id"))}: ${str(field(g, "canonical_name")) || str(field(g, "name"))} (${str(field(g, "target_type")).toLowerCase() || "place"}${reach ? `, reach about ${reach.toLocaleString("en-US")}` : ""})${str(field(g, "status")) && str(field(g, "status")) !== "ENABLED" ? ` [${str(field(g, "status"))}]` : ""}`);
    }
  }
  return out.join("\n");
}
