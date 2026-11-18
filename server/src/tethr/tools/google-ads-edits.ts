// The rest of what an account manager changes in Google Ads, as API operations
// (pure: no I/O). Mark, 2026-11-17: the ads agent "cant be held back with an
// inability to have full control over the ads where it can" (it couldn't fix an
// ad's final URL in place, so it handed him a checklist).
//
// Every shape here passed Google's validateOnly on the real account. The limits
// stay: nothing is deleted (an ad, keyword, campaign or asset is paused; what
// can be taken off is a setting: a location, a schedule slot, an asset's link),
// every URL an ad sends a click to is on the company's own website, and none of
// these changes a budget or turns a campaign on, so planned spend is untouched
// (budgets and turning campaigns on are the spending the gate checks).

import {
  ADS_LIMITS,
  AdsInputError,
  customParameters,
  given,
  idOf,
  landingUrl,
  micros,
  money,
  text,
  trackingTemplate,
  urlSuffix,
  type AdsAction,
  type AdsChange,
  type MutateOperation,
} from "./google-ads-input.js";

/** Countries by code (Google's geo target ids), for a new campaign or a location change. */
export const COUNTRIES: Record<string, number> = { US: 2840, CA: 2124, GB: 2826, AU: 2036, NZ: 2554, IE: 2372 };

/** Google's fixed criterion ids for devices on a campaign. */
export const DEVICES: Record<string, { id: string; words: string }> = {
  desktop: { id: "30000", words: "computers" },
  mobile: { id: "30001", words: "mobile phones" },
  tablet: { id: "30002", words: "tablets" },
};
const DEVICE_IDS = new Set(Object.values(DEVICES).map((d) => d.id));

/** Google's own structured snippet headers (English); anything else is refused by Google. */
export const SNIPPET_HEADERS = [
  "Amenities",
  "Brands",
  "Courses",
  "Degree programs",
  "Destinations",
  "Featured hotels",
  "Insurance coverage",
  "Models",
  "Neighborhoods",
  "Service catalog",
  "Shows",
  "Styles",
  "Types",
];

export const BIDDING_STRATEGIES = ["manual_cpc", "maximize_clicks", "maximize_conversions", "target_cpa", "maximize_conversion_value", "target_roas"] as const;

const DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
const MINUTES: Record<string, string> = { "00": "ZERO", "15": "FIFTEEN", "30": "THIRTY", "45": "FORTY_FIVE" };
/** "No end date" in Google Ads is this date. */
const NO_END_DATE = "2037-12-30 23:59:59";

/** The actions this module builds (parseChanges in google-ads-ops.ts sends them here). */
export const EDIT_ACTIONS = new Set<string>([
  "update_ad",
  "set_url_options",
  "set_keyword_url",
  "set_ad_group_bid",
  "add_sitelinks",
  "add_callouts",
  "add_structured_snippet",
  "pause_asset_link",
  "enable_asset_link",
  "unlink_asset",
  "target_locations",
  "exclude_locations",
  "remove_locations",
  "add_ad_schedule",
  "remove_ad_schedule",
  "set_bid_adjustment",
  "set_device_bid",
  "set_bidding",
  "set_networks",
  "set_dates",
  "set_match_type",
]);

interface Ctx {
  base: string;
  domains: string[];
  label: string;
  /** This change's place in the call, for temporary ids that don't collide. */
  index: number;
}

/** Fields the call asks to take off: `clear: ["final_url_suffix", …]`. A field sent as null or "" is left as it is. */
function clearList(c: Record<string, unknown>, allowed: string[], label: string): Set<string> {
  const raw = c.clear === undefined ? [] : Array.isArray(c.clear) ? c.clear : [c.clear];
  const out = new Set<string>();
  for (const v of raw) {
    const name = String(v ?? "").trim();
    if (!allowed.includes(name)) throw new AdsInputError(`${label}: clear can name ${allowed.join(", ")}; "${name}" isn't one.`);
    out.add(name);
  }
  return out;
}

function both(c: Record<string, unknown>, cleared: Set<string>, name: string, label: string): boolean {
  if (given(c[name]) && cleared.has(name)) throw new AdsInputError(`${label}: ${name} is both set and cleared; pick one.`);
  return given(c[name]) || cleared.has(name);
}

