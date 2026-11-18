import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { classify, decide } from "../tethr/assistant/policy.ts";
import { runAdsTool } from "../tethr/assistant/ads-tools.ts";
import { denyRulesFor, getIntegrations, updateIntegrations } from "../tethr/integrations.ts";
import { agentDenyRules } from "../tethr/team-spec.ts";
import { locationRemovals } from "../tethr/tools/google-ads-edits.ts";
import { adsSubjects, AdsInputError, mergeUpdates, parseChanges, type MutateOperation } from "../tethr/tools/google-ads-ops.ts";
import { checkSelect, formatAds, formatAssets, formatPlaces, formatQueryRows, formatSettings } from "../tethr/tools/google-ads-views.ts";
import { googleAdsAdapter, setAdsBackendForTests, type AdsBackend } from "../tethr/tools/google-ads-write.ts";

// Mark, 2026-11-17: "there is a bug on our ads, they have to have www. in the url
// or else our redirect for google auth is breaking please fix all campaigns url".
// The ads agent couldn't edit an ad's final URL in place, couldn't read it, and
// handed him a checklist. "the agent cant be held back with an inability to have
// full control over the ads where it can".

const DOMAINS = ["travelwithwandr.com"];
const parse = (changes: unknown[]) => parseChanges("123", changes, DOMAINS);
const one = (change: Record<string, unknown>) => parse([change])[0]!;
const CTX = { workspaceDir: "/w", readableRoots: ["/w"], internalAddresses: DOMAINS };

