// node --test gate/phone-gate.test.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { after, before, test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "phone-gate-"));
process.env.TETHR_GATE_HOME = home;

let seen = [];
const BIG = JSON.stringify({ runs: Array.from({ length: 200 }, (_, i) => ({ id: i, text: "tethr answered this one ".repeat(4) })) });
const upstream = http.createServer((req, res) => {
  seen.push({ method: req.method, url: req.url, headers: req.headers });
  const body = req.url.includes("/runs") ? BIG : '{"ok":true}';
  res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Set-Cookie": "x=1", "X-Powered-By": "Express", "Access-Control-Allow-Origin": "*" });
  res.end(body);
});

let gate, gatePort, mod;
const HOST = "phone.example";
const COMPANY = "0f0e0d0c-0b0a-4000-8000-000000000001";
const PASSWORD = "abcd-efgh-jkmn-pqrs-tuvw-xyzA-BCDE-FGHJ";
const PHONE = crypto.randomBytes(32).toString("base64url");

before(async () => {
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  process.env.TETHR_GATE_TARGET_PORT = String(upstream.address().port);
  mod = await import(`./phone-gate.mjs?t=${Date.now()}`);
  fs.writeFileSync(mod.__test.FILES.hash, mod.__test.hashPassword(PASSWORD) + "\n", { mode: 0o600 });
  gate = mod.createGate({ hosts: [HOST], lockout: new mod.Lockout(), target: { host: "127.0.0.1", port: upstream.address().port } });
  await new Promise((r) => gate.listen(0, "127.0.0.1", r));
  gatePort = gate.address().port;
});

after(() => {
  gate.close();
  upstream.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function call({ method = "GET", url = "/api/health", host = HOST, password = PASSWORD, phone = PHONE, headers = {}, port = gatePort } = {}) {
  return new Promise((resolve, reject) => {
    const h = { host, ...headers };
    if (password !== null) h.authorization = "Basic " + Buffer.from(`mark:${password}`).toString("base64");
    if (phone !== null) h["x-tethr-device"] = phone;
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: h }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: body && res.headers["content-encoding"] !== "gzip" ? JSON.parse(body) : null }));
    });
    req.on("error", reject);
    req.end();
  });
}

const devices = () => JSON.parse(fs.readFileSync(mod.__test.FILES.devices, "utf8"));

test("passwords are long, readable and random", () => {
  const a = mod.__test.newPassword();
  assert.match(a, /^([2-9a-zA-Z]{4}-){7}[2-9a-zA-Z]{4}$/);
  assert.doesNotMatch(a, /[01lIoO]/);
  assert.notEqual(a, mod.__test.newPassword());
});

test("only the addresses it was started for", async () => {
  const r = await call({ host: "localhost:3100" });
  assert.equal(r.status, 421);
  assert.equal(seen.length, 0);
});

