# Phase 35: full ads control, quieter Slack with real files, agents open their chat, links and an in-app browser

Mark, 2026-11-17, after a week of using tethr:

1. "I tried to edit a url for the paid ads and it said it couldnt. the agent cant be held back with an
   inability to have full control over the ads where it can"
2. "The slack messages are basically useless... I need cleaner work going to the slack and if we can send
   actual documents or graphics whatever but what its doing is nonsense and feels like spam"
3. "The agents on the side when I click on them should go right to chat interface"
4. "The notification bubble for the sidechats sucks I am okay even omitting that for now"
5. "If tethr gives me a recommendation like go here or go there adding links... a browser that opens up
   within the tethr app (desktop version) would be amazing"

## What we found (read-only, live instance)

- The ads agent, asked to add `www.` to every campaign's URLs: "My ads tool can't edit an existing ad's
  Final URL (only add new ads or pause), and I can't read the current URL/copy to safely rebuild it", so it
  handed Mark a checklist. It also couldn't confirm the edit afterwards ("My ads report tool doesn't expose
  the Final URL field") or check the account's Final URL suffix ("no account-settings report").
- Slack, in Mark's DMs over two days: four "@drive-secretary finished Google Drive: update file (after your
  approval)" receipts in one minute; "@x has a question for you. Answer it in tethr" with no question;
  "@drive-secretary hit its daily limit before WD-42"; "On it. The answer will come here." before every
  answer; approval pings whose links are broken by bold markers (`*Opening <url*|url*>`); report pings
  that read "finished WD-44: Content & SEO Research: scheduled run". In #tethr: "Tethr is online / offline"
  from the desktop launcher, a dozen times.

## Build (three lanes, one worktree each)

A. **Ads** (server): every ad, URL, setting and asset readable (`google_ads_report` views `ads`,
   `settings`, `assets`; a read-only `ads_query` for anything else); `ads_change` edits ads in place
   (final URLs, paths, headlines, descriptions, URL suffix, tracking template), URL options at account,
   campaign and ad group level, keyword URLs, ad group bids, sitelinks / callouts / snippets, locations,
   ad schedule, device bids, bidding strategy, networks, dates. Still never deletes an entity (pause
   instead), never points an ad off the company's domains, and anything that raises planned spend still
   goes through the spend check. Every new request shape passes Google's validateOnly.
B. **Slack** (server): no receipts, no "on it" (the placeholder is edited into the answer), no empty
   question pings; one "waiting on you" message per person, kept current; finished work arrives as one
   clean message with its documents attached as real Slack files (Markdown rendered to PDF); links that
   work.
C. **App** (UI + desktop launcher): an agent in the sidebar opens its chat; no side-chat count badge;
   tethr and its agents link where they point (tethr pages in place, files in the side panel, the web in
   a new tab), checklist steps get an Open button; the desktop app gets a browser panel that external
   links open in; the launcher's online/offline Slack posts are off by default.

Then: merge, the tethr and UI suites, a throwaway check of the chat, sidebar and Slack text, docs.