describe("ads edited in place", () => {
  it("edits an ad's final URL in place (the www. fix), keeping the ad", () => {
    const change = one({ action: "update_ad", ad_id: "555~777", final_url: "https://www.travelwithwandr.com/malaria" });
    expect(change.operations).toEqual([
      { adOperation: { update: { resourceName: "customers/123/ads/777", finalUrls: ["https://www.travelwithwandr.com/malaria"] }, updateMask: "finalUrls" } },
    ]);
    expect(change.summary).toBe("Edit ad 555~777 in place: final URL https://www.travelwithwandr.com/malaria");
    // Every other field sent blank changes nothing: taking something off is said with clear.
    const blank = one({ action: "update_ad", ad_id: "555~777", final_url: "https://www.travelwithwandr.com/malaria", headlines: [], descriptions: null, custom_parameters: [], path1: "", tracking_template: null });
    expect(blank.operations).toEqual(change.operations);
  });

  it("replaces headlines and descriptions with pins, and sets paths and URL options", () => {
    const change = one({
      action: "update_ad",
      ad_id: "555~777",
      mobile_final_url: "https://m.travelwithwandr.com/",
      path1: "malaria",
      path2: "online",
      headlines: [{ text: "Order Malarone", pin: 1 }, { text: "100% Online", pin: "HEADLINE_2" }, "Malaria Prevention"],
      descriptions: [{ text: "Every order includes physician review.", pin: 1 }, "Fast processing and free shipping."],
      final_url_suffix: "?utm_source=google&utm_medium=cpc",
      tracking_template: "{lpurl}?src=ads",
      custom_parameters: { promo: "spring" },
    });
    const op = change.operations[0]!.adOperation as { update: Record<string, unknown>; updateMask: string };
    expect(op.update).toEqual({
      resourceName: "customers/123/ads/777",
      finalMobileUrls: ["https://m.travelwithwandr.com/"],
      responsiveSearchAd: {
        path1: "malaria",
        path2: "online",
        headlines: [{ text: "Order Malarone", pinnedField: "HEADLINE_1" }, { text: "100% Online", pinnedField: "HEADLINE_2" }, { text: "Malaria Prevention" }],
        descriptions: [{ text: "Every order includes physician review.", pinnedField: "DESCRIPTION_1" }, { text: "Fast processing and free shipping." }],
      },
      finalUrlSuffix: "utm_source=google&utm_medium=cpc",
      trackingUrlTemplate: "{lpurl}?src=ads",
      urlCustomParameters: [{ key: "promo", value: "spring" }],
    });
    expect(op.updateMask).toBe(
      "finalMobileUrls,responsiveSearchAd.path1,responsiveSearchAd.path2,responsiveSearchAd.headlines,responsiveSearchAd.descriptions,finalUrlSuffix,trackingUrlTemplate,urlCustomParameters",
    );
    expect(change.summary).toContain("3 headlines (the whole list replaced)");
    // A field sent as null is left as it is; clear takes it off.
    const cleared = one({ action: "update_ad", ad_id: "555~777", path1: null, clear: ["final_url_suffix", "mobile_final_url"] });
    expect(cleared.operations[0]).toEqual({ adOperation: { update: { resourceName: "customers/123/ads/777", finalMobileUrls: [], finalUrlSuffix: "" }, updateMask: "finalMobileUrls,finalUrlSuffix" } });
  });

  it("refuses an off-site or plain-http URL, copy over Google's limits, and an edit that changes nothing", () => {
    expect(() => one({ action: "update_ad", ad_id: "555~777", final_url: "https://travelwithwandr.evil.com/" })).toThrow(/own website/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", final_url: "http://www.travelwithwandr.com/" })).toThrow(/https/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", headlines: ["x".repeat(31), "b", "c"] })).toThrow(/31 characters; Google allows 30/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", headlines: ["a", "b"] })).toThrow(/3 to 15 headlines \(they replace the ad's whole list\)/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", descriptions: [{ text: "a", pin: 3 }, "b"] })).toThrow(/pinned to position 1 or 2/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", path1: "two words" })).toThrow(/no spaces/);
    expect(() => one({ action: "update_ad", ad_id: "777", final_url: "https://www.travelwithwandr.com/" })).toThrow(/adGroupId~id/);
    expect(() => one({ action: "update_ad", ad_id: "555~777" })).toThrow(/name what to change/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", final_url_suffix: "a=1", clear: ["final_url_suffix"] })).toThrow(/both set and cleared/);
    expect(() => one({ action: "update_ad", ad_id: "555~777", clear: ["final_url"] })).toThrow(/clear can name/);
  });
});

describe("URL options, keyword URLs, bids", () => {
  it("sets URL options on the account (one batch with everything else), a campaign and an ad group", () => {
    expect(one({ action: "set_url_options", level: "account", final_url_suffix: "utm_source=google", tracking_template: "{lpurl}" }).operations).toEqual([
      { customerOperation: { update: { resourceName: "customers/123", finalUrlSuffix: "utm_source=google", trackingUrlTemplate: "{lpurl}" }, updateMask: "finalUrlSuffix,trackingUrlTemplate" } },
    ]);
    const campaign = one({ action: "set_url_options", level: "campaign", id: "111", custom_parameters: [{ key: "season", value: "spring" }], tracking_template: "https://www.travelwithwandr.com/r?u={lpurl}" });
    expect(campaign.operations[0]).toEqual({
      campaignOperation: { update: { resourceName: "customers/123/campaigns/111", trackingUrlTemplate: "https://www.travelwithwandr.com/r?u={lpurl}", urlCustomParameters: [{ key: "season", value: "spring" }] }, updateMask: "trackingUrlTemplate,urlCustomParameters" },
    });
    expect(one({ action: "set_url_options", level: "ad_group", ad_group_id: "444", clear: ["custom_parameters"] }).operations[0]).toEqual({
      adGroupOperation: { update: { resourceName: "customers/123/adGroups/444", urlCustomParameters: [] }, updateMask: "urlCustomParameters" },
    });
  });

  it("keeps a tracking template on the company's site and refuses what Google refuses", () => {
    const set = (extra: Record<string, unknown>) => one({ action: "set_url_options", level: "campaign", id: "111", ...extra });
    expect(() => set({ tracking_template: "https://track.example.com/?u={lpurl}" })).toThrow(/track\.example\.com.*third-party tracker is a person's call/);
    expect(() => set({ tracking_template: "https://www.travelwithwandr.com/?x=1" })).toThrow(/must contain \{lpurl\}/);
    expect(() => set({ custom_parameters: [{ key: "my_key", value: "x" }] })).toThrow(/letters and digits only/);
    expect(() => set({ custom_parameters: [{ key: "k", value: "a b" }] })).toThrow(/can't be empty or contain spaces/);
    expect(() => set({ final_url_suffix: "utm source=google" })).toThrow(/spaces/);
    expect(() => one({ action: "set_url_options", level: "account", custom_parameters: { a: "b" } })).toThrow(/doesn't take custom parameters for the whole account/);
    expect(() => one({ action: "set_url_options", level: "campaign", final_url_suffix: "a=1" })).toThrow(/campaign id/);
  });

  it("sets a keyword's URL and an ad group's bid; a match type changes by add and pause", () => {
    expect(one({ action: "set_keyword_url", keyword_id: "444~9", final_url: "https://www.travelwithwandr.com/x" }).operations[0]).toEqual({
      adGroupCriterionOperation: { update: { resourceName: "customers/123/adGroupCriteria/444~9", finalUrls: ["https://www.travelwithwandr.com/x"] }, updateMask: "finalUrls" },
    });
    expect(one({ action: "set_keyword_url", keyword_id: "444~9", clear: ["final_url"] }).summary).toBe("Send keyword 444~9's clicks to its ad's final URL again");
    expect(one({ action: "set_ad_group_bid", ad_group_id: "444", max_cpc: "1.50" }).operations[0]).toEqual({
      adGroupOperation: { update: { resourceName: "customers/123/adGroups/444", cpcBidMicros: "1500000" }, updateMask: "cpcBidMicros" },
    });
    expect(() => one({ action: "set_match_type", keyword_id: "444~9", match: "exact" })).toThrow(/add_keywords.*pause the old one/);
  });
});

describe("assets: sitelinks, callouts, snippets and their links", () => {
  it("creates each asset and links it at the account, a campaign or an ad group", () => {
    const sitelinks = one({
      action: "add_sitelinks",
      level: "campaign",
      id: "111",
      sitelinks: [{ text: "Malaria Pills", final_url: "https://www.travelwithwandr.com/m", description1: "Prescribed online", description2: "US clinicians" }, { text: "How It Works", final_url: "https://www.travelwithwandr.com/how" }],
    });
    expect(sitelinks.operations).toEqual([
      { assetOperation: { create: { resourceName: "customers/123/assets/-1000", sitelinkAsset: { linkText: "Malaria Pills", description1: "Prescribed online", description2: "US clinicians" }, finalUrls: ["https://www.travelwithwandr.com/m"] } } },
      { campaignAssetOperation: { create: { campaign: "customers/123/campaigns/111", asset: "customers/123/assets/-1000", fieldType: "SITELINK" } } },
      { assetOperation: { create: { resourceName: "customers/123/assets/-1001", sitelinkAsset: { linkText: "How It Works" }, finalUrls: ["https://www.travelwithwandr.com/how"] } } },
      { campaignAssetOperation: { create: { campaign: "customers/123/campaigns/111", asset: "customers/123/assets/-1001", fieldType: "SITELINK" } } },
    ]);
    const [callouts, snippet] = parse([
      { action: "add_callouts", level: "account", callouts: ["Free Shipping"] },
      { action: "add_structured_snippet", level: "ad_group", id: "444", header: "types", values: ["Malaria", "Altitude", "Diarrhea"] },
    ]);
    expect(callouts!.operations[1]).toEqual({ customerAssetOperation: { create: { asset: "customers/123/assets/-1000", fieldType: "CALLOUT" } } });
    // A second change in the same call gets temporary ids of its own.
    expect(snippet!.operations).toEqual([
      { assetOperation: { create: { resourceName: "customers/123/assets/-1100", structuredSnippetAsset: { header: "Types", values: ["Malaria", "Altitude", "Diarrhea"] } } } },
      { adGroupAssetOperation: { create: { adGroup: "customers/123/adGroups/444", asset: "customers/123/assets/-1100", fieldType: "STRUCTURED_SNIPPET" } } },
    ]);
  });

  it("refuses an off-site sitelink, one description line, a made-up header and a long callout", () => {
    expect(() => one({ action: "add_sitelinks", level: "account", sitelinks: [{ text: "Elsewhere", final_url: "https://other.example/" }] })).toThrow(/own website/);
    expect(() => one({ action: "add_sitelinks", level: "account", sitelinks: [{ text: "x", final_url: "https://www.travelwithwandr.com/", description1: "only one" }] })).toThrow(/both description lines or neither/);
    expect(() => one({ action: "add_structured_snippet", level: "account", header: "Stuff", values: ["a", "b", "c"] })).toThrow(/header is one of Google's/);
    expect(() => one({ action: "add_callouts", level: "account", callouts: ["x".repeat(26)] })).toThrow(/26 characters; Google allows 25/);
    expect(() => one({ action: "add_callouts", level: "everywhere", callouts: ["x"] })).toThrow(/level must be account, campaign/);
  });

  it("pauses, turns on or takes off a link, never the asset itself", () => {
    const [pause, enable, unlink] = parse([
      { action: "pause_asset_link", level: "campaign", id: "111", asset_id: "900", field_type: "structured_snippet" },
      { action: "enable_asset_link", level: "account", asset_id: "901", field_type: "SITELINK" },
      { action: "unlink_asset", level: "ad_group", id: "444", asset_id: "902", field_type: "CALLOUT" },
    ]);
    expect(pause!.operations[0]).toEqual({ campaignAssetOperation: { update: { resourceName: "customers/123/campaignAssets/111~900~STRUCTURED_SNIPPET", status: "PAUSED" }, updateMask: "status" } });
    expect(enable!.operations[0]).toEqual({ customerAssetOperation: { update: { resourceName: "customers/123/customerAssets/901~SITELINK", status: "ENABLED" }, updateMask: "status" } });
    expect(unlink!.operations[0]).toEqual({ adGroupAssetOperation: { remove: "customers/123/adGroupAssets/444~902~CALLOUT" } });
    expect(unlink!.summary).toBe("Take callout 902 in ad group 444 off (the asset itself stays)");
  });
});

describe("locations, schedules, device bids, bidding, networks, dates", () => {
  it("targets and excludes places by id or country code; taking one off reads the account first", () => {
    const [target, exclude, remove] = parse([
      { action: "target_locations", campaign_id: "111", locations: ["1016367", "CA", "geoTargetConstants/21147"] },
      { action: "exclude_locations", campaign_id: "111", locations: ["200602"] },
      { action: "remove_locations", campaign_id: "111", locations: ["2840"] },
    ]);
    expect(target!.operations.map((o) => (o.campaignCriterionOperation as { create: { location: { geoTargetConstant: string } } }).create.location.geoTargetConstant)).toEqual([
      "geoTargetConstants/1016367",
      "geoTargetConstants/2124",
      "geoTargetConstants/21147",
    ]);
    expect(exclude!.operations[0]).toEqual({ campaignCriterionOperation: { create: { campaign: "customers/123/campaigns/111", negative: true, location: { geoTargetConstant: "geoTargetConstants/200602" } } } });
    expect(remove).toMatchObject({ needsAccount: true, operations: [], locations: ["2840"] });
    expect(() => one({ action: "target_locations", campaign_id: "111", locations: ["Chicago"] })).toThrow(/ads_find_location/);
  });

  it("never takes off the last place a campaign targets (it would show everywhere)", () => {
    const current = [
      { id: "2840", negative: false },
      { id: "21132", negative: true },
    ];
    expect(() => locationRemovals("customers/123", "111", ["2840"], current)).toThrow(/last place campaign 111 targets, so it would show everywhere/);
    // With a new place targeted in the same call, it can go; an exclusion can always come off.
    expect(locationRemovals("customers/123", "111", ["2840"], current, ["2124"]).operations).toEqual([{ campaignCriterionOperation: { remove: "customers/123/campaignCriteria/111~2840" } }]);
    expect(locationRemovals("customers/123", "111", ["21132", "999"], current)).toEqual({
      operations: [{ campaignCriterionOperation: { remove: "customers/123/campaignCriteria/111~21132" } }],
      missing: ["999"],
    });
  });

  it("builds an ad schedule per day, with Google's minutes and a bid adjustment", () => {
    const change = one({ action: "add_ad_schedule", campaign_id: "111", slots: [{ days: "weekdays", start: "09:00", end: "17:30", bid_adjustment: 20 }, { days: ["sat"], start: "0:00", end: "24:00" }] });
    expect(change.operations).toHaveLength(6);
    expect(change.operations[0]).toEqual({
      campaignCriterionOperation: {
        create: { campaign: "customers/123/campaigns/111", adSchedule: { dayOfWeek: "MONDAY", startHour: 9, startMinute: "ZERO", endHour: 17, endMinute: "THIRTY" }, bidModifier: 1.2 },
      },
    });
    expect(change.operations[5]).toEqual({
      campaignCriterionOperation: { create: { campaign: "customers/123/campaigns/111", adSchedule: { dayOfWeek: "SATURDAY", startHour: 0, startMinute: "ZERO", endHour: 24, endMinute: "ZERO" } } },
    });
    expect(() => one({ action: "add_ad_schedule", campaign_id: "111", slots: [{ days: "monday", start: "09:10", end: "17:00" }] })).toThrow(/minutes 00, 15, 30 or 45/);
    expect(() => one({ action: "add_ad_schedule", campaign_id: "111", slots: [{ days: "monday", start: "17:00", end: "09:00" }] })).toThrow(/end comes after the start/);
    expect(() => one({ action: "add_ad_schedule", campaign_id: "111", slots: [{ days: "someday", start: "09:00", end: "17:00" }] })).toThrow(/days are monday/);
    expect(one({ action: "remove_ad_schedule", campaign_id: "111", criterion_ids: ["300490"] }).operations).toEqual([{ campaignCriterionOperation: { remove: "customers/123/campaignCriteria/111~300490" } }]);
  });

  it("sets bid adjustments: devices down to -100% (never shown), locations and schedules to -90%", () => {
    expect(one({ action: "set_device_bid", campaign_id: "111", device: "tablet", bid_adjustment: -100 }).operations[0]).toEqual({
      campaignCriterionOperation: { update: { resourceName: "customers/123/campaignCriteria/111~30002", bidModifier: 0 }, updateMask: "bidModifier" },
    });
    expect(one({ action: "set_device_bid", campaign_id: "111", device: "mobile", bid_adjustment: "-20%" }).summary).toBe("Set campaign 111's bid adjustment for mobile phones to -20%");
    expect(one({ action: "set_bid_adjustment", campaign_id: "111", criterion_id: "21147", bid_adjustment: 25 }).operations[0]).toEqual({
      campaignCriterionOperation: { update: { resourceName: "customers/123/campaignCriteria/111~21147", bidModifier: 1.25 }, updateMask: "bidModifier" },
    });
    expect(() => one({ action: "set_bid_adjustment", campaign_id: "111", criterion_id: "21147", bid_adjustment: -95 })).toThrow(/percent from -90 to 900/);
    expect(() => one({ action: "set_device_bid", campaign_id: "111", device: "mobile", bid_adjustment: 1000 })).toThrow(/percent from -100 to 900/);
    expect(() => one({ action: "set_device_bid", campaign_id: "111", device: "tv", bid_adjustment: 10 })).toThrow(/device is desktop, mobile, tablet/);
  });

  it("switches bidding strategies, naming one field of each (an empty strategy can't be named whole)", () => {
    const strategy = (s: string, extra: Record<string, unknown> = {}) =>
      (one({ action: "set_bidding", campaign_id: "111", strategy: s, ...extra }).operations[0]!.campaignOperation as { update: Record<string, unknown>; updateMask: string });
    expect(strategy("manual_cpc")).toEqual({ update: { resourceName: "customers/123/campaigns/111", manualCpc: { enhancedCpcEnabled: false } }, updateMask: "manualCpc.enhancedCpcEnabled" });
    expect(strategy("maximize_clicks", { max_cpc: 2 }).update.targetSpend).toEqual({ cpcBidCeilingMicros: "2000000" });
    expect(strategy("maximize_clicks").updateMask).toBe("targetSpend.cpcBidCeilingMicros");
    expect(strategy("maximize_conversions").update.maximizeConversions).toEqual({});
    // Google folded Target CPA into Maximize conversions with a target.
    expect(strategy("target_cpa", { target_cpa: 40 })).toEqual({ update: { resourceName: "customers/123/campaigns/111", maximizeConversions: { targetCpaMicros: "40000000" } }, updateMask: "maximizeConversions.targetCpaMicros" });
    expect(strategy("target_roas", { target_roas: 350 }).update.maximizeConversionValue).toEqual({ targetRoas: 3.5 });
    expect(() => strategy("target_cpa")).toThrow(/needs the target/);
    expect(() => strategy("manual_cpc", { max_cpc: 2 })).toThrow(/max_cpc doesn't go with manual_cpc/);
    expect(() => strategy("enhanced")).toThrow(/strategy is manual_cpc/);
  });

  it("sets networks and dates; no end date is Google's 2037-12-30", () => {
    expect(one({ action: "set_networks", campaign_id: "111", search_partners: false, display_expansion: true }).operations[0]).toEqual({
      campaignOperation: { update: { resourceName: "customers/123/campaigns/111", networkSettings: { targetSearchNetwork: false, targetContentNetwork: true } }, updateMask: "networkSettings.targetSearchNetwork,networkSettings.targetContentNetwork" },
    });
    expect(() => one({ action: "set_networks", campaign_id: "111", search_partners: "yes" })).toThrow(/true or false/);
    expect(one({ action: "set_dates", campaign_id: "111", end_date: "2026-12-31" }).operations[0]).toEqual({
      campaignOperation: { update: { resourceName: "customers/123/campaigns/111", endDateTime: "2026-12-31 23:59:59" }, updateMask: "endDateTime" },
    });
    expect((one({ action: "set_dates", campaign_id: "111", clear: ["end_date"] }).operations[0]!.campaignOperation as { update: { endDateTime: string } }).update.endDateTime).toBe("2037-12-30 23:59:59");
    expect(() => one({ action: "set_dates", campaign_id: "111", end_date: "2026-02-30" })).toThrow(/YYYY-MM-DD/);
    expect(() => one({ action: "set_dates", campaign_id: "111", start_date: "2026-12-10", end_date: "2026-12-01" })).toThrow(/end date comes after the start date/);
  });

  it("never deletes an entity: only settings and links come off", () => {
    for (const action of ["remove", "delete_ad", "remove_campaign", "remove_keyword", "delete_asset"]) {
      expect(() => one({ action, target: "ad", id: "1~2" })).toThrow(/nothing is deleted in Google Ads.*pause it instead/);
    }
    const everything = parse([
      { action: "update_ad", ad_id: "1~2", final_url: "https://www.travelwithwandr.com/" },
      { action: "unlink_asset", level: "account", asset_id: "9", field_type: "SITELINK" },
      { action: "remove_ad_schedule", campaign_id: "111", criterion_ids: ["300490"] },
      { action: "set_bidding", campaign_id: "111", strategy: "maximize_clicks" },
    ]);
    const removes = everything.flatMap((c) => c.operations).filter((o) => Object.values(o).some((v) => (v as { remove?: unknown }).remove !== undefined));
    // What's taken off is a link or a campaign criterion (a schedule slot, a location), never an ad, keyword, campaign or asset.
    expect(removes.map((o) => Object.keys(o)[0])).toEqual(["customerAssetOperation", "campaignCriterionOperation"]);
  });
});

describe("one batch, subjects, the gate", () => {
  it("merges changes to one resource into one update (Google takes each once a request), and refuses a conflict", () => {
    const ops = parse([
      { action: "set_networks", campaign_id: "111", search_partners: true },
      { action: "set_url_options", level: "campaign", id: "111", final_url_suffix: "utm_source=google" },
      { action: "pause", target: "campaign", id: "111" },
      { action: "remove_ad_schedule", campaign_id: "111", criterion_ids: ["300490"] },
      { action: "remove_ad_schedule", campaign_id: "111", criterion_ids: ["300490"] },
    ]).flatMap((c) => c.operations);
    expect(mergeUpdates(ops)).toEqual([
      {
        campaignOperation: {
          update: { resourceName: "customers/123/campaigns/111", networkSettings: { targetSearchNetwork: true }, finalUrlSuffix: "utm_source=google", status: "PAUSED" },
          updateMask: "networkSettings.targetSearchNetwork,finalUrlSuffix,status",
        },
      },
      { campaignCriterionOperation: { remove: "customers/123/campaignCriteria/111~300490" } },
    ]);
    const conflict = parse([
      { action: "set_url_options", level: "campaign", id: "111", final_url_suffix: "a=1" },
      { action: "set_url_options", level: "campaign", id: "111", final_url_suffix: "a=2" },
    ]).flatMap((c) => c.operations);
    expect(() => mergeUpdates(conflict)).toThrow(/two changes in this call set finalUrlSuffix on campaigns\/111 differently/);
  });

  it("names what each new change touches, so holds and the change feed keep working", () => {
    expect(
      adsSubjects("ads_change", {
        changes: [
          { action: "update_ad", ad_id: "444~777" },
          { action: "set_url_options", level: "account" },
          { action: "set_url_options", level: "campaign", id: "111" },
          { action: "add_sitelinks", level: "ad_group", id: "555" },
          { action: "target_locations", campaign_id: "222" },
          { action: "set_keyword_url", keyword_id: "666~9" },
        ],
      }),
    ).toEqual(["ad_group:444", "account", "campaign:111", "ad_group:555", "campaign:222", "ad_group:666"]);
  });

  it("puts ads_query and ads_find_location on Google Ads as reads: any mode but Off", () => {
    const query = classify("mcp__tethr__ads_query", { query: "SELECT campaign.id FROM campaign" }, CTX);
    expect(query).toMatchObject({ connector: "Google Ads", cls: "read", summary: "Reading Google Ads (a query)" });
    expect(decide(query, { mode: "read", shell: "off" }).action).toBe("allow");
    expect(decide(query, { mode: "off", shell: "off" }).action).toBe("deny");
    expect(classify("mcp__tethr__ads_find_location", { names: ["Austin"] }, CTX)).toMatchObject({ connector: "Google Ads", cls: "read" });
    // Off denies every Google Ads tool; an agent without Google Ads gets none of them.
    const cfg = getIntegrations("ads-control-deny");
    expect(denyRulesFor({ ...cfg, connectors: { ...cfg.connectors, "Google Ads": { mode: "off" } } })).toEqual(expect.arrayContaining(["mcp__tethr__ads_query", "mcp__tethr__ads_find_location", "mcp__tethr__ads_change"]));
    expect(agentDenyRules(["Tethr tools"], ["Google Ads", "Tethr tools"], { otherTethrTools: [] })).toEqual(expect.arrayContaining(["mcp__tethr__ads_query", "mcp__tethr__ads_find_location"]));
    // The step and the card say what an ads change is about.
    expect(classify("mcp__tethr__ads_change", { changes: [{ action: "update_ad", ad_id: "1~2", final_url: "https://www.travelwithwandr.com/" }, { action: "set_url_options", level: "account", final_url_suffix: "a=1" }] }, CTX).summary).toBe(
      "Changing Google Ads: update ad 1~2, set url options account",
    );
  });
});

describe("reading the account", () => {
  it("shows every ad's URLs and copy, with pins, review and clicks", () => {
    const row = {
      campaign: { id: "111", name: "Brand", status: "ENABLED" },
      adGroup: { id: "444", name: "Malaria", status: "ENABLED" },
      adGroupAd: {
        status: "ENABLED",
        policySummary: { approvalStatus: "APPROVED_LIMITED", reviewStatus: "REVIEWED" },
        ad: {
          id: "777",
          type: "RESPONSIVE_SEARCH_AD",
          finalUrls: ["http://travelwithwandr.com"],
          finalUrlSuffix: "utm_source=google",
          urlCustomParameters: [{ key: "promo", value: "spring" }],
          responsiveSearchAd: { path1: "malaria", headlines: [{ text: "Order Malarone", pinnedField: "HEADLINE_1" }, { text: "100% Online" }], descriptions: [{ text: "Physician review." }] },
        },
      },
    };
    const text = formatAds([row], new Map([["777", { clicks: 12, conversions: 1 }]]), 30);
    expect(text).toContain("Campaign 111: Brand [ENABLED]\nAd group 444: Malaria [ENABLED]");
    expect(text).toContain("- ad 444~777 [ENABLED] responsive search ad · Google review: APPROVED_LIMITED, REVIEWED · 12 clicks, 1.0 conv");
    expect(text).toContain("  final URL: http://travelwithwandr.com");
    expect(text).toContain("  display path: /malaria");
    expect(text).toContain('  headlines (2): "Order Malarone" [pin 1] | "100% Online"');
    expect(text).toContain('  final URL suffix: "utm_source=google"; tracking template: none; custom parameters: promo=spring');
    expect(formatAds([row, row], new Map(), 30, 1)).toContain("1 more ads not shown: ask again with campaign_id");
  });

  it("shows the account's and each campaign's settings in words", () => {
    const text = formatSettings({
      customer: { customer: { currencyCode: "USD", timeZone: "America/Los_Angeles", autoTaggingEnabled: true, finalUrlSuffix: "utm_source=google" } },
      campaigns: [
        {
          campaign: {
            id: "111",
            name: "Brand",
            status: "ENABLED",
            advertisingChannelType: "SEARCH",
            biddingStrategyType: "TARGET_SPEND",
            targetSpend: { cpcBidCeilingMicros: "5000000" },
            networkSettings: { targetGoogleSearch: true, targetSearchNetwork: true, targetContentNetwork: false },
            startDateTime: "2026-11-10 17:55:05",
            endDateTime: "2037-12-30 23:59:59",
          },
          campaignBudget: { amountMicros: "30000000", explicitlyShared: false },
        },
      ],
      criteria: [
        { campaign: { id: "111" }, campaignCriterion: { criterionId: "2840", type: "LOCATION", negative: false, bidModifier: 1.1, location: { geoTargetConstant: "geoTargetConstants/2840" } } },
        { campaign: { id: "111" }, campaignCriterion: { criterionId: "21132", type: "LOCATION", negative: true, location: { geoTargetConstant: "geoTargetConstants/21132" } } },
        { campaign: { id: "111" }, campaignCriterion: { criterionId: "1000", type: "LANGUAGE", language: { languageConstant: "languageConstants/1000" } } },
        { campaign: { id: "111" }, campaignCriterion: { criterionId: "300490", type: "AD_SCHEDULE", bidModifier: 1.15, adSchedule: { dayOfWeek: "TUESDAY", startHour: 1, startMinute: "ZERO", endHour: 22, endMinute: "THIRTY" } } },
        { campaign: { id: "111" }, campaignCriterion: { criterionId: "30002", type: "DEVICE", bidModifier: 0, device: { type: "TABLET" } } },
        { campaign: { id: "111" }, campaignCriterion: { criterionId: "30001", type: "DEVICE", bidModifier: 0.8, device: { type: "MOBILE" } } },
      ],
      places: new Map([["2840", "United States"], ["21132", "Alaska,United States"]]),
      languages: new Map([["1000", "English"]]),
    });
    expect(text).toContain("Account: currency USD, time zone America/Los_Angeles, auto-tagging on");
    expect(text).toContain('- final URL suffix: "utm_source=google"; tracking template: none (the whole account');
    expect(text).toContain("Campaign 111: Brand [ENABLED] · search");
    expect(text).toContain("- bidding: Maximize clicks (at most $5.00 a click)");
    expect(text).toContain("- daily budget: $30.00");
    expect(text).toContain("- networks: Google Search on, search partners on, display expansion off");
    expect(text).toContain("- dates: starts 2026-11-10, no end date");
    expect(text).toContain("- locations targeted: United States (2840) +10%");
    expect(text).toContain("- locations excluded: Alaska,United States (21132)");
    expect(text).toContain("- languages: English");
    expect(text).toContain("- ad schedule: tue 01:00-22:30 +15% (criterion 300490)");
    expect(text).toContain("- devices: tablet -100% (never shown), mobile -20%");
  });

  it("shows assets by level with the ids a link change needs", () => {
    const text = formatAssets({
      account: [{ asset: { id: "9", type: "SITELINK", finalUrls: ["https://www.travelwithwandr.com/contact"], sitelinkAsset: { linkText: "Contact Us", description1: "a", description2: "b" } }, customerAsset: { fieldType: "SITELINK", status: "ENABLED" } }],
      campaigns: [{ campaign: { id: "111", name: "Brand", status: "ENABLED" }, asset: { id: "8", type: "CALLOUT", calloutAsset: { calloutText: "Free Shipping" } }, campaignAsset: { fieldType: "CALLOUT", status: "PAUSED" } }],
      adGroups: [{ campaign: { id: "111" }, adGroup: { id: "444", name: "Malaria" }, asset: { id: "7", type: "STRUCTURED_SNIPPET", structuredSnippetAsset: { header: "Types", values: ["A", "B", "C"] } }, adGroupAsset: { fieldType: "STRUCTURED_SNIPPET", status: "ENABLED" } }],
    });
    expect(text).toContain('Level account (every campaign without its own):\n- asset_id 9, field_type SITELINK [ENABLED]: "Contact Us" → https://www.travelwithwandr.com/contact ("a" / "b")');
    expect(text).toContain('Level campaign, id 111: Brand [ENABLED]\n- asset_id 8, field_type CALLOUT [PAUSED]: "Free Shipping"');
    expect(text).toContain("Level ad_group, id 444: Malaria (campaign 111)\n- asset_id 7, field_type STRUCTURED_SNIPPET [ENABLED]: Types: A, B, C");
  });

  it("ads_query runs one SELECT and nothing else, adding a limit", () => {
    expect(checkSelect("SELECT campaign.id FROM campaign;")).toBe("SELECT campaign.id FROM campaign LIMIT 201");
    expect(checkSelect("select campaign.id from campaign limit 5")).toBe("select campaign.id from campaign limit 5");
    expect(checkSelect("SELECT campaign.id FROM campaign PARAMETERS include_drafts=true")).toBe("SELECT campaign.id FROM campaign LIMIT 201 PARAMETERS include_drafts=true");
    expect(() => checkSelect('{"mutateOperations": []}')).toThrow(/single SELECT/);
    expect(() => checkSelect("SELECT campaign.id FROM campaign; SELECT ad_group.id FROM ad_group")).toThrow(/one query at a time/);
    expect(() => checkSelect("SELECT campaign.id")).toThrow(/needs FROM/);
    expect(() => checkSelect("")).toThrow(AdsInputError);
  });

  it("ads_query answers in compact rows, capped", () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ campaign: { resourceName: `customers/1/campaigns/${i}`, id: String(i), name: `C${i}` }, metrics: { costMicros: "1000" } }));
    const text = formatQueryRows(rows);
    expect(text.split("\n")[0]).toBe("More than 200 rows; the first 200 shown (narrow the query with WHERE or LIMIT for the rest):");
    expect(text.split("\n")[1]).toBe("- campaign.id=0 | campaign.name=C0 | metrics.cost_micros=1000");
    expect(text.split("\n")).toHaveLength(201);
    expect(formatQueryRows(rows.slice(0, 3), { keepResourceNames: true }).split("\n")[1]).toContain("campaign.resource_name=customers/1/campaigns/0");
    expect(formatQueryRows(rows, { chars: 200 }).split("\n").length).toBeLessThan(6);
    expect(formatQueryRows([])).toBe("No rows.");
  });

  it("lists places by name with their ids", () => {
    const text = formatPlaces([
      { searchTerm: "Chicago", reach: "16200000", geoTargetConstant: { id: "1016367", name: "Chicago", canonicalName: "Chicago,Illinois,United States", targetType: "City", status: "ENABLED" } },
      { searchTerm: "Chicago", reach: "23000000", geoTargetConstant: { id: "200602", canonicalName: "Chicago, IL,United States", targetType: "DMA Region", status: "ENABLED" } },
    ]);
    expect(text).toContain('"Chicago":\n- 1016367: Chicago,Illinois,United States (city, reach about 16,200,000)\n- 200602: Chicago, IL,United States (dma region, reach about 23,000,000)');
    expect(formatPlaces([])).toMatch(/no places by those names/);
  });
});

describe("the ads tools against a fake account", () => {
  const C = "ads-control-company";
  let dir!: string;
  const sent: MutateOperation[][] = [];
  let rows: Array<Record<string, unknown>> = [];
  const searches: string[] = [];
  const fake: AdsBackend = {
    configured: () => true,
    customerId: () => "123",
    search: async (gaql) => {
      searches.push(gaql);
      if (/FROM campaign_criterion/.test(gaql)) return [{ campaignCriterion: { criterionId: "2840", negative: false } }, { campaignCriterion: { criterionId: "1016367", negative: false } }];
      if (/campaign\.status = 'ENABLED'/.test(gaql)) return [{ campaign: { id: "111", campaignBudget: "customers/123/campaignBudgets/900" }, campaignBudget: { amountMicros: "10000000" } }];
      if (/FROM campaign WHERE campaign\.id = 222/.test(gaql)) {
        return [{ campaign: { id: "222", name: "Malaria test", status: "PAUSED", campaignBudget: "customers/123/campaignBudgets/901" }, campaignBudget: { amountMicros: "15000000", explicitlyShared: false } }];
      }
      if (/FROM change_event/.test(gaql)) return [];
      return rows;
    },
    mutate: async (ops, opts = {}) => {
      expect(opts.validateOnly).not.toBe(true);
      sent.push(ops);
      return [];
    },
    suggestPlaces: async (names) => names.map((n, i) => ({ searchTerm: n, reach: "1000", geoTargetConstant: { id: String(100 + i), canonicalName: `${n},United States`, targetType: "City" } })),
  };
  const ctx = { workspaceDir: "/w", companyId: C };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tethr-ads-control-"));
    process.env.TETHR_INTEGRATIONS_FILE = path.join(dir, "integrations.json");
    await updateIntegrations(C, { internalAddresses: ["travelwithwandr.com"] });
    setAdsBackendForTests(fake);
  });
  afterEach(() => {
    sent.length = 0;
    searches.length = 0;
    rows = [];
  });
  afterAll(() => {
    setAdsBackendForTests(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fixes every ad's URL in one batch and names it for the change feed", async () => {
    const result = await runAdsTool(
      "ads_change",
      {
        changes: [
          { action: "update_ad", ad_id: "444~777", final_url: "https://www.travelwithwandr.com/malaria" },
          { action: "update_ad", ad_id: "444~778", final_url: "https://www.travelwithwandr.com/altitude" },
          { action: "set_url_options", level: "account", final_url_suffix: "utm_source=google" },
          { action: "set_networks", campaign_id: "111", search_partners: false },
        ],
      },
      ctx,
    );
    expect(result.isError).toBeUndefined();
    expect(result.text).toBe(
      [
        "Done in Google Ads:",
        "- Edit ad 444~777 in place: final URL https://www.travelwithwandr.com/malaria",
        "- Edit ad 444~778 in place: final URL https://www.travelwithwandr.com/altitude",
        '- Set the whole account\'s final URL suffix "utm_source=google"',
        "- Set campaign 111's networks: search partners off",
        'Google reviews an edited ad again before it shows; check its review status with google_ads_report "ads".',
      ].join("\n"),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.map((o) => Object.keys(o)[0])).toEqual(["adOperation", "adOperation", "customerOperation", "campaignOperation"]);
    expect(result.change).toEqual({
      summary: "edit ad 444~777 in place: final URL https://www.travelwithwandr.com/malaria; edit ad 444~778 in place: final URL https://www.travelwithwandr.com/altitude; set the whole account's final URL suffix \"utm_source=google\"; and 1 more in Google Ads",
      subject: "ad_group:444",
      subjects: ["ad_group:444", "account", "campaign:111"],
    });
  });

  it("refuses before sending anything: an off-site URL, the last location", async () => {
    const off = await runAdsTool("ads_change", { changes: [{ action: "update_ad", ad_id: "444~777", final_url: "https://evil.example/x" }] }, ctx);
    expect(off).toMatchObject({ isError: true });
    expect(off.text).toMatch(/^ads_change: Ads only point at the company's own website/);
    const last = await runAdsTool("ads_change", { changes: [{ action: "remove_locations", campaign_id: "111", locations: ["2840", "1016367"] }] }, ctx);
    expect(last.text).toMatch(/last place campaign 111 targets/);
    expect(sent).toHaveLength(0);
    // One of two can come off; a place the campaign doesn't have is named, not sent.
    const fine = await runAdsTool("ads_change", { changes: [{ action: "remove_locations", campaign_id: "111", locations: ["1016367", "999"] }] }, ctx);
    expect(fine.text).toBe("Done in Google Ads:\n- Take 2 locations off campaign 111 (1016367, 999); 999 not on it");
    expect(sent[0]).toEqual([{ campaignCriterionOperation: { remove: "customers/123/campaignCriteria/111~1016367" } }]);
  });

  it("ads_query reads, capped; anything but a SELECT is refused before Google sees it", async () => {
    rows = Array.from({ length: 201 }, (_, i) => ({ adGroupAd: { ad: { id: String(i), finalUrls: ["https://travelwithwandr.com/"] } } }));
    const read = await runAdsTool("ads_query", { query: "SELECT ad_group_ad.ad.id, ad_group_ad.ad.final_urls FROM ad_group_ad" }, ctx);
    expect(searches).toEqual(["SELECT ad_group_ad.ad.id, ad_group_ad.ad.final_urls FROM ad_group_ad LIMIT 201"]);
    expect(read.text.split("\n")[1]).toBe("- ad_group_ad.ad.id=0 | ad_group_ad.ad.final_urls=[https://travelwithwandr.com/]");
    expect(read.text).toMatch(/^More than 200 rows/);
    const refused = await runAdsTool("ads_query", { query: "UPDATE campaign SET status = 'PAUSED'" }, ctx);
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toMatch(/only reads: the query must be a single SELECT/);
    expect(searches).toHaveLength(1);
    expect(sent).toHaveLength(0);
    // Google's refusal comes back in its own words, so the query can be fixed.
    const search = fake.search;
    fake.search = async () => {
      throw new Error("google ads query failed: 400 The following field must be present in SELECT clause: 'campaign.status'.");
    };
    try {
      expect(await runAdsTool("ads_query", { query: "SELECT campaign.id FROM campaign_asset WHERE campaign.status != 'REMOVED'" }, ctx)).toEqual({
        text: "ads_query: Google Ads couldn't run that query: The following field must be present in SELECT clause: 'campaign.status'.",
        isError: true,
      });
    } finally {
      fake.search = search;
    }
  });

  it("ads_find_location lists ids to target", async () => {
    const found = await runAdsTool("ads_find_location", { names: ["Austin, Texas"], country: "us" }, ctx);
    expect(found.text).toContain('"Austin, Texas":\n- 100: Austin, Texas,United States (city, reach about 1,000)');
    expect((await runAdsTool("ads_find_location", { names: [] }, ctx)).isError).toBe(true);
  });

  it("counts no spending for anything but turning a campaign on or a budget", async () => {
    const assess = (changes: unknown[]) => googleAdsAdapter.assess(C, "ads_change", { changes });
    const plain = [
      { action: "update_ad", ad_id: "444~777", final_url: "https://www.travelwithwandr.com/" },
      { action: "set_url_options", level: "account", final_url_suffix: "a=1" },
      { action: "set_keyword_url", keyword_id: "444~9", final_url: "https://www.travelwithwandr.com/" },
      { action: "set_ad_group_bid", ad_group_id: "444", max_cpc: 5 },
      { action: "add_sitelinks", level: "campaign", id: "111", sitelinks: [{ text: "x", final_url: "https://www.travelwithwandr.com/" }] },
      { action: "enable_asset_link", level: "account", asset_id: "9", field_type: "SITELINK" },
      { action: "target_locations", campaign_id: "111", locations: ["CA"] },
      { action: "add_ad_schedule", campaign_id: "111", slots: [{ days: "every_day", start: "00:00", end: "24:00", bid_adjustment: 900 }] },
      { action: "set_device_bid", campaign_id: "111", device: "mobile", bid_adjustment: 900 },
      { action: "set_bidding", campaign_id: "111", strategy: "maximize_conversions" },
      { action: "set_networks", campaign_id: "111", search_partners: true, display_expansion: true },
      { action: "set_dates", campaign_id: "111", clear: ["end_date"] },
    ];
    expect(await assess(plain)).toEqual({ monthlyDelta: 0, personEdit: null });
    // Turning a paused campaign on still counts, once, beside them.
    const withEnable = await assess([...plain.slice(0, 3), { action: "enable", target: "campaign", id: "222" }]);
    expect(withEnable.monthlyDelta).toBeCloseTo(15 * 30.4);
  });
});
