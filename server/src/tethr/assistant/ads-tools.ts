import { getIntegrations } from "../integrations.js";
import { GOOGLE_ADS_TOOLS } from "../native-connectors.js";
import { BIDDING_STRATEGIES, DEVICES, SNIPPET_HEADERS } from "../tools/google-ads-edits.js";
import {
  AdsInputError,
  adsSubjects,
  buildBudget,
  buildCreateCampaign,
  companyDomains,
  DEMOGRAPHICS,
  mergeUpdates,
  parseBudget,
  parseCampaign,
  parseChanges,
  ADS_LIMITS,
} from "../tools/google-ads-ops.js";
import { checkSelect, formatPlaces, formatQueryRows } from "../tools/google-ads-views.js";
import { AdsApiError, adsBackend, campaignState, resolveAccountChanges } from "../tools/google-ads-write.js";
import type { McpToolDef, TethrToolContext, TethrToolResult } from "./tethr-tools.js";

// Google Ads as tethr tools (connector "Google Ads" in Integrations, not
// "Tethr tools"). The approval gate has already decided by the time these run:
// changes under Google Ads on Automatic (spending under its own setting and
// cap), reads (ads_query, ads_find_location) under any mode but Off. These
// build and send the change, or read, and say what happened in a few words.

export const ADS_TOOL_SET = new Set<string>(GOOGLE_ADS_TOOLS);

const PLACES_PER_CALL = 10;

/** A headline or description: its text, or { text, pin } to pin it to a position. */
const adTextSchema = {
  anyOf: [{ type: "string" }, { type: "object", properties: { text: { type: "string" }, pin: { type: "number" } }, required: ["text"] }],
};

const keywordSchema = {
  type: "array",
  items: {
    type: "object",
    properties: { text: { type: "string" }, match: { type: "string", enum: ["exact", "phrase", "broad"] } },
    required: ["text"],
  },
};