test("no password, then a wrong one", async () => {
  assert.equal((await call({ password: null })).status, 401);
  const wrong = await call({ password: "nope", headers: { "x-forwarded-for": "198.51.100.1" } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, "Wrong password.");
  assert.equal(seen.length, 0);
});

test("the right password from a phone that isn't approved gets nothing", async () => {
  const r = await call();
  assert.equal(r.status, 403);
  assert.match(r.body.error, /isn't approved/);
  const noKey = await call({ phone: null });
  assert.equal(noKey.status, 403);
  assert.equal(seen.length, 0);
});

test("enrollment lets exactly one phone in, then closes", async () => {
  fs.writeFileSync(mod.__test.FILES.devices, JSON.stringify({ devices: [], enrollUntil: Date.now() + 60_000 }));
  const first = await call();
  assert.equal(first.status, 200);
  assert.equal(devices().devices.length, 1);
  assert.equal(devices().enrollUntil, 0);
  const other = await call({ phone: crypto.randomBytes(32).toString("base64url") });
  assert.equal(other.status, 403);
  assert.equal(devices().devices.length, 1);
  // The stored id is a hash, never the key itself.
  assert.ok(!fs.readFileSync(mod.__test.FILES.devices, "utf8").includes(PHONE));
});

test("what reaches tethr: only the headers the app needs, tethr's own host; and back only what the app reads", async () => {
  seen = [];
  const r = await call({
    url: `/api/tethr/${COMPANY}/needs-you`,
    headers: {
      cookie: "a=b", origin: "https://evil.example", "x-forwarded-for": "203.0.113.9", forwarded: "for=1.2.3.4",
      "x-paperclip-run-id": "run-1", "sec-fetch-site": "cross-site", "tailscale-user-login": "x@y", accept: "application/json",
    },
  });
  assert.equal(r.status, 200);
  const h = seen[0].headers;
  assert.equal(h.host, `localhost:${process.env.TETHR_GATE_TARGET_PORT}`);
  assert.equal(h.accept, "application/json");
  for (const k of ["authorization", "x-tethr-device", "cookie", "origin", "x-forwarded-for", "forwarded", "x-paperclip-run-id", "sec-fetch-site", "tailscale-user-login"]) assert.equal(h[k], undefined, k);
  for (const k of ["set-cookie", "x-powered-by", "access-control-allow-origin"]) assert.equal(r.headers[k], undefined, k);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["cache-control"], "no-store");
});

test("big answers reach the phone compressed; tethr itself is never asked to compress", async () => {
  seen = [];
  const url = `/api/tethr/${COMPANY}/chats/0f0e0d0c-0b0a-4000-8000-000000000002/runs?limit=60`;
  const raw = await new Promise((resolve, reject) => {
    const h = { host: HOST, authorization: "Basic " + Buffer.from(`mark:${PASSWORD}`).toString("base64"), "x-tethr-device": PHONE, "accept-encoding": "gzip, deflate, br" };
    http.get({ host: "127.0.0.1", port: gatePort, path: url, headers: h }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("end", () => resolve({ headers: res.headers, data: Buffer.concat(parts) }));
    }).on("error", reject);
  });
  assert.equal(raw.headers["content-encoding"], "gzip");
  assert.equal(raw.headers["content-length"], undefined);
  assert.ok(raw.data.length < BIG.length / 5, `${raw.data.length} of ${BIG.length}`);
  assert.equal(zlib.gunzipSync(raw.data).toString(), BIG);
  assert.equal(seen[0].headers["accept-encoding"], undefined);
  // A small answer, or a client that doesn't take gzip, goes as it is.
  const small = await call();
  assert.equal(small.headers["content-encoding"], undefined);
  assert.equal(small.body.ok, true);
});

test("paths must arrive plain, and only the checked path is passed on", async () => {
  const C = COMPANY;
  const tricks = [
    `/api/plugins/P/api/../../../tethr/${C}/chats`,
    `/api/tethr/${C}/env/../needs-you`,
    `/api/tethr/${C}/./needs-you`,
    `//evil/api/health`,
    `http://evil/api/health`,
    `/_plugins/x/ui/a/../../../../api/health`,
    `/api/tethr/${C}\\needs-you`,
    `/api/tethr/${C}/needs-you#x`,
    `/api/tethr/${C}/%6eeeds-you`,
    `/api/tethr/${C}/fsdrive/list?mount=ext:abc&path=`,
    `/api/tethr/${C}/fsdrive/list?mount=mirror&mount=ext:abc`,
    `/api/tethr/${C}/fsdrive/raw?path=a.png`,
  ];
  for (const url of tricks) assert.equal(mod.routeTarget(url.includes("plugins") || url.includes("chats") ? "POST" : "GET", url), null, url);
  assert.equal(mod.routeTarget("GET", `/api/tethr/${C}/fsdrive/read?mount=mirror&path=01%20Briefs%2Fa.md`), `/api/tethr/${C}/fsdrive/read?mount=mirror&path=01%20Briefs%2Fa.md`);
  seen = [];
  for (const url of [`/api/tethr/${C}/env/../needs-you`, `/api/plugins/P/api/../../../tethr/${C}/chats`]) {
    assert.equal((await call({ method: url.includes("plugins") ? "POST" : "GET", url })).status, 404, url);
  }
  assert.equal(seen.length, 0);
  const ok = `/api/tethr/${C}/chats/0f0e0d0c-0b0a-4000-8000-000000000002/runs?limit=60`;
  assert.equal((await call({ url: ok })).status, 200);
  assert.equal(seen[0].url, ok);
});

