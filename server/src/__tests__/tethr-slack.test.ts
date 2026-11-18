import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import { matchMetaCommand, renderHelpMessage, TETHR_COMMANDS } from "../tethr/commands.js";
import { buildRecommendation } from "../tethr/recommendation.js";
import {
  buildFiledFilesMessage,
  chunkSlackText,
  extractImageFiles,
  extractLinks,
  interpretSlackEvent,
  isAffirmative,
  isResetPhrase,
  postSlackMessage,
  resolveSlackApprover,
  slackConfigured,
  slackDecisionIntent,
  slackSourceKey,
  stripResetPhrase,
  isSlackFileUrl,
  toSlackMrkdwn,
  safeSlackText,
  verifySlackSignature,
} from "../tethr/slack.js";
import { contentPreview } from "../tethr/preview.js";

describe("recommendation builder", () => {
  const built = buildRecommendation({
    agentCodename: "Sentry",
    title: "Homepage meta description missing",
    why: "Search engines fall back to page text, hurting click-through.",
    affectedUrl: "https://travelwithwandr.com/",
    affectedPage: "/",
    filePath: "app/(marketing)/page.tsx",
    severity: "high",
    details: ["Expected: 1 description", "Found: 0"],
  });

  it("puts severity + title in the fallback text", () => {
    expect(built.text).toContain("[HIGH]");
    expect(built.text).toContain("Homepage meta description missing");
    expect(built.text).toContain("Sentry");
  });

  it("emits the file path as plain text (copy-safe for @Cursor)", () => {
    expect(built.body).toContain("File: app/(marketing)/page.tsx");
    // plain path — no backticks/code fences that would mangle a copy
    expect(built.body).not.toContain("`");
  });

  it("always ends with the @Cursor footer", () => {
    expect(built.body.trimEnd()).toMatch(/tag @Cursor to fix\.$/);
    const last = built.blocks[built.blocks.length - 1] as {
      type: string;
      elements: Array<{ text: string }>;
    };
    expect(last.type).toBe("context");
    expect(last.elements[0].text).toContain("@Cursor");
  });

  it("renders Block Kit with the title first and an affected section", () => {
    const first = built.blocks[0] as { text: { text: string } };
    expect(first.text.text).toBe("*Homepage meta description missing*");
    const affected = built.blocks.find(
      (b) => (b as { text?: { text?: string } }).text?.text?.startsWith("*Affected*"),
    ) as { text: { text: string } } | undefined;
    expect(affected?.text.text).toContain("URL: https://travelwithwandr.com/");
    expect(affected?.text.text).toContain("File: app/(marketing)/page.tsx");
  });
});

describe("extractLinks", () => {
  it("handles angle-bracket, labelled, and bare URLs and dedupes", () => {
    const links = extractLinks(
      "see <https://a.com/x|the page> and https://b.com/y. also <https://a.com/x>",
    );
    expect(links).toEqual(["https://a.com/x", "https://b.com/y"]);
  });
});