export const ADS_TOOL_DEFS: McpToolDef[] = [
  {
    name: "ads_create_campaign",
    description: `Build a Google Ads Search campaign in one go: its daily budget, the campaign, one ad group with its keywords, negative keywords, and one responsive search ad. It's created PAUSED; turning it on (ads_change, enable the campaign) is spending, which follows Google Ads' Spending setting (an admin's yes unless it's automatic within the approved budget). Load the paid-ads playbook first. For a small budget or a first test: one campaign, one tight ad group of high-intent exact or phrase keywords. The ad points at the company's own website. ${ADS_LIMITS.minHeadlines}-${ADS_LIMITS.maxHeadlines} headlines of up to ${ADS_LIMITS.headlineChars} characters, ${ADS_LIMITS.minDescriptions}-${ADS_LIMITS.maxDescriptions} descriptions of up to ${ADS_LIMITS.descriptionChars}. No claims that a medicine cures or prevents something: those wait for a person.`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        daily_budget: { type: "number", description: "In the account's currency, per day." },
        final_url: { type: "string", description: "The landing page, https, on the company's website." },
        keywords: { ...keywordSchema, description: "1-50 keywords; match defaults to phrase." },
        negatives: { ...keywordSchema, description: "Negative keywords for the campaign (optional)." },
        headlines: { type: "array", items: { type: "string" } },
        descriptions: { type: "array", items: { type: "string" } },
        max_cpc: { type: "number", description: "Optional ceiling per click (Maximize clicks)." },
        countries: { type: "array", items: { type: "string", enum: ["US", "CA", "GB", "AU", "NZ", "IE"] }, description: "Default US." },
      },
      required: ["name", "daily_budget", "final_url", "keywords", "headlines", "descriptions"],
    },
  },
  {
    name: "ads_change",
    description: [
      "Change a Google Ads account, up to 20 changes in one call (one atomic batch: all or nothing). Read the account first: google_ads_report \"structure\" (ids), \"ads\" (every ad's URLs and copy), \"settings\" (account and campaign settings), \"assets\" (sitelinks, callouts, snippets), \"demographics\"; ads_query for anything else. Keywords and ads are named adGroupId~id. You can do all of this yourself: never hand a person a checklist for something listed here.",
      "Actions:",
      "- pause / enable (target campaign, ad_group, keyword or ad, with its id); rename (campaign or ad_group, name).",
      "- add_keywords (ad_group_id, keywords), add_negatives (campaign_id, keywords), add_ad (ad_group_id, final_url, headlines, descriptions), add_ad_group (campaign_id, name, keywords).",
      "- update_ad (ad_id): edits the ad in place, keeping its history (Google reviews it again): final_url, mobile_final_url, path1, path2, headlines (3-15, each a string or { text, pin 1-3 }), descriptions (2-4, pin 1-2), final_url_suffix, tracking_template, custom_parameters. headlines and descriptions each replace the ad's whole list, so send every one you keep. clear: [\"mobile_final_url\", \"final_url_suffix\", …] takes a field off.",
      "- set_url_options (level account, campaign or ad_group, with id): final_url_suffix (e.g. \"utm_source=google&utm_medium=cpc\"), tracking_template (must contain {lpurl}; starts with {lpurl} or stays on the company's site), custom_parameters ({ key, value }, not for the account); clear to take one off. The nearest level wins: ad, then ad group, then campaign, then account.",
      "- set_keyword_url (keyword_id, final_url, or clear [\"final_url\"]); set_keyword_bid (keyword_id, max_cpc); set_ad_group_bid (ad_group_id, max_cpc: the ad group's default bid). A match type can't change in place: add the keyword with the new match type and pause the old one.",
      "- add_sitelinks (sitelinks: { text up to 25, final_url, description1 + description2 up to 35 }), add_callouts (callouts, up to 25 characters each), add_structured_snippet (header, 3-10 values up to 25): at level account, campaign or ad_group. pause_asset_link / enable_asset_link / unlink_asset (level, id, asset_id, field_type from report \"assets\") act on the link; the asset itself stays.",
      "- target_locations / exclude_locations / remove_locations (campaign_id, locations: ids from ads_find_location, or a country code). remove_locations never takes off the last place a campaign targets (it would show everywhere): target the new place in the same call.",
      "- add_ad_schedule (campaign_id, slots: { days: monday… or weekdays / weekend / every_day, start \"09:00\", end \"17:30\" (minutes 00, 15, 30, 45), bid_adjustment }), remove_ad_schedule (campaign_id, criterion_ids). With a schedule, ads show only in its hours.",
      "- set_bid_adjustment (campaign_id, criterion_id of a location or schedule slot, bid_adjustment percent -90 to 900); set_device_bid (campaign_id, device mobile, desktop or tablet, bid_adjustment -100 to 900; -100 never shows there).",
      "- set_bidding (campaign_id, strategy manual_cpc, maximize_clicks (max_cpc ceiling), maximize_conversions (target_cpa), target_cpa, maximize_conversion_value (target_roas percent: 350 = $3.50 per $1), target_roas).",
      "- set_networks (campaign_id, search_partners, display_expansion: true or false); set_dates (campaign_id, start_date before it starts, end_date YYYY-MM-DD, or clear [\"end_date\"]).",
      "- exclude_demographics / include_demographics (campaign_id for every ad group in it, or ad_group_id; ages, genders, household_income). A new ad group starts with everyone included.",
      "Every URL an ad sends people to is https on the company's own website (a subdomain like www. counts). Nothing is ever deleted: pause it instead. Turning a campaign on is spending, which follows the Spending setting; nothing else here changes a budget. Never undo a change a person made in Google Ads.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: [
                  "pause",
                  "enable",
                  "add_keywords",
                  "add_negatives",
                  "add_ad",
                  "add_ad_group",
                  "set_keyword_bid",
                  "rename",
                  "exclude_demographics",
                  "include_demographics",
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
                ],
              },
              target: { type: "string", enum: ["campaign", "ad_group", "keyword", "ad"] },
              level: { type: "string", enum: ["account", "campaign", "ad_group"], description: "set_url_options and assets: which part of the account (with id for a campaign or ad group)." },
              id: { type: "string" },
              campaign_id: { type: "string" },
              ad_group_id: { type: "string" },
              keyword_id: { type: "string", description: "adGroupId~criterionId" },
              ad_id: { type: "string", description: "update_ad: adGroupId~adId" },
              keywords: keywordSchema,
              final_url: { type: "string" },
              mobile_final_url: { type: "string" },
              path1: { type: "string" },
              path2: { type: "string" },
              headlines: { type: "array", items: adTextSchema },
              descriptions: { type: "array", items: adTextSchema },
              final_url_suffix: { type: "string" },
              tracking_template: { type: "string" },
              custom_parameters: { type: "array", items: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } }, required: ["key", "value"] } },
              clear: { type: "array", items: { type: "string" }, description: "Fields to take off (final_url_suffix, tracking_template, custom_parameters, mobile_final_url, path1, path2, final_url, end_date)." },
              max_cpc: { type: "number" },
              name: { type: "string" },
              sitelinks: {
                type: "array",
                items: { type: "object", properties: { text: { type: "string" }, final_url: { type: "string" }, description1: { type: "string" }, description2: { type: "string" } }, required: ["text", "final_url"] },
              },
              callouts: { type: "array", items: { type: "string" } },
              header: { type: "string", enum: SNIPPET_HEADERS },
              values: { type: "array", items: { type: "string" } },
              asset_id: { type: "string" },
              field_type: { type: "string", description: "SITELINK, CALLOUT, STRUCTURED_SNIPPET…, from report \"assets\"." },
              locations: { type: "array", items: { type: "string" }, description: "Geo target ids from ads_find_location, or country codes." },
              slots: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    days: { type: "array", items: { type: "string" } },
                    start: { type: "string" },
                    end: { type: "string" },
                    bid_adjustment: { type: "number" },
                  },
                  required: ["days", "start", "end"],
                },
              },
              criterion_ids: { type: "array", items: { type: "string" } },
              criterion_id: { type: "string" },
              bid_adjustment: { type: "number", description: "A percent: -20 is 20% lower, 15 is 15% higher." },
              device: { type: "string", enum: Object.keys(DEVICES) },
              strategy: { type: "string", enum: [...BIDDING_STRATEGIES] },
              target_cpa: { type: "number" },
              target_roas: { type: "number", description: "A percent: 350 means $3.50 of conversion value for each $1 spent." },
              search_partners: { type: "boolean" },
              display_expansion: { type: "boolean" },
              start_date: { type: "string" },
              end_date: { type: "string" },
              ages: { type: "array", items: { type: "string", enum: Object.keys(DEMOGRAPHICS.age.values) }, description: "Demographics: age groups." },
              genders: { type: "array", items: { type: "string", enum: Object.keys(DEMOGRAPHICS.gender.values) }, description: "Demographics: genders." },
              household_income: {
                type: "array",
                items: { type: "string", enum: Object.keys(DEMOGRAPHICS.income.values) },
                description: "Demographics: household income groups (top_10 = top 10%, lower_50 = lower 50%). US and a few other countries only.",
              },
            },
            required: ["action"],
          },
        },
      },
      required: ["changes"],
    },
  },
  {
    name: "ads_set_budget",
    description:
      "Set a Google Ads campaign's daily budget. Lowering it is a plain change; raising a live campaign's budget is spending, which follows the Spending setting (an admin's yes unless it's automatic within the approved budget). Say why in your reply.",
    inputSchema: {
      type: "object",
      properties: { campaign_id: { type: "string" }, daily_budget: { type: "number", description: "New daily budget, in the account's currency." } },
      required: ["campaign_id", "daily_budget"],
    },
  },
  {
    name: "ads_query",
    description:
      "Read anything in the Google Ads account with one GAQL SELECT (googleAds:search; it can't change anything). For what google_ads_report's views don't show: e.g. SELECT campaign.id, campaign.name, campaign_criterion.criterion_id, campaign_criterion.type FROM campaign_criterion WHERE campaign.status != 'REMOVED'. A field you filter on in WHERE must also be in SELECT when Google says so. Up to 200 rows; add WHERE or LIMIT to narrow. Money fields are micros (millionths).",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "One GAQL SELECT … FROM … [WHERE …] [ORDER BY …] [LIMIT n]." } },
      required: ["query"],
    },
  },
  {
    name: "ads_find_location",
    description:
      "Look up places by name for Google Ads location targeting (read only): each name's best matches with their geo target id, full name, type (city, state, DMA region…) and reach. Use the id with ads_change target_locations or exclude_locations.",
    inputSchema: {
      type: "object",
      properties: {
        names: { type: "array", items: { type: "string" }, description: `Up to ${PLACES_PER_CALL} place names ("Austin, Texas", "Ontario").` },
        country: { type: "string", description: "Two-letter country code to look in (e.g. US). Optional." },
      },
      required: ["names"],
    },
  },
];