test("every route the iPhone app calls passes the gate, and the gate allows nothing the app doesn't call", () => {
  const swift = fs.readFileSync(new URL("../Tethr/API/LiveBackend.swift", import.meta.url), "utf8");
  const calls = [...swift.matchAll(/http\.(get|send|call|data)\((?:"([A-Z]+)",\s*)?"([^"]+)"/g)];
  const raw = swift.match(/http\.(get|send|call|data)\(/g) ?? [];
  assert.ok(calls.length > 20, "found the app's calls");
  assert.equal(calls.length, raw.length, "a call whose path this test can't read: keep paths as plain string literals");
  const used = new Set();
  for (const [, , method = "GET", path] of calls) {
    const url = "/api" + path.replace(/\\\(t\)/g, `/tethr/${COMPANY}`).replace(/\\\([^)]*\)\)?/g, "x");
    assert.ok(!url.includes("\\("), `unread interpolation in ${path}`);
    const withQuery = url.includes("/fsdrive/") ? `${url}?mount=mirror&path=a` : url;
    assert.ok(mod.routeAllowed(method, withQuery), `${method} ${url} (LiveBackend) is refused by the gate`);
    mod.__test.ROUTES.forEach((r, i) => { if (r.method === method && r.re.test(url)) used.add(i); });
  }
  mod.__test.ROUTES.forEach((r, i) => assert.ok(used.has(i), `the gate allows ${r.method} ${r.re} but the app never calls it`));
  // The one delete the app makes: a side chat off the list (it stays in tethr).
  const deletes = mod.__test.ROUTES.filter((r) => r.method === "DELETE");
  assert.equal(deletes.length, 1);
  assert.ok(String(deletes[0].re).includes("chats"), String(deletes[0].re));
});

test("only the app's own routes pass", async () => {
  seen = [];
  const refused = [
    ["GET", `/api/tethr/${COMPANY}/env`],
    ["POST", `/api/tethr/${COMPANY}/env/reveal`],
    ["POST", "/api/tethr/seed"],
    ["POST", "/api/tethr/admin/reset"],
    ["POST", `/api/tethr/${COMPANY}/fsdrive/archive`],
    ["DELETE", `/api/tethr/${COMPANY}/chat-turns/abc`],
    ["GET", `/api/tethr/${COMPANY}/chats/%2e%2e/runs`],
    ["GET", `/api/tethr/${COMPANY}/chats/a/../../env`],
    ["GET", "/"],
  ];
  for (const [method, url] of refused) assert.equal((await call({ method, url })).status, 404, `${method} ${url}`);
  assert.equal(seen.length, 0);
  const allowed = [
    ["GET", `/api/tethr/${COMPANY}/chats/0f0e0d0c-0b0a-4000-8000-000000000002/runs?limit=60`],
    ["POST", `/api/tethr/${COMPANY}/outputs/abc/decide`],
    ["PATCH", `/api/tethr/${COMPANY}/chat-turns/abc`],
    ["POST", `/api/tethr/${COMPANY}/team/%40paid-search/pause`],
    ["GET", `/api/tethr/${COMPANY}/fsdrive/read?mount=mirror&path=01%20Briefs%2Fa.md`],
  ];
  for (const [method, url] of allowed) assert.equal((await call({ method, url })).status, 200, `${method} ${url}`);
});

test("wrong passwords lock out, per address and everywhere", () => {
  let t = 0;
  const limits = {
    perAddress: { failures: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
    everywhere: { failures: 30, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  };
  const lock = new mod.Lockout(limits, () => t);
  for (let i = 0; i < 4; i++) lock.fail("a");
  assert.equal(lock.wait("a"), 0);
  lock.fail("a");
  assert.equal(lock.wait("a"), 15 * 60_000);
  assert.equal(lock.wait("b"), 0);
  t += 15 * 60_000;
  assert.equal(lock.wait("a"), 0);
  // Rotating addresses doesn't help: 30 failures anywhere lock every new sign-in.
  for (let i = 0; i < 30; i++) lock.fail(`x${i}`);
  assert.ok(lock.wait("fresh") > 0);
});

test("a locked-out address is told how long; the tunnel's own address counts, not the caller's", async () => {
  const stranger = crypto.randomBytes(32).toString("base64url");
  for (let i = 0; i < 5; i++) await call({ password: "nope", phone: stranger, headers: { "x-forwarded-for": "198.51.100.7" } });
  const locked = await call({ password: "nope", phone: stranger, headers: { "x-forwarded-for": "198.51.100.7" } });
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers["retry-after"]) > 0);
  // The tunnel's own address is the last entry; a caller can't pick another by sending its own.
  const spoofed = await call({ password: "nope", phone: stranger, headers: { "x-forwarded-for": "10.0.0.1, 198.51.100.7" } });
  assert.equal(spoofed.status, 429);
  // The approved phone, from that same address, is not locked out by a stranger's mistakes.
  assert.equal((await call({ headers: { "x-forwarded-for": "198.51.100.7" } })).status, 200);
});