describe("interpretSlackEvent", () => {
  it("answers the url_verification challenge", () => {
    const r = interpretSlackEvent({ type: "url_verification", challenge: "c123" });
    expect(r).toEqual({ type: "challenge", challenge: "c123" });
  });

  it("turns an app_mention with a link into a kickoff (mention stripped)", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: {
        type: "app_mention",
        text: "<@U0BOT> please cover <https://x.com/a>",
        channel: "C0AE02FJR5Y",
        ts: "1700000000.001",
      },
    });
    expect(r.type).toBe("kickoff");
    if (r.type !== "kickoff") return;
    expect(r.links).toEqual(["https://x.com/a"]);
    expect(r.requestText).not.toContain("<@U0BOT>");
    expect(r.requestText).toContain("please cover");
    expect(r.channel).toBe("C0AE02FJR5Y");
    expect(r.threadTs).toBe("1700000000.001");
  });

  it("treats a bare link drop (no mention) as a kickoff", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: { type: "message", text: "found this <https://x.com/y>", channel: "C1", ts: "2.0" },
    });
    expect(r.type).toBe("kickoff");
  });

  it("ignores plain chatter with no mention/link/photo", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: { type: "message", text: "morning everyone" },
    });
    expect(r.type).toBe("ignore");
  });

  it("turns a shared screenshot into an image kickoff", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: {
        type: "message",
        channel_type: "im",
        channel: "D1",
        ts: "9.0",
        text: "",
        files: [{ mimetype: "image/png", url_private: "https://files.slack/x.png", name: "shot.png", size: 1000 }],
      },
    });
    expect(r.type).toBe("kickoff");
    if (r.type !== "kickoff") return;
    expect(r.images?.length).toBe(1);
    expect(r.images?.[0].url).toBe("https://files.slack/x.png");
    expect(r.requestText.toLowerCase()).toContain("image");
  });

  it("treats any DM to the bot as a kickoff (like the Console chat)", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: { type: "message", channel_type: "im", text: "what's our Peru ad budget?", channel: "D123", ts: "3.0" },
    });
    expect(r.type).toBe("kickoff");
    if (r.type !== "kickoff") return;
    expect(r.requestText).toBe("what's our Peru ad budget?");
    expect(r.channel).toBe("D123");
  });

  it("ignores bot messages (loop guard)", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: { type: "message", bot_id: "B1", text: "posted <https://x.com>" },
    });
    expect(r.type).toBe("ignore");
  });

  it("marks a DM kickoff with isDM for continuity keying", () => {
    const r = interpretSlackEvent({
      type: "event_callback",
      event: { type: "message", channel_type: "im", text: "hi", channel: "D9", ts: "5.0" },
    });
    expect(r.type).toBe("kickoff");
    if (r.type !== "kickoff") return;
    expect(r.isDM).toBe(true);
  });
});

describe("extractImageFiles", () => {
  it("keeps images (preferring the download URL), drops non-images, normalizes jpg, accepts HEIC", () => {
    const files = [
      { mimetype: "image/png", url_private_download: "https://d/1.png", url_private: "https://p/1.png", name: "1.png", size: 10 },
      { mimetype: "application/pdf", url_private: "https://p/doc.pdf", name: "doc.pdf" },
      { mimetype: "image/jpg", url_private: "https://p/2.jpg", name: "2.jpg" },
      // iPhone photos arrive as HEIC — now accepted (sharp converts them downstream).
      { mimetype: "image/heic", url_private: "https://p/IMG_0164.heic", name: "IMG_0164.heic" },
    ];
    const imgs = extractImageFiles(files);
    expect(imgs.map((i) => i.url)).toEqual(["https://d/1.png", "https://p/2.jpg", "https://p/IMG_0164.heic"]);
    expect(imgs[0].mimeType).toBe("image/png");
    expect(imgs[1].mimeType).toBe("image/jpeg"); // jpg normalized
    expect(imgs[2].mimeType).toBe("image/heic"); // HEIC kept; sharp handles conversion
  });

  it("returns [] for no files or a non-array", () => {
    expect(extractImageFiles(undefined)).toEqual([]);
    expect(extractImageFiles([])).toEqual([]);
    expect(extractImageFiles("nope")).toEqual([]);
  });
});

describe("buildFiledFilesMessage", () => {
  it("returns null when nothing was filed", () => {
    expect(buildFiledFilesMessage([])).toBeNull();
  });

  it("gives a detail line + a copyable code-block path per file", () => {
    const msg = buildFiledFilesMessage([
      { title: "Weekly Market Brief", kind: "brief", agent: "@radar", path: "00 Tethr/01 Briefs/2026-07-13 Weekly Market Brief.md" },
    ]);
    expect(msg).toContain("*Filed to your shared Drive*");
    expect(msg).toContain("*Weekly Market Brief*");
    expect(msg).toContain("Brief"); // friendly kind label
    expect(msg).toContain("@radar");
    // Path is inside a fenced code block for one-tap copy.
    expect(msg).toContain("```\n00 Tethr/01 Briefs/2026-07-13 Weekly Market Brief.md\n```");
  });

  it("pluralizes the header and labels multi-word kinds", () => {
    const msg = buildFiledFilesMessage([
      { title: "Post", kind: "blog_draft", path: "00 Tethr/04 Content/Blog Drafts/a.md" },
      { title: "ICP", kind: "icp_profile", path: "00 Tethr/06 Strategy/b.md" },
    ]);
    expect(msg).toContain("*Filed 2 files to your shared Drive*");
    expect(msg).toContain("Blog Draft");
    expect(msg).toContain("ICP Profile"); // icp normalized to uppercase
  });

  it("includes the content snippet + word count when provided", () => {
    const msg = buildFiledFilesMessage([
      {
        title: "Weekly Market Brief",
        kind: "brief",
        path: "00 Tethr/01 Briefs/x.md",
        snippet: "> Zanzibar bookings are up 40% quarter over quarter.\n> Malaria prophylaxis demand follows.",
        wordCount: 1860,
      },
    ]);
    expect(msg).toContain("~1,860 words");
    expect(msg).toContain("> Zanzibar bookings are up 40% quarter over quarter.");
    // Snippet sits between the detail line and the copyable path block.
    expect(msg!.indexOf("> Zanzibar")).toBeLessThan(msg!.indexOf("```"));
  });
});