const idOf = (resource: string | undefined) => resource?.split("/").pop() ?? "?";
const money = (n: number) => `$${n.toFixed(n % 1 ? 2 : 0)}`;
const lowerFirst = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
/** How many changes the feed's line names before it says "and N more". */
const CHANGES_NAMED = 3;

export async function runAdsTool(name: string, args: Record<string, unknown>, ctx: TethrToolContext): Promise<TethrToolResult> {
  const backend = adsBackend();
  if (!backend.configured()) {
    return { text: 'Google Ads isn\'t set up in Tethr (the GOOGLE_ADS_* settings are missing). Call need_connection with connector "Google Ads".', isError: true };
  }
  if (!ctx.companyId) return { text: `${name} isn't available here.`, isError: true };
  const domains = companyDomains(getIntegrations(ctx.companyId).internalAddresses);
  const customer = backend.customerId();
  try {
    if (name === "ads_create_campaign") {
      const spec = parseCampaign(args, domains);
      const made = await backend.mutate(buildCreateCampaign(customer, spec));
      const campaign = idOf(made.find((r) => r.includes("/campaigns/")));
      const adGroup = idOf(made.find((r) => r.includes("/adGroups/")));
      return {
        text: `Created campaign "${spec.name}" (id ${campaign}), paused, with a ${money(spec.dailyBudget)}/day budget: ad group ${adGroup} with ${spec.keywords.length} keywords, ${spec.negatives.length} negatives and one ad pointing at ${spec.finalUrl}. Google reviews new ads before they show. It spends nothing until it's turned on (ads_change, enable campaign ${campaign}).`,
        meta: { campaignId: campaign, adGroupId: adGroup },
        change: {
          summary: `created the campaign "${spec.name}" (id ${campaign}), paused, with a ${money(spec.dailyBudget)} a day budget`,
          subject: `campaign:${campaign}`,
          to: `${money(spec.dailyBudget)} a day, paused`,
        },
      };
    }
    if (name === "ads_query") {
      const gaql = checkSelect(args.query);
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await backend.search(gaql);
      } catch (err) {
        // Google's own words say what to fix in the query ("… must be present in SELECT clause").
        const said = (err instanceof Error ? err.message : String(err)).replace(/^google ads query failed: (\d+ )?/, "");
        return { text: `ads_query: Google Ads couldn't run that query: ${said}`, isError: true };
      }
      return { text: formatQueryRows(rows, { keepResourceNames: /resource_name/i.test(gaql) }), meta: { rows: rows.length } };
    }
    if (name === "ads_find_location") {
      const names = (Array.isArray(args.names) ? args.names : [args.names]).map((n) => (typeof n === "string" ? n.replace(/\s+/g, " ").trim() : "")).filter(Boolean);
      if (!names.length || names.length > PLACES_PER_CALL) throw new AdsInputError(`give 1 to ${PLACES_PER_CALL} place names.`);
      if (names.some((n) => n.length > 100)) throw new AdsInputError("a place name is at most 100 characters.");
      const country = typeof args.country === "string" && /^[A-Za-z]{2}$/.test(args.country.trim()) ? args.country.trim().toUpperCase() : undefined;
      if (!backend.suggestPlaces) return { text: "ads_find_location isn't available here.", isError: true };
      const found = await backend.suggestPlaces(names, country);
      return { text: formatPlaces(found), meta: { places: found.length } };
    }
    if (name === "ads_change") {
      const changes = await resolveAccountChanges(customer, parseChanges(customer, args.changes, domains));
      // One resource changed by several changes (a campaign's networks and its URL suffix) goes to Google once.
      const operations = mergeUpdates(changes.flatMap((c) => c.operations));
      const lines = changes.map((c) => `- ${c.summary}`).join("\n");
      if (!operations.length) return { text: `Nothing needed changing in Google Ads:\n${lines}`, meta: { changes: 0 } };
      await backend.mutate(operations);
      const reviewed = changes.some((c) => c.action === "update_ad") ? "\nGoogle reviews an edited ad again before it shows; check its review status with google_ads_report \"ads\"." : "";
      const newGroups = (changes.some((c) => c.action === "exclude_demographics" && c.campaignId) ? "\nA new ad group starts with everyone included: exclude there too if it should match." : "") + reviewed;
      const named = changes.slice(0, CHANGES_NAMED).map((c) => lowerFirst(c.summary));
      const subjects = adsSubjects(name, args);
      return {
        text: `Done in Google Ads:\n${lines}${newGroups}`,
        meta: { changes: changes.length },
        change: {
          summary: `${named.join("; ")}${changes.length > CHANGES_NAMED ? `; and ${changes.length - CHANGES_NAMED} more` : ""} in Google Ads`,
          subject: subjects[0],
          subjects,
        },
      };
    }
    if (name === "ads_set_budget") {
      const { campaignId, dailyBudget } = parseBudget(args);
      const state = await campaignState(campaignId);
      if (!state) return { text: `ads_set_budget: there's no campaign ${campaignId} in this account.`, isError: true };
      await backend.mutate(buildBudget(state.budget, dailyBudget));
      return {
        text: `Set "${state.name}"'s budget from ${money(state.dailyAmount)} to ${money(dailyBudget)} a day${state.shared ? " (a shared budget: every campaign on it changes too)" : ""}.`,
        meta: { campaignId, from: state.dailyAmount, to: dailyBudget },
        change: {
          summary: `set "${state.name}"'s daily budget from ${money(state.dailyAmount)} to ${money(dailyBudget)} in Google Ads`,
          subject: `campaign:${campaignId}`,
          subjects: [`campaign:${campaignId}`],
          from: `${money(state.dailyAmount)} a day`,
          to: `${money(dailyBudget)} a day`,
        },
      };
    }
    return { text: `There's no Google Ads tool called ${name}.`, isError: true };
  } catch (err) {
    if (err instanceof AdsInputError) return { text: `${name}: ${err.message}`, isError: true };
    if (err instanceof AdsApiError) return { text: `${name}: Google Ads said no, so nothing changed: ${err.message}`, isError: true };
    throw err;
  }
}