/** URL options shared by an ad, a campaign, an ad group and the account. Fills `update` and `mask`; returns what it did, in words. */
function urlOptions(c: Record<string, unknown>, cleared: Set<string>, update: Record<string, unknown>, mask: string[], ctx: Ctx, allowParams = true): string[] {
  const said: string[] = [];
  if (both(c, cleared, "final_url_suffix", ctx.label)) {
    update.finalUrlSuffix = cleared.has("final_url_suffix") ? "" : urlSuffix(c.final_url_suffix, `${ctx.label} final_url_suffix`);
    mask.push("finalUrlSuffix");
    said.push(cleared.has("final_url_suffix") ? "no final URL suffix" : `final URL suffix "${update.finalUrlSuffix as string}"`);
  }
  if (both(c, cleared, "tracking_template", ctx.label)) {
    update.trackingUrlTemplate = cleared.has("tracking_template") ? "" : trackingTemplate(c.tracking_template, ctx.domains, `${ctx.label} tracking_template`);
    mask.push("trackingUrlTemplate");
    said.push(cleared.has("tracking_template") ? "no tracking template" : `tracking template "${update.trackingUrlTemplate as string}"`);
  }
  if (both(c, cleared, "custom_parameters", ctx.label)) {
    if (!allowParams) throw new AdsInputError(`${ctx.label}: Google Ads doesn't take custom parameters for the whole account; set them on campaigns or ad groups.`);
    const params = cleared.has("custom_parameters") ? [] : customParameters(c.custom_parameters, `${ctx.label} custom_parameters`);
    update.urlCustomParameters = params;
    mask.push("urlCustomParameters");
    said.push(params.length ? `custom parameters ${params.map((p) => `${p.key}=${p.value}`).join(", ")}` : "no custom parameters");
  }
  return said;
}

type Scope = { level: "account" } | { level: "campaign" | "ad_group"; id: string };

/** Which part of the account a change applies to: level account, campaign (with its id) or ad_group (with its id). */
function scopeOf(c: Record<string, unknown>, label: string): Scope {
  const level = String(c.level ?? "").trim();
  if (level === "account") return { level };
  if (level === "campaign") return { level, id: idOf(given(c.id) ? c.id : c.campaign_id, `${label} campaign id`) };
  if (level === "ad_group") return { level, id: idOf(given(c.id) ? c.id : c.ad_group_id, `${label} ad group id`) };
  throw new AdsInputError(`${label}: level must be account, campaign (with its id) or ad_group (with its id).`);
}

const scopeWords = (s: Scope) => (s.level === "account" ? "the whole account" : `${s.level === "campaign" ? "campaign" : "ad group"} ${s.id}`);

const LINK_OP = { account: "customerAssetOperation", campaign: "campaignAssetOperation", ad_group: "adGroupAssetOperation" } as const;

function linkCreate(base: string, scope: Scope, asset: string, fieldType: string): MutateOperation {
  if (scope.level === "account") return { [LINK_OP.account]: { create: { asset, fieldType } } };
  if (scope.level === "campaign") return { [LINK_OP.campaign]: { create: { campaign: `${base}/campaigns/${scope.id}`, asset, fieldType } } };
  return { [LINK_OP.ad_group]: { create: { adGroup: `${base}/adGroups/${scope.id}`, asset, fieldType } } };
}

function linkResource(base: string, scope: Scope, assetId: string, fieldType: string): string {
  if (scope.level === "account") return `${base}/customerAssets/${assetId}~${fieldType}`;
  if (scope.level === "campaign") return `${base}/campaignAssets/${scope.id}~${assetId}~${fieldType}`;
  return `${base}/adGroupAssets/${scope.id}~${assetId}~${fieldType}`;
}

const typeWords = (fieldType: string) => fieldType.toLowerCase().replace(/_/g, " ");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Headlines or descriptions for a responsive search ad: text, or { text, pin } (headlines pin 1-3, descriptions 1-2). */
function adTexts(raw: unknown, kind: "headlines" | "descriptions", label: string): Array<{ text: string; pinnedField?: string }> {
  const [min, max, chars, pins, pinField] =
    kind === "headlines"
      ? [ADS_LIMITS.minHeadlines, ADS_LIMITS.maxHeadlines, ADS_LIMITS.headlineChars, 3, "HEADLINE"]
      : [ADS_LIMITS.minDescriptions, ADS_LIMITS.maxDescriptions, ADS_LIMITS.descriptionChars, 2, "DESCRIPTION"];
  const list = Array.isArray(raw) ? raw : [];
  if (list.length < min || list.length > max) throw new AdsInputError(`${label}: give ${min} to ${max} ${kind} (they replace the ad's whole list).`);
  return list.map((item, i) => {
    const o: Record<string, unknown> = item && typeof item === "object" ? (item as Record<string, unknown>) : { text: item };
    const entry: { text: string; pinnedField?: string } = { text: text(o.text, `${label} ${kind} ${i + 1}`, chars) };
    if (given(o.pin)) {
      const n = Number(String(o.pin).replace(/^(HEADLINE|DESCRIPTION)_/i, ""));
      if (!Number.isInteger(n) || n < 1 || n > pins) throw new AdsInputError(`${label}: ${kind} ${i + 1} can be pinned to position 1${pins === 3 ? ", 2 or 3" : " or 2"}.`);
      entry.pinnedField = `${pinField}_${n}`;
    }
    return entry;
  });
}