describe("contentPreview", () => {
  it("returns opening lines as a quote block + a word count", () => {
    const body = [
      "# Cusco Altitude Guide",
      "",
      "Cusco sits at 11,152 feet, and most travelers feel it on day one.",
      "Acetazolamide taken the day before arrival cuts symptom rates roughly in half.",
      "This guide covers dosing, timing, and when to descend instead of medicate, plus the practical questions travelers actually ask before a Sacred Valley trip.",
    ].join("\n");
    const p = contentPreview(body);
    expect(p).not.toBeNull();
    expect(p!.snippet.split("\n").every((l) => l.startsWith("> "))).toBe(true);
    expect(p!.snippet).toContain("Cusco Altitude Guide");
    expect(p!.snippet).toContain("11,152 feet");
    expect(p!.wordCount).toBeGreaterThan(20);
  });

  it("returns null for empty or trivially short bodies", () => {
    expect(contentPreview("")).toBeNull();
    expect(contentPreview("Done.")).toBeNull();
  });

  it("caps line length and line count", () => {
    const long = `${"word ".repeat(120)}\n${"x".repeat(400)}\nthird line here\nfourth line never shows`;
    const p = contentPreview(long);
    expect(p).not.toBeNull();
    const lines = p!.snippet.split("\n");
    expect(lines.length).toBeLessThanOrEqual(3);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(122); // "> " + 120
    expect(p!.snippet).not.toContain("fourth line");
  });
});