test("the internet can't lock the owner out, even after the gate restarts", async () => {
  const everywhere = new mod.Lockout();
  for (let i = 0; i < 30; i++) everywhere.fail(`203.0.113.${i}`);
  assert.ok(everywhere.wait("anyone") > 0);
  // A fresh gate (nothing trusted yet), the whole internet locked: the approved phone still gets in.
  const fresh = mod.createGate({ hosts: [HOST], lockout: everywhere, target: { host: "127.0.0.1", port: upstream.address().port } });
  await new Promise((r) => fresh.listen(0, "127.0.0.1", r));
  try {
    assert.equal((await call({ port: fresh.address().port })).status, 200);
    // Its own wrong passwords lock that phone alone.
    for (let i = 0; i < 5; i++) await call({ port: fresh.address().port, password: "nope" });
    assert.equal((await call({ port: fresh.address().port, password: "nope" })).status, 429);
  } finally {
    fresh.close();
  }
});

test("a new password ends every trusted sign-in at once, without a restart", async () => {
  assert.equal((await call()).status, 200);
  const next = "zzzz-zzzz-zzzz-zzzz-zzzz-zzzz-zzzz-zzzz";
  const before = fs.readFileSync(mod.__test.FILES.hash, "utf8");
  fs.writeFileSync(mod.__test.FILES.hash, mod.__test.hashPassword(next) + "\n", { mode: 0o600 });
  try {
    const old = await call();
    assert.equal(old.status, 401);
    assert.equal((await call({ password: next })).status, 200);
  } finally {
    fs.writeFileSync(mod.__test.FILES.hash, before, { mode: 0o600 });
  }
});

test("a phone forgotten on the Mac is refused at once, even though it was trusted", async () => {
  assert.equal((await call()).status, 200);
  const saved = fs.readFileSync(mod.__test.FILES.devices, "utf8");
  fs.writeFileSync(mod.__test.FILES.devices, JSON.stringify({ devices: [], enrollUntil: 0 }));
  try {
    assert.equal((await call()).status, 403);
  } finally {
    fs.writeFileSync(mod.__test.FILES.devices, saved);
  }
});

test("too big either way: a request over its size never reaches tethr, an answer over its size is cut off", async () => {
  const small = mod.createGate({ hosts: [HOST], lockout: new mod.Lockout(), target: { host: "127.0.0.1", port: upstream.address().port }, sizes: { body: 1024, answer: 4096 } });
  await new Promise((r) => small.listen(0, "127.0.0.1", r));
  const port = small.address().port;
  try {
    seen = [];
    const auth = { host: HOST, authorization: "Basic " + Buffer.from(`mark:${PASSWORD}`).toString("base64"), "x-tethr-device": PHONE };
    const send = (headers, body) => new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: `/api/tethr/${COMPANY}/chats/attachments`, headers: { ...auth, "content-type": "application/octet-stream", ...headers } }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", (e) => (e.code === "ECONNRESET" || e.code === "EPIPE" ? resolve("reset") : reject(e)));
      req.end(body);
    });
    // Its size said up front: refused at once, tethr never asked.
    assert.equal(await send({ "content-length": "2048" }, Buffer.alloc(2048)), 413);
    assert.equal(seen.length, 0);
    // Sent without its size: refused once it passes the limit.
    const chunked = await send({ "transfer-encoding": "chunked" }, Buffer.alloc(4096));
    assert.ok(chunked === 413 || chunked === "reset", String(chunked));
    // An answer over its size doesn't arrive whole.
    const answer = await new Promise((resolve) => {
      http.get({ host: "127.0.0.1", port, path: `/api/tethr/${COMPANY}/chats/0f0e0d0c-0b0a-4000-8000-000000000002/runs?limit=60`, headers: auth }, (res) => {
        let got = 0;
        res.on("data", (c) => (got += c.length));
        res.on("end", () => resolve(got));
        res.on("error", () => resolve(got));
        res.on("close", () => resolve(got));
      }).on("error", () => resolve(-1));
    });
    assert.ok(answer < BIG.length, `${answer} of ${BIG.length}`);
    // Under the limits, as before.
    assert.equal(mod.__test.SIZES.body, 25 * 1024 * 1024);
  } finally {
    small.close();
  }
});