/** A bid adjustment in percent (-20 = 20% lower, 50 = 50% higher), as Google's multiplier. Devices go down to -100% (never shown). */
function bidModifier(raw: unknown, label: string, device: boolean): { modifier: number; percent: number } {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.replace(/[%\s+]/g, "")) : NaN;
  const min = device ? -100 : -90;
  if (!Number.isFinite(n) || n < min || n > 900) throw new AdsInputError(`${label}: bid_adjustment is a percent from ${min} to 900 (e.g. -20 or 15).`);
  return { modifier: Math.round((1 + n / 100) * 10_000) / 10_000, percent: Math.round(n * 100) / 100 };
}

const percentWords = (p: number) => (p === 0 ? "no adjustment" : `${p > 0 ? "+" : ""}${p}%`);

/** A place to target or exclude: a geo target id (from ads_find_location), "geoTargetConstants/123", or a country code (US, CA, GB, AU, NZ, IE). */
function locationList(raw: unknown, label: string): string[] {
  const list = Array.isArray(raw) ? raw : given(raw) ? [raw] : [];
  if (!list.length) throw new AdsInputError(`${label}: give locations: geo target ids from ads_find_location (or a country code like US).`);
  if (list.length > ADS_LIMITS.locationsPerChange) throw new AdsInputError(`${label}: at most ${ADS_LIMITS.locationsPerChange} locations per change.`);
  const out: string[] = [];
  for (const v of list) {
    const s = String(v ?? "").trim().replace(/^geoTargetConstants\//, "");
    const id = COUNTRIES[s.toUpperCase()] ? String(COUNTRIES[s.toUpperCase()]) : s;
    if (!/^\d+$/.test(id)) throw new AdsInputError(`${label}: "${String(v)}" isn't a geo target id. Look a place up with ads_find_location first.`);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** "monday", ["mon", "fri"], "weekdays", "weekend" or "every_day" → Google's day names. */
function daysOf(raw: unknown, label: string): string[] {
  const list = Array.isArray(raw) ? raw : [raw];
  const out = new Set<string>();
  for (const v of list) {
    const s = String(v ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (s === "weekdays") DAYS.slice(0, 5).forEach((d) => out.add(d));
    else if (s === "weekend" || s === "weekends") DAYS.slice(5).forEach((d) => out.add(d));
    else if (s === "every_day" || s === "daily" || s === "all") DAYS.forEach((d) => out.add(d));
    else {
      const day = DAYS.find((d) => d.toLowerCase() === s || d.toLowerCase().slice(0, 3) === s);
      if (!day) throw new AdsInputError(`${label}: days are monday … sunday, weekdays, weekend or every_day; "${String(v)}" isn't one.`);
      out.add(day);
    }
  }
  if (!out.size) throw new AdsInputError(`${label}: name the days.`);
  return DAYS.filter((d) => out.has(d));
}

/** "09:00" → hour 9, minute ZERO. Minutes are 00, 15, 30 or 45; 24:00 is the end of the day. */
function clockOf(raw: unknown, label: string, end: boolean): { hour: number; minute: string; minutes: number } {
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(raw ?? "").trim());
  const hour = m ? Number(m[1]) : NaN;
  const mm = m?.[2] ?? "00";
  if (!m || !MINUTES[mm] || hour > 24 || (hour === 24 && (mm !== "00" || !end))) {
    throw new AdsInputError(`${label}: times are "HH:MM" with minutes 00, 15, 30 or 45 (an end can be 24:00).`);
  }
  return { hour, minute: MINUTES[mm]!, minutes: hour * 60 + Number(mm) };
}

/** "2026-12-01" → Google's date and time, checked to be a real day. */
function dateOf(raw: unknown, label: string, endOfDay: boolean): string {
  const s = String(raw ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !d || d.toISOString().slice(0, 10) !== s) throw new AdsInputError(`${label}: a date is YYYY-MM-DD, e.g. 2026-12-31.`);
  return `${s} ${endOfDay ? "23:59:59" : "00:00:00"}`;
}

const campaignUpdate = (base: string, campaignId: string, fields: Record<string, unknown>, mask: string[]): MutateOperation => ({
  campaignOperation: { update: { resourceName: `${base}/campaigns/${campaignId}`, ...fields }, updateMask: mask.join(",") },
});

const criterionResource = (base: string, campaignId: string, criterionId: string) => `${base}/campaignCriteria/${campaignId}~${criterionId}`;

/** One of the actions in EDIT_ACTIONS, checked and built. */
export function parseEdit(action: string, c: Record<string, unknown>, ctx: Ctx): AdsChange {
  const { base, domains, label } = ctx;
  const act = action as AdsAction;

  if (action === "set_match_type") {
    throw new AdsInputError(
      `${label}: Google Ads can't change a keyword's match type in place. Add the keyword with the new match type (add_keywords) and pause the old one (pause, target keyword), in the same call.`,
    );
  }

  if (action === "update_ad") {
    const adId = idOf(c.ad_id, `${label} ad_id`, true);
    const ad = adId.split("~")[1]!;
    const cleared = clearList(c, ["mobile_final_url", "final_url_suffix", "tracking_template", "custom_parameters", "path1", "path2"], label);
    const update: Record<string, unknown> = { resourceName: `${base}/ads/${ad}` };
    const mask: string[] = [];
    const said: string[] = [];
    if (given(c.final_url)) {
      update.finalUrls = [landingUrl(c.final_url, domains, `${label} final_url`)];
      mask.push("finalUrls");
      said.push(`final URL ${(update.finalUrls as string[])[0]}`);
    }
    if (both(c, cleared, "mobile_final_url", label)) {
      update.finalMobileUrls = cleared.has("mobile_final_url") ? [] : [landingUrl(c.mobile_final_url, domains, `${label} mobile_final_url`)];
      mask.push("finalMobileUrls");
      said.push(cleared.has("mobile_final_url") ? "no mobile final URL" : `mobile final URL ${(update.finalMobileUrls as string[])[0]}`);
    }
    const rsa: Record<string, unknown> = {};
    for (const p of ["path1", "path2"] as const) {
      if (!both(c, cleared, p, label)) continue;
      const value = cleared.has(p) ? "" : text(c[p], `${label} ${p}`, ADS_LIMITS.pathChars);
      if (/[\s/]/.test(value)) throw new AdsInputError(`${label}: ${p} is one word or hyphenated words, no spaces or slashes ("malaria-pills").`);
      rsa[p] = value;
      mask.push(`responsiveSearchAd.${p}`);
      said.push(value ? `${p} /${value}` : `no ${p}`);
    }
    if (rsa.path2 && cleared.has("path1")) throw new AdsInputError(`${label}: path2 needs a path1.`);
    if (given(c.headlines)) {
      rsa.headlines = adTexts(c.headlines, "headlines", label);
      mask.push("responsiveSearchAd.headlines");
      said.push(`${(rsa.headlines as unknown[]).length} headlines (the whole list replaced)`);
    }
    if (given(c.descriptions)) {
      rsa.descriptions = adTexts(c.descriptions, "descriptions", label);
      mask.push("responsiveSearchAd.descriptions");
      said.push(`${(rsa.descriptions as unknown[]).length} descriptions (the whole list replaced)`);
    }
    if (Object.keys(rsa).length) update.responsiveSearchAd = rsa;
    said.push(...urlOptions(c, cleared, update, mask, ctx));
    if (!mask.length) throw new AdsInputError(`${label}: name what to change in the ad (final_url, mobile_final_url, path1, path2, headlines, descriptions, final_url_suffix, tracking_template, custom_parameters, or clear).`);
    return { action: act, target: "ad", id: adId, operations: [{ adOperation: { update, updateMask: mask.join(",") } }], summary: `Edit ad ${adId} in place: ${said.join("; ")}` };
  }

  if (action === "set_url_options") {
    const scope = scopeOf(c, label);
    const cleared = clearList(c, ["final_url_suffix", "tracking_template", "custom_parameters"], label);
    const mask: string[] = [];
    if (scope.level === "account") {
      const update: Record<string, unknown> = { resourceName: base };
      const said = urlOptions(c, cleared, update, mask, ctx, false);
      if (!mask.length) throw new AdsInputError(`${label}: name final_url_suffix or tracking_template (or clear).`);
      return { action: act, operations: [{ customerOperation: { update, updateMask: mask.join(",") } }], summary: `Set the whole account's ${said.join("; ")}` };
    }
    const path = scope.level === "campaign" ? "campaigns" : "adGroups";
    const update: Record<string, unknown> = { resourceName: `${base}/${path}/${scope.id}` };
    const said = urlOptions(c, cleared, update, mask, ctx);
    if (!mask.length) throw new AdsInputError(`${label}: name final_url_suffix, tracking_template or custom_parameters (or clear).`);
    const op = scope.level === "campaign" ? "campaignOperation" : "adGroupOperation";
    return {
      action: act,
      ...(scope.level === "campaign" ? { campaignId: scope.id } : { adGroupId: scope.id }),
      operations: [{ [op]: { update, updateMask: mask.join(",") } }],
      summary: `Set ${scopeWords(scope)}'s ${said.join("; ")}`,
    };
  }

  if (action === "set_keyword_url") {
    const id = idOf(c.keyword_id, `${label} keyword_id`, true);
    const cleared = clearList(c, ["final_url"], label);
    if (!both(c, cleared, "final_url", label)) throw new AdsInputError(`${label}: give final_url, or clear: ["final_url"] so the keyword uses its ad's URL.`);
    const url = cleared.has("final_url") ? null : landingUrl(c.final_url, domains, `${label} final_url`);
    return {
      action: act,
      operations: [{ adGroupCriterionOperation: { update: { resourceName: `${base}/adGroupCriteria/${id}`, finalUrls: url ? [url] : [] }, updateMask: "finalUrls" } }],
      summary: url ? `Send keyword ${id}'s clicks to ${url}` : `Send keyword ${id}'s clicks to its ad's final URL again`,
    };
  }

  if (action === "set_ad_group_bid") {
    const id = idOf(c.ad_group_id, `${label} ad_group_id`);
    const bid = money(c.max_cpc, `${label} max_cpc`, ADS_LIMITS.maxCpc);
    return {
      action: act,
      adGroupId: id,
      operations: [{ adGroupOperation: { update: { resourceName: `${base}/adGroups/${id}`, cpcBidMicros: micros(bid) }, updateMask: "cpcBidMicros" } }],
      summary: `Set ad group ${id}'s default bid to $${bid} a click`,
    };
  }

  if (action === "add_sitelinks" || action === "add_callouts" || action === "add_structured_snippet") {
    const scope = scopeOf(c, label);
    const asset = (j: number) => `${base}/assets/-${1000 + ctx.index * 100 + j}`;
    const operations: MutateOperation[] = [];
    let summary: string;
    if (action === "add_sitelinks") {
      const list = Array.isArray(c.sitelinks) ? c.sitelinks : [];
      if (!list.length || list.length > ADS_LIMITS.assetsPerChange) throw new AdsInputError(`${label}: give 1 to ${ADS_LIMITS.assetsPerChange} sitelinks, each { text, final_url, description1?, description2? }.`);
      list.forEach((raw, j) => {
        const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
        const one = `${label} sitelink ${j + 1}`;
        const sitelink: Record<string, string> = { linkText: text(s.text ?? s.link_text, `${one} text`, ADS_LIMITS.sitelinkTextChars) };
        if (given(s.description1) !== given(s.description2)) throw new AdsInputError(`${one}: give both description lines or neither.`);
        if (given(s.description1)) {
          sitelink.description1 = text(s.description1, `${one} description1`, ADS_LIMITS.sitelinkDescriptionChars);
          sitelink.description2 = text(s.description2, `${one} description2`, ADS_LIMITS.sitelinkDescriptionChars);
        }
        operations.push({ assetOperation: { create: { resourceName: asset(j), sitelinkAsset: sitelink, finalUrls: [landingUrl(s.final_url, domains, `${one} final_url`)] } } }, linkCreate(base, scope, asset(j), "SITELINK"));
      });
      summary = `Add ${plural(list.length, "sitelink")} to ${scopeWords(scope)}`;
    } else if (action === "add_callouts") {
      const list = Array.isArray(c.callouts) ? c.callouts : [];
      if (!list.length || list.length > ADS_LIMITS.assetsPerChange) throw new AdsInputError(`${label}: give 1 to ${ADS_LIMITS.assetsPerChange} callouts.`);
      list.forEach((raw, j) => {
        const calloutText = text(raw && typeof raw === "object" ? (raw as Record<string, unknown>).text : raw, `${label} callout ${j + 1}`, ADS_LIMITS.calloutChars);
        operations.push({ assetOperation: { create: { resourceName: asset(j), calloutAsset: { calloutText } } } }, linkCreate(base, scope, asset(j), "CALLOUT"));
      });
      summary = `Add ${plural(list.length, "callout")} to ${scopeWords(scope)}`;
    } else {
      const header = SNIPPET_HEADERS.find((h) => h.toLowerCase() === String(c.header ?? "").trim().toLowerCase());
      if (!header) throw new AdsInputError(`${label}: header is one of Google's: ${SNIPPET_HEADERS.join(", ")}.`);
      const values = Array.isArray(c.values) ? c.values : [];
      if (values.length < ADS_LIMITS.minSnippetValues || values.length > ADS_LIMITS.maxSnippetValues) {
        throw new AdsInputError(`${label}: give ${ADS_LIMITS.minSnippetValues} to ${ADS_LIMITS.maxSnippetValues} values.`);
      }
      const checked = values.map((v, j) => text(v, `${label} value ${j + 1}`, ADS_LIMITS.snippetValueChars));
      operations.push({ assetOperation: { create: { resourceName: asset(0), structuredSnippetAsset: { header, values: checked } } } }, linkCreate(base, scope, asset(0), "STRUCTURED_SNIPPET"));
      summary = `Add a structured snippet "${header}" (${checked.length} values) to ${scopeWords(scope)}`;
    }
    return { action: act, ...(scope.level === "campaign" ? { campaignId: scope.id } : scope.level === "ad_group" ? { adGroupId: scope.id } : {}), operations, summary };
  }

  if (action === "pause_asset_link" || action === "enable_asset_link" || action === "unlink_asset") {
    const scope = scopeOf(c, label);
    const assetId = idOf(c.asset_id, `${label} asset_id`);
    const fieldType = String(c.field_type ?? "").trim().toUpperCase();
    if (!/^[A-Z][A-Z_]{2,40}$/.test(fieldType)) throw new AdsInputError(`${label}: field_type is how the asset is used there (SITELINK, CALLOUT, STRUCTURED_SNIPPET…), from google_ads_report assets.`);
    const resource = linkResource(base, scope, assetId, fieldType);
    const opKind = LINK_OP[scope.level];
    const where = `${typeWords(fieldType)} ${assetId} in ${scopeWords(scope)}`;
    const operations: MutateOperation[] =
      action === "unlink_asset"
        ? [{ [opKind]: { remove: resource } }]
        : [{ [opKind]: { update: { resourceName: resource, status: action === "pause_asset_link" ? "PAUSED" : "ENABLED" }, updateMask: "status" } }];
    const summary = action === "unlink_asset" ? `Take ${where} off (the asset itself stays)` : `${action === "pause_asset_link" ? "Pause" : "Turn on"} ${where}`;
    return { action: act, ...(scope.level === "campaign" ? { campaignId: scope.id } : scope.level === "ad_group" ? { adGroupId: scope.id } : {}), operations, summary };
  }

  if (action === "target_locations" || action === "exclude_locations" || action === "remove_locations") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    const locations = locationList(c.locations, label);
    const ids = locations.join(", ");
    if (action === "remove_locations") {
      return { action: act, campaignId, locations, needsAccount: true, operations: [], summary: `Take ${plural(locations.length, "location")} off campaign ${campaignId} (${ids})` };
    }
    const negative = action === "exclude_locations";
    return {
      action: act,
      campaignId,
      locations,
      operations: locations.map((id) => ({
        campaignCriterionOperation: { create: { campaign: `${base}/campaigns/${campaignId}`, ...(negative ? { negative: true } : {}), location: { geoTargetConstant: `geoTargetConstants/${id}` } } },
      })),
      summary: `${negative ? "Exclude" : "Target"} ${plural(locations.length, "location")} in campaign ${campaignId} (${ids})`,
    };
  }

  if (action === "add_ad_schedule") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    const slots = Array.isArray(c.slots) ? c.slots : [];
    if (!slots.length || slots.length > ADS_LIMITS.scheduleSlotsPerChange) throw new AdsInputError(`${label}: give 1 to ${ADS_LIMITS.scheduleSlotsPerChange} slots, each { days, start, end, bid_adjustment? }.`);
    const operations: MutateOperation[] = [];
    const words: string[] = [];
    slots.forEach((raw, j) => {
      const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      const one = `${label} slot ${j + 1}`;
      const days = daysOf(s.days ?? s.day, one);
      const start = clockOf(s.start, one, false);
      const end = clockOf(s.end, one, true);
      if (end.minutes <= start.minutes) throw new AdsInputError(`${one}: the end comes after the start.`);
      const bid = given(s.bid_adjustment) ? bidModifier(s.bid_adjustment, one, false) : null;
      for (const day of days) {
        operations.push({
          campaignCriterionOperation: {
            create: {
              campaign: `${base}/campaigns/${campaignId}`,
              adSchedule: { dayOfWeek: day, startHour: start.hour, startMinute: start.minute, endHour: end.hour, endMinute: end.minute },
              ...(bid ? { bidModifier: bid.modifier } : {}),
            },
          },
        });
      }
      words.push(`${days.length === 7 ? "every day" : days.map((d) => d.slice(0, 3).toLowerCase()).join("/")} ${String(s.start)}-${String(s.end)}${bid ? ` ${percentWords(bid.percent)}` : ""}`);
    });
    return { action: act, campaignId, operations, summary: `Show campaign ${campaignId}'s ads ${words.join(", ")} (an ad schedule: outside its hours the ads don't show)` };
  }

  if (action === "remove_ad_schedule") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    const list = Array.isArray(c.criterion_ids) ? c.criterion_ids : given(c.criterion_ids) ? [c.criterion_ids] : [];
    if (!list.length || list.length > ADS_LIMITS.locationsPerChange) throw new AdsInputError(`${label}: give the schedule slots' criterion_ids (from google_ads_report settings).`);
    const ids = list.map((v, j) => idOf(v, `${label} criterion_ids ${j + 1}`));
    return {
      action: act,
      campaignId,
      operations: ids.map((id) => ({ campaignCriterionOperation: { remove: criterionResource(base, campaignId, id) } })),
      summary: `Take ${plural(ids.length, "ad schedule slot")} off campaign ${campaignId}`,
    };
  }

  if (action === "set_bid_adjustment" || action === "set_device_bid") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    let criterionId: string;
    let what: string;
    if (action === "set_device_bid") {
      const device = DEVICES[String(c.device ?? "").trim().toLowerCase()];
      if (!device) throw new AdsInputError(`${label}: device is ${Object.keys(DEVICES).join(", ")}.`);
      criterionId = device.id;
      what = device.words;
    } else {
      criterionId = idOf(c.criterion_id, `${label} criterion_id`);
      what = `criterion ${criterionId}`;
    }
    const bid = bidModifier(c.bid_adjustment, label, DEVICE_IDS.has(criterionId));
    return {
      action: act,
      campaignId,
      operations: [{ campaignCriterionOperation: { update: { resourceName: criterionResource(base, campaignId, criterionId), bidModifier: bid.modifier }, updateMask: "bidModifier" } }],
      summary: `Set campaign ${campaignId}'s bid adjustment for ${what} to ${percentWords(bid.percent)}`,
    };
  }

  if (action === "set_bidding") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    const strategy = String(c.strategy ?? "").trim().toLowerCase();
    if (!(BIDDING_STRATEGIES as readonly string[]).includes(strategy)) throw new AdsInputError(`${label}: strategy is ${BIDDING_STRATEGIES.join(", ")}.`);
    const cpa = given(c.target_cpa) ? money(c.target_cpa, `${label} target_cpa`, ADS_LIMITS.maxTargetCpa) : null;
    const roasPercent = given(c.target_roas) ? Number(String(c.target_roas).replace(/[%\s]/g, "")) : null;
    if (roasPercent !== null && (!Number.isFinite(roasPercent) || roasPercent < ADS_LIMITS.minTargetRoasPercent || roasPercent > ADS_LIMITS.maxTargetRoasPercent)) {
      throw new AdsInputError(`${label}: target_roas is a percent (350 = $3.50 of conversion value for each $1 spent).`);
    }
    const maxCpc = given(c.max_cpc) ? money(c.max_cpc, `${label} max_cpc`, ADS_LIMITS.maxCpc) : null;
    const extra = (name: string, v: unknown, allowed: string[]) => {
      if (v !== null && !allowed.includes(strategy)) throw new AdsInputError(`${label}: ${name} doesn't go with ${strategy}.`);
    };
    extra("max_cpc", maxCpc, ["maximize_clicks"]);
    extra("target_cpa", cpa, ["maximize_conversions", "target_cpa"]);
    extra("target_roas", roasPercent, ["maximize_conversion_value", "target_roas"]);
    // An empty bidding message can't be named whole in Google's update mask, so each names its one field (validated).
    let fields: Record<string, unknown>;
    let mask: string;
    let words: string;
    if (strategy === "manual_cpc") {
      [fields, mask, words] = [{ manualCpc: { enhancedCpcEnabled: false } }, "manualCpc.enhancedCpcEnabled", "Manual CPC (bids set per ad group or keyword)"];
    } else if (strategy === "maximize_clicks") {
      [fields, mask, words] = [{ targetSpend: maxCpc ? { cpcBidCeilingMicros: micros(maxCpc) } : {} }, "targetSpend.cpcBidCeilingMicros", `Maximize clicks${maxCpc ? ` with a $${maxCpc} ceiling per click` : ""}`];
    } else if (strategy === "maximize_conversions" || strategy === "target_cpa") {
      // Google folded Target CPA into Maximize conversions with a target (a standalone Target CPA is refused for Search).
      if (strategy === "target_cpa" && cpa === null) throw new AdsInputError(`${label}: target_cpa needs the target, in the account's currency.`);
      [fields, mask, words] = [{ maximizeConversions: cpa ? { targetCpaMicros: micros(cpa) } : {} }, "maximizeConversions.targetCpaMicros", `Maximize conversions${cpa ? ` with a $${cpa} target cost per conversion` : ""}`];
    } else {
      if (strategy === "target_roas" && roasPercent === null) throw new AdsInputError(`${label}: target_roas needs the target, as a percent.`);
      const roas = roasPercent === null ? null : Math.round(roasPercent * 100) / 10_000;
      [fields, mask, words] = [{ maximizeConversionValue: roas ? { targetRoas: roas } : {} }, "maximizeConversionValue.targetRoas", `Maximize conversion value${roasPercent ? ` with a ${roasPercent}% target return on ad spend` : ""}`];
    }
    return { action: act, campaignId, operations: [campaignUpdate(base, campaignId, fields, [mask])], summary: `Switch campaign ${campaignId}'s bidding to ${words}` };
  }

  if (action === "set_networks") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    const settings: Record<string, boolean> = {};
    const mask: string[] = [];
    const words: string[] = [];
    for (const [input, field, name] of [
      ["search_partners", "targetSearchNetwork", "search partners"],
      ["display_expansion", "targetContentNetwork", "display expansion"],
    ] as const) {
      if (!given(c[input])) continue;
      if (typeof c[input] !== "boolean") throw new AdsInputError(`${label}: ${input} is true or false.`);
      settings[field] = c[input] as boolean;
      mask.push(`networkSettings.${field}`);
      words.push(`${name} ${c[input] ? "on" : "off"}`);
    }
    if (!mask.length) throw new AdsInputError(`${label}: give search_partners and/or display_expansion (true or false).`);
    return { action: act, campaignId, operations: [campaignUpdate(base, campaignId, { networkSettings: settings }, mask)], summary: `Set campaign ${campaignId}'s networks: ${words.join(", ")}` };
  }

  if (action === "set_dates") {
    const campaignId = idOf(c.campaign_id, `${label} campaign_id`);
    const cleared = clearList(c, ["end_date"], label);
    const fields: Record<string, unknown> = {};
    const mask: string[] = [];
    const words: string[] = [];
    if (given(c.start_date)) {
      fields.startDateTime = dateOf(c.start_date, `${label} start_date`, false);
      mask.push("startDateTime");
      words.push(`starts ${String(c.start_date)}`);
    }
    if (both(c, cleared, "end_date", label)) {
      fields.endDateTime = cleared.has("end_date") ? NO_END_DATE : dateOf(c.end_date, `${label} end_date`, true);
      mask.push("endDateTime");
      words.push(cleared.has("end_date") ? "no end date" : `ends ${String(c.end_date)}`);
    }
    if (!mask.length) throw new AdsInputError(`${label}: give start_date and/or end_date (YYYY-MM-DD), or clear: ["end_date"].`);
    if (typeof fields.startDateTime === "string" && typeof fields.endDateTime === "string" && fields.endDateTime < fields.startDateTime) {
      throw new AdsInputError(`${label}: the end date comes after the start date.`);
    }
    return { action: act, campaignId, operations: [campaignUpdate(base, campaignId, fields, mask)], summary: `Set campaign ${campaignId}'s dates: ${words.join(", ")}` };
  }

  throw new AdsInputError(`${label}: unknown action ${action}.`);
}

/**
 * Taking locations off a campaign, against what it targets now (pure: the
 * caller reads the account). Never the last place it targets: with none left,
 * a campaign shows everywhere. Places it neither targets nor excludes are
 * skipped. `added`: places this same call targets.
 */
export function locationRemovals(
  base: string,
  campaignId: string,
  remove: string[],
  current: Array<{ id: string; negative: boolean }>,
  added: string[] = [],
): { operations: MutateOperation[]; missing: string[] } {
  const known = new Set(current.map((r) => r.id));
  const missing = remove.filter((id) => !known.has(id));
  const taking = remove.filter((id) => known.has(id));
  const targeted = current.filter((r) => !r.negative).map((r) => r.id);
  const left = new Set([...targeted.filter((id) => !taking.includes(id)), ...added]);
  if (targeted.length && !left.size) {
    throw new AdsInputError(
      `that would take off the last place campaign ${campaignId} targets, so it would show everywhere. Target the new place first (target_locations, in the same call), or pause the campaign.`,
    );
  }
  return { operations: taking.map((id) => ({ campaignCriterionOperation: { remove: criterionResource(base, campaignId, id) } })), missing };
}