describe("slack conversation continuity helpers", () => {
  it("keys a DM to one rolling conversation, a channel thread to its root", () => {
    expect(slackSourceKey({ channel: "D1", isDM: true, threadTs: "9.9" })).toBe("slack:im:D1");
    expect(slackSourceKey({ channel: "C1", threadTs: "1700.1" })).toBe("slack:C1:1700.1");
    // A channel message with no thread can't be keyed (avoid cross-talk).
    expect(slackSourceKey({ channel: "C1" })).toBeNull();
    expect(slackSourceKey({})).toBeNull();
  });

  it("detects a reset/wipe command that forces a fresh thread", () => {
    expect(isResetPhrase("new topic — how's SEO?")).toBe(true);
    expect(isResetPhrase("Start over")).toBe(true);
    expect(isResetPhrase("nevermind")).toBe(true);
    expect(isResetPhrase("wipe memory")).toBe(true);
    expect(isResetPhrase("clear the chat")).toBe(true);
    expect(isResetPhrase("forget everything")).toBe(true);
    expect(isResetPhrase("new chat")).toBe(true);
    // Not a reset: normal questions that merely contain a keyword mid-sentence.
    expect(isResetPhrase("what's our ad spend?")).toBe(false);
    expect(isResetPhrase("clearly we should ship this")).toBe(false);
    expect(isResetPhrase("can you reset expectations with the vendor?")).toBe(false);
  });

  it("recognizes 'clean up' / 'clean slate' as wipe commands", () => {
    expect(isResetPhrase("clean up")).toBe(true);
    expect(isResetPhrase("cleanup")).toBe(true);
    expect(isResetPhrase("clean slate")).toBe(true);
    expect(stripResetPhrase("clean up")).toBe("");
  });

  it("strips the reset command, leaving any real question that followed", () => {
    expect(stripResetPhrase("new topic — how's SEO?")).toBe("how's SEO?");
    expect(stripResetPhrase("reset")).toBe("");
    expect(stripResetPhrase("wipe memory")).toBe("");
    expect(stripResetPhrase("new topic: how are ads doing?")).toBe("how are ads doing?");
    expect(stripResetPhrase("forget everything, what's our CAC?")).toBe("what's our CAC?");
  });

  it("matches built-in commands but not lookalike questions", () => {
    expect(matchMetaCommand("help")).toBe("help");
    expect(matchMetaCommand("guide")).toBe("help");
    expect(matchMetaCommand("what can you do")).toBe("help");
    expect(matchMetaCommand("agents")).toBe("agents");
    expect(matchMetaCommand("team")).toBe("agents");
    // Reset is documented but handled by the wipe flow, not here.
    expect(matchMetaCommand("reset")).toBeNull();
    // A bare question that starts with an alias word must NOT trigger a command.
    expect(matchMetaCommand("who is our biggest competitor?")).toBeNull();
    expect(matchMetaCommand("clear expectations with the vendor")).toBeNull();
    // A slash signals intent → first-word matching is allowed.
    expect(matchMetaCommand("agents please", { firstWord: true })).toBe("agents");
  });

  it("renders a help guide listing every registered command", () => {
    const help = renderHelpMessage();
    expect(help).toContain("Tethr");
    for (const cmd of TETHR_COMMANDS) {
      expect(help, `guide lists ${cmd.usage}`).toContain(cmd.usage);
    }
  });

  it("treats a short yes as confirmation, but not a real message", () => {
    for (const yes of ["yes", "y", "Yep", "confirm", "do it", "ok", "sure", "wipe it"]) {
      expect(isAffirmative(yes), yes).toBe(true);
    }
    for (const no of ["no", "not yet", "yes but keep the Peru notes", "actually how are ads?"]) {
      expect(isAffirmative(no), no).toBe(false);
    }
  });

  it("chunks long answers on boundaries, short ones pass through whole", () => {
    expect(chunkSlackText("short answer")).toEqual(["short answer"]);
    expect(chunkSlackText("")).toEqual([]);
    const para = `${"a".repeat(2000)}\n\n${"b".repeat(2000)}`;
    const chunks = chunkSlackText(para, 2900);
    expect(chunks.length).toBe(2);
    expect(chunks.every((c) => c.length <= 2900)).toBe(true);
    expect(chunks[0]).toMatch(/^a+$/);
    expect(chunks[1]).toMatch(/^b+$/);
  });
});

describe("toSlackMrkdwn — GitHub Markdown → Slack mrkdwn", () => {
  it("turns headers into bold lines (no raw ##)", () => {
    expect(toSlackMrkdwn("## What I am")).toBe("*What I am*");
    expect(toSlackMrkdwn("### Deep\ntext")).toBe("*Deep*\ntext");
    expect(toSlackMrkdwn("## What I am")).not.toContain("#");
  });

  it("converts **bold**/__bold__ to *bold* and keeps _italic_", () => {
    expect(toSlackMrkdwn("I'm **@tethr.chat**, a bot")).toBe("I'm *@tethr.chat*, a bot");
    expect(toSlackMrkdwn("__strong__")).toBe("*strong*");
    expect(toSlackMrkdwn("_stays italic_")).toBe("_stays italic_");
    expect(toSlackMrkdwn("**bold**")).not.toContain("**");
  });

  it("renders a GFM table as bullets — never raw pipes", () => {
    const table = [
      "| Tool | What it does | Notes |",
      "|---|---|---|",
      "| drive_list | Lists files | Read-only |",
      "| web_fetch | Fetches pages | GET only |",
    ].join("\n");
    const out = toSlackMrkdwn(table);
    expect(out).not.toMatch(/\|/); // no table pipes survive
    expect(out).not.toMatch(/---/);
    expect(out).toContain("*drive_list*");
    expect(out).toContain("What it does: Lists files");
    expect(out).toContain("Notes: Read-only");
    expect(out.split("\n")).toHaveLength(2); // one bullet per data row
  });

  it("shows a markdown link as its text and its address, and converts list bullets", () => {
    // Phase 34: never a link under a label a model chose (security audit).
    expect(toSlackMrkdwn("see [the docs](https://x.com/y)")).toBe(
      "see the docs (https://x.com/y)",
    );
    expect(toSlackMrkdwn("- first\n- second")).toBe("•  first\n•  second");
    expect(toSlackMrkdwn("* star bullet")).toBe("•  star bullet");
  });

  it("turns a tethr page into a link to tethr's own address and a file into its words (phase 35)", () => {
    const before = process.env.PAPERCLIP_PUBLIC_URL;
    try {
      delete process.env.PAPERCLIP_PUBLIC_URL;
      expect(toSlackMrkdwn("decide it in [Needs you](/queue)")).toBe("decide it in Needs you");
      expect(toSlackMrkdwn("the plan is in [the plan](files/plans/q4.md)")).toBe("the plan is in the plan");
      process.env.PAPERCLIP_PUBLIC_URL = "https://tethr.example.com/";
      const out = toSlackMrkdwn("decide it in [Needs you](/queue) or [elsewhere](//evil.com)");
      expect(out).toBe("decide it in <https://tethr.example.com/queue|Needs you> or elsewhere (//evil.com)");
      // The link survives the last step before Slack; the other stays escaped text.
      expect(safeSlackText(out)).toContain("<https://tethr.example.com/queue|Needs you>");
    } finally {
      if (before === undefined) delete process.env.PAPERCLIP_PUBLIC_URL;
      else process.env.PAPERCLIP_PUBLIC_URL = before;
    }
  });

  it("drops horizontal rules and preserves code", () => {
    expect(toSlackMrkdwn("a\n\n---\n\nb")).toBe("a\n\nb");
    expect(toSlackMrkdwn("```\ncode **stays** raw\n```")).toContain("code **stays** raw");
    expect(toSlackMrkdwn("use `npm **run**` here")).toBe("use `npm **run**` here");
  });

  it("leaves already-clean Slack text untouched", () => {
    const clean = "Just a plain answer with _emphasis_ and a `code` bit.";
    expect(toSlackMrkdwn(clean)).toBe(clean);
  });
});

describe("slackDecisionIntent — approve/reject a staged item from the thread", () => {
  it("reads clear approvals", () => {
    for (const t of ["approve", "Approve", "approved", "accept", "confirm", "apply the rename", "approve it, thanks"]) {
      expect(slackDecisionIntent(t), t).toBe("approve");
    }
  });
  it("reads clear rejections", () => {
    for (const t of ["reject", "deny", "discard", "cancel", "decline it", "reject the change"]) {
      expect(slackDecisionIntent(t), t).toBe("reject");
    }
  });
  it("never takes a loose yes or no for a decision (phase 34, security audit M6)", () => {
    for (const t of ["ok", "okay", "yes", "yep", "sure", "do it", "go ahead", "ship it", "lgtm", "no", "nope", "nah"]) {
      expect(slackDecisionIntent(t), t).toBeNull();
    }
  });
  it("takes a long message or a question as a message, even when it opens with a decision word", () => {
    expect(slackDecisionIntent("approve, but change the headline to say travel health first")).toBeNull();
    expect(slackDecisionIntent("confirm the call with the clinic for Tuesday at three")).toBeNull();
    expect(slackDecisionIntent("approve?")).toBeNull();
  });
  it("does NOT treat a longer question as a decision", () => {
    expect(slackDecisionIntent("yes what's our ad spend this week?")).toBeNull();
    expect(slackDecisionIntent("no idea, can you check the drive?")).toBeNull();
    expect(slackDecisionIntent("rename @radar to Scout")).toBeNull();
    expect(slackDecisionIntent("how are we doing?")).toBeNull();
  });
});

describe("test-safety: the suite never posts to real Slack", () => {
  // Regression: a real SLACK_BOT_TOKEN was leaking into the test process via the
  // instance .env and the e2e notifications posted fixtures to the live #scout.
  it("slackConfigured() is false under test even when a token is set", () => {
    const saved = process.env.SLACK_BOT_TOKEN;
    process.env.SLACK_BOT_TOKEN = "xoxb-must-not-be-used-in-tests";
    try {
      expect(slackConfigured()).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.SLACK_BOT_TOKEN;
      else process.env.SLACK_BOT_TOKEN = saved;
    }
  });
  it("postSlackMessage() skips (never calls Slack) under test", async () => {
    const saved = process.env.SLACK_BOT_TOKEN;
    process.env.SLACK_BOT_TOKEN = "xoxb-must-not-be-used-in-tests";
    try {
      const r = await postSlackMessage({ text: "should never send" });
      expect(r.ok).toBe(false);
      expect(r.skipped).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.SLACK_BOT_TOKEN;
      else process.env.SLACK_BOT_TOKEN = saved;
    }
  });
});

describe("verifySlackSignature", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5";
  const timestamp = "1700000000";
  const rawBody = '{"type":"event_callback"}';
  const good =
    "v0=" +
    crypto.createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex");

  it("accepts a valid signature within the replay window", () => {
    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestamp,
        signature: good,
        rawBody,
        nowSeconds: Number(timestamp) + 10,
      }),
    ).toBe(true);
  });

  it("rejects a tampered body", () => {
    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestamp,
        signature: good,
        rawBody: rawBody + "x",
        nowSeconds: Number(timestamp) + 10,
      }),
    ).toBe(false);
  });

  it("rejects a stale timestamp (replay)", () => {
    expect(
      verifySlackSignature({
        signingSecret: secret,
        timestamp,
        signature: good,
        rawBody,
        nowSeconds: Number(timestamp) + 3600,
      }),
    ).toBe(false);
  });

  it("refuses every request when no signing secret is set (phase 34: the check used to be skipped)", () => {
    const saved = process.env.SLACK_SIGNING_SECRET;
    delete process.env.SLACK_SIGNING_SECRET;
    try {
      expect(
        verifySlackSignature({ timestamp, signature: good, rawBody, nowSeconds: Number(timestamp) + 10 }),
      ).toBe(false);
    } finally {
      if (saved !== undefined) process.env.SLACK_SIGNING_SECRET = saved;
    }
  });
});

describe("Slack thread approvals — only approvers can decide", () => {
  const roster = {
    tech: { name: "Frank", slackId: "UFRANK" },
    exec: { name: "Alec", slackId: "UALEC" },
    growth: { name: "Mark", slackId: "UMARK" },
  };

  it("carries the sender's Slack member id through interpretation", () => {
    const interp = interpretSlackEvent({
      type: "event_callback",
      event: { type: "message", channel_type: "im", channel: "D1", ts: "1.1", text: "approve", user: "UMARK" },
    });
    expect(interp.type).toBe("kickoff");
    expect(interp.type === "kickoff" && interp.userId).toBe("UMARK");
  });

  it("recognizes roster members by Slack id and names them", () => {
    expect(resolveSlackApprover(roster, "UMARK", "")).toEqual({ slackId: "UMARK", name: "Mark" });
    expect(resolveSlackApprover(roster, "UALEC", "")?.name).toBe("Alec");
  });

  it("accepts the env allowlist, with or without a name", () => {
    expect(resolveSlackApprover(roster, "UOPS", "UOPS:Ops lead, UX")).toEqual({ slackId: "UOPS", name: "Ops lead" });
    expect(resolveSlackApprover(roster, "UX", "UOPS:Ops lead, UX")).toEqual({ slackId: "UX", name: "UX" });
  });

  it("refuses anyone else, an unknown sender, and never matches blank roster ids", () => {
    const blank = {
      tech: { name: "Tech lead", slackId: "" },
      exec: { name: "Exec", slackId: "" },
      growth: { name: "Growth & Ops", slackId: "" },
    };
    expect(resolveSlackApprover(roster, "USTRANGER", "")).toBeNull();
    expect(resolveSlackApprover(roster, undefined, "")).toBeNull();
    expect(resolveSlackApprover(blank, "", "")).toBeNull();
    expect(resolveSlackApprover(blank, "USTRANGER", undefined)).toBeNull();
  });
});

describe("slack image downloads", () => {
  it("sends the bot token only to Slack's own file host", () => {
    expect(isSlackFileUrl("https://files.slack.com/files-pri/T1-F1/shot.png")).toBe(true);
    expect(isSlackFileUrl("https://files.enterprise.slack-gov.com/x.png")).toBe(true);
    expect(isSlackFileUrl("http://files.slack.com/x.png")).toBe(false);
    expect(isSlackFileUrl("https://files.slack.com.attacker.io/x.png")).toBe(false);
    expect(isSlackFileUrl("https://evilslack.com/x.png")).toBe(false);
    expect(isSlackFileUrl("not a url")).toBe(false);
  });
});
