#!/usr/bin/env node
// tethr phone gate: lets the tethr iPhone app reach tethr on this Mac from anywhere, without
// opening tethr itself to the network. tethr listens only on 127.0.0.1:3100 and treats every
// request that reaches it as the owner, so this gate is the only door, and it checks three things
// on every request before passing it on:
//
//   1. The address: only the public host it was started for (the ngrok or Tailscale name).
//   2. The password: HTTP Basic, user "mark", a long random password. Only a scrypt hash is kept
//      on disk. Wrong passwords lock out: 5 from one address in 15 minutes locks that address for
//      15 minutes; 30 from anywhere in an hour locks every new sign-in for an hour.
//   3. The phone: the app sends a random key that lives only in that phone's keychain
//      (X-Tethr-Device). Only approved phones get in, even with the right password. A new phone is
//      approved only while enrollment is open (`enroll`), and the first one to sign in takes it.
//
// It also passes only the routes the iPhone app uses: tethr's environment page, resets, seeding,
// hooks and file moves are refused here whatever the password.
//
// Secrets live in ~/.tethr-phone-gate (mode 700; TETHR_GATE_HOME overrides it): password.hash,
// devices.json, gate.log. Nothing secret is ever printed or logged.
//
// Usage:
//   node phone-gate.mjs set-password        new password -> clipboard and the login keychain
//   node phone-gate.mjs copy-password       put it on the clipboard again
//   node phone-gate.mjs enroll [minutes]    let one new phone in (default 30 minutes)
//   node phone-gate.mjs devices             approved phones
//   node phone-gate.mjs forget <id|all>     remove a phone
//   node phone-gate.mjs serve <host>[,<host>] [port]   run the gate (default port 3210)
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const HOME = process.env.TETHR_GATE_HOME || path.join(os.homedir(), ".tethr-phone-gate");
const FILES = {
  hash: path.join(HOME, "password.hash"),
  devices: path.join(HOME, "devices.json"),
  log: path.join(HOME, "gate.log"),
};
const USER = "mark";
const TARGET = { host: "127.0.0.1", port: Number(process.env.TETHR_GATE_TARGET_PORT || 3100) };
const KEYCHAIN_SERVICE = "tethr phone gate";

const LIMITS = {
  perAddress: { failures: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 },
  everywhere: { failures: 30, windowMs: 60 * 60_000, lockMs: 60 * 60_000 },
  // (An approved phone's wrong passwords count against that phone alone: PHONE_LIMITS.)
  // A password that checked out stays trusted (in memory only) so scrypt doesn't run per request.
  trustedMs: 12 * 60 * 60_000,
};

/** The most the gate passes each way. tethr takes files of at most 20 MB, one per request; nothing
 * the app reads is anywhere near 50 MB. A request over its size is refused (413) before tethr sees it;
 * an answer over its size is cut off, so a runaway answer can't run up the phone's data. */
const SIZES = { body: 25 * 1024 * 1024, answer: 50 * 1024 * 1024 };

/** An approved phone's own lockout: 5 wrong passwords in 15 minutes lock that phone for 15 minutes.
 * Nothing it does counts against anyone else. */
const PHONE_LIMITS = {
  perAddress: LIMITS.perAddress,
  everywhere: { failures: Infinity, windowMs: 0, lockMs: 0 },
};

// ---- storage ---------------------------------------------------------------------------------

function ensureHome() {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.chmodSync(HOME, 0o700);
}

function writePrivate(file, text) {
  ensureHome();
  const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readDevices() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILES.devices, "utf8"));
    return { devices: Array.isArray(parsed.devices) ? parsed.devices : [], enrollUntil: Number(parsed.enrollUntil) || 0 };
  } catch {
    return { devices: [], enrollUntil: 0 };
  }
}

function writeDevices(state) {
  writePrivate(FILES.devices, JSON.stringify(state, null, 2) + "\n");
}

function log(line) {
  try {
    ensureHome();
    fs.appendFileSync(FILES.log, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch {}
}

// ---- password --------------------------------------------------------------------------------

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function readHash() {
  try {
    const [kind, N, r, p, salt, hash] = fs.readFileSync(FILES.hash, "utf8").trim().split("$");
    if (kind !== "scrypt") return null;
    return { N: Number(N), r: Number(r), p: Number(p), salt: Buffer.from(salt, "base64"), hash: Buffer.from(hash, "base64") };
  } catch {
    return null;
  }
}

function checkPassword(stored, password) {
  const got = crypto.scryptSync(password, stored.salt, stored.hash.length, { N: stored.N, r: stored.r, p: stored.p, maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(got, stored.hash);
}

/** 8 groups of 4 from an alphabet with no look-alikes (0/O, 1/l/I): about 185 bits. */
function newPassword() {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
  const chars = [];
  while (chars.length < 32) {
    const byte = crypto.randomBytes(1)[0];
    if (byte < Math.floor(256 / alphabet.length) * alphabet.length) chars.push(alphabet[byte % alphabet.length]);
  }
  return chars.join("").match(/.{4}/g).join("-");
}

// ---- devices ---------------------------------------------------------------------------------

const deviceId = (key) => crypto.createHash("sha256").update(key).digest("hex");
const shortId = (id) => id.slice(0, 8);
const DEVICE_KEY = /^[A-Za-z0-9_-]{43,128}$/;

// ---- what passes -------------------------------------------------------------------------------

const COMPANY = "[0-9a-fA-F-]{36}";
const SEG = "[^/?#]+";
/** The iPhone app's routes, method by method. Anything else is refused before it reaches tethr. */
const ROUTES = [
  ["GET", "/api/health"],
  ["GET", "/api/companies"],
  ["GET", `/api/tethr/${COMPANY}/(chats|needs-you|notifications|team|throttle|goals|growth|people|memory/notes)`],
  ["GET", `/api/tethr/${COMPANY}/chats/${SEG}/runs`],
  ["GET", `/api/tethr/${COMPANY}/fsdrive/(list|read|raw)`],
  ["POST", `/api/tethr/${COMPANY}/(chats|chats/attachments|throttle|notifications/read-all)`],
  ["POST", `/api/tethr/${COMPANY}/chats/${SEG}/(messages|reset)`],
  ["POST", `/api/tethr/${COMPANY}/chats/cards/${SEG}/dismiss`],
  ["POST", `/api/tethr/${COMPANY}/chat-turns/${SEG}/stop`],
  ["PATCH", `/api/tethr/${COMPANY}/chat-turns/${SEG}`],
  ["DELETE", `/api/tethr/${COMPANY}/chats/${SEG}`],
  ["POST", `/api/tethr/${COMPANY}/outputs/${SEG}/(decide|comment)`],
  ["POST", `/api/tethr/${COMPANY}/questions/${SEG}/answer`],
  ["POST", `/api/tethr/${COMPANY}/checklists/${SEG}/(dismiss|steps/${SEG})`],
  ["POST", `/api/tethr/${COMPANY}/notifications/${SEG}/read`],
  ["POST", `/api/tethr/${COMPANY}/team/${SEG}/pause`],
].map(([method, pattern]) => ({ method, re: new RegExp(`^${pattern}$`) }));

/** The path to pass on to tethr for this request, or null when it isn't one of the app's routes.
 * The path must arrive already in its plain form (no `..` or `.` segments, no doubled or back
 * slashes, no encoded slashes or dots), and only what was checked is passed on: never the raw
 * request line, which a server behind could read differently. */
export function routeTarget(method, url) {
  const raw = String(url ?? "");
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("#")) return null;
  const rawPath = raw.split("?")[0];
  if (/\\|\/\/|%2f|%2e|%5c/i.test(rawPath)) return null;
  if (rawPath.split("/").some((seg) => seg === "." || seg === "..")) return null;
  let u;
  try {
    u = new URL(raw, "http://gate");
  } catch {
    return null;
  }
  if (u.pathname !== rawPath) return null;
  if (!ROUTES.some((r) => r.method === method && r.re.test(u.pathname))) return null;
  // The Drive: only tethr's own shared folder, the one the app shows.
  if (u.pathname.includes("/fsdrive/")) {
    const mounts = u.searchParams.getAll("mount");
    if (mounts.length !== 1 || mounts[0] !== "mirror") return null;
  }
  return u.pathname + u.search;
}

export const routeAllowed = (method, url) => routeTarget(method, url) !== null;

// ---- lockout ---------------------------------------------------------------------------------

export class Lockout {
  constructor(limits = LIMITS, now = () => Date.now()) {
    this.limits = limits;
    this.now = now;
    this.byAddress = new Map();
    this.all = { failures: [], lockedUntil: 0 };
  }
  #prune(entry, windowMs) {
    const since = this.now() - windowMs;
    entry.failures = entry.failures.filter((t) => t > since);
  }
  /** Milliseconds until `address` may try again, or 0. */
  wait(address) {
    const t = this.now();
    const a = this.byAddress.get(address);
    return Math.max(0, (a?.lockedUntil ?? 0) - t, this.all.lockedUntil - t);
  }
  fail(address) {
    const t = this.now();
    const a = this.byAddress.get(address) ?? { failures: [], lockedUntil: 0 };
    a.failures.push(t);
    this.#prune(a, this.limits.perAddress.windowMs);
    if (a.failures.length >= this.limits.perAddress.failures) {
      a.lockedUntil = t + this.limits.perAddress.lockMs;
      a.failures = [];
    }
    this.byAddress.set(address, a);
    this.all.failures.push(t);
    this.#prune(this.all, this.limits.everywhere.windowMs);
    if (this.all.failures.length >= this.limits.everywhere.failures) {
      this.all.lockedUntil = t + this.limits.everywhere.lockMs;
      this.all.failures = [];
    }
  }
}

// ---- the gate --------------------------------------------------------------------------------

function json(res, status, error, extra = {}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra });
  res.end(JSON.stringify({ error }));
}

/** Who is asking, for the lockout: the address the tunnel itself saw (it appends it last; anything
 * before it was sent by the caller and proves nothing), else the socket. */
function addressOf(req) {
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").pop().trim();
  return forwarded || req.socket.remoteAddress || "unknown";
}

function parseBasic(header) {
  const auth = String(header ?? "");
  if (!auth.startsWith("Basic ")) return null;
  const raw = Buffer.from(auth.slice(6), "base64").toString("utf8");
  const at = raw.indexOf(":");
  if (at < 0) return null;
  return { user: raw.slice(0, at), password: raw.slice(at + 1) };
}

/** Whether to gzip this answer for the phone: it accepts gzip, and the answer is text of some size. */
function compresses(req, up) {
  if (!/\bgzip\b/i.test(String(req.headers["accept-encoding"] ?? ""))) return false;
  if (req.method === "HEAD" || up.statusCode === 204 || up.statusCode === 304) return false;
  if (!/^(application\/json|text\/)/i.test(String(up.headers["content-type"] ?? ""))) return false;
  const length = Number(up.headers["content-length"] ?? NaN);
  return !(length < 1024);
}

export function createGate({ hosts, lockout = new Lockout(), phoneLockout = new Lockout(PHONE_LIMITS), target = TARGET, sizes = SIZES }) {
  const allowedHosts = new Set(hosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  // A password that checked out, for one phone, under the password the gate has now: changing the
  // password (set-password) ends every trust at once, without restarting the gate.
  const trusted = new Map(); // sha256(stored hash, authorization header, phone id) -> trusted until
  const trustKey = (stored, header, id) =>
    crypto.createHash("sha256").update(stored.salt).update(stored.hash).update(`\0${header}\0${id}`).digest("hex");

  function check(req) {
    const host = String(req.headers.host ?? "").trim().toLowerCase();
    if (!allowedHosts.has(host)) return { status: 421, error: "Wrong address." };
    const path = routeTarget(req.method, req.url);
    if (!path) return { status: 404, error: "The tethr app doesn't use that here." };

    const deviceKey = String(req.headers["x-tethr-device"] ?? "");
    if (!DEVICE_KEY.test(deviceKey)) return { status: 403, error: "Only the tethr iPhone app can sign in here." };
    const id = deviceId(deviceKey);
    const state = readDevices();
    const approved = state.devices.some((d) => d.id === id);

    const stored = readHash();
    if (!stored) return { status: 503, error: "The gate has no password yet. On the Mac run: node phone-gate.mjs set-password" };
    const header = String(req.headers.authorization ?? "");
    const key = trustKey(stored, header, id);
    if (!((trusted.get(key) ?? 0) > Date.now())) {
      // An approved phone has its own lockout (its key can't be guessed), so wrong passwords from
      // the rest of the internet never lock its owner out. Everyone else shares the address and
      // everywhere limits.
      const address = addressOf(req);
      const lock = approved ? phoneLockout : lockout;
      const who = approved ? `phone:${id}` : address;
      const wait = lock.wait(who);
      if (wait > 0) return { status: 429, error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60_000)} minutes.`, retry: Math.ceil(wait / 1000) };
      const basic = parseBasic(header);
      if (!basic || basic.user !== USER || !checkPassword(stored, basic.password)) {
        if (basic) {
          lock.fail(who);
          log(`wrong password from ${approved ? `phone ${shortId(id)}` : address}`);
        }
        return { status: 401, error: basic ? "Wrong password." : "Password needed." };
      }
      if (!approved) {
        if (!(state.enrollUntil > Date.now())) {
          log(`right password, unknown phone ${shortId(id)} from ${address}`);
          return { status: 403, error: "This phone isn't approved for this tethr. On the Mac run: node phone-gate.mjs enroll, then try again." };
        }
        state.devices.push({ id, addedAt: new Date().toISOString() });
        state.enrollUntil = 0;
        writeDevices(state);
        log(`approved phone ${shortId(id)} from ${address}`);
      }
      // Trusted only once both the password and the phone checked out.
      trusted.set(key, Date.now() + LIMITS.trustedMs);
    } else if (!approved) {
      // Trusted earlier, since forgotten (`forget`): refused at once.
      return { status: 403, error: "This phone isn't approved for this tethr. On the Mac run: node phone-gate.mjs enroll, then try again." };
    }
    return { path };
  }

  // tethr answers only its own host name and treats loopback requests as the owner, so only the few
  // headers the app's requests need are passed on (nothing that could speak for someone else).
  // tethr always answers uncompressed (accept-encoding isn't passed on); the gate compresses text for
  // the phone itself, since a chat's refresh is hundreds of kilobytes of JSON and the phone may be on
  // a slow network.
  const PASS_IN = ["accept", "accept-language", "content-type", "content-length", "transfer-encoding", "user-agent", "if-none-match"];
  const PASS_OUT = ["content-type", "content-length", "content-disposition", "etag", "last-modified", "retry-after"];
  const pick = (headers, names) => Object.fromEntries(names.filter((h) => headers[h] !== undefined).map((h) => [h, headers[h]]));

  const server = http.createServer((req, res) => {
    const result = check(req);
    if (!result.path) {
      return json(res, result.status, result.error, {
        ...(result.status === 401 ? { "WWW-Authenticate": 'Basic realm="tethr", charset="UTF-8"' } : {}),
        ...(result.retry ? { "Retry-After": String(result.retry) } : {}),
      });
    }
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > sizes.body) {
      req.resume();
      return json(res, 413, "That file is too big to send to tethr.");
    }
    const headers = { ...pick(req.headers, PASS_IN), host: `localhost:${target.port}` };
    const upstream = http.request({ ...target, method: req.method, path: result.path, headers }, (up) => {
      // An answer bigger than any the app reads is cut off.
      let answered = 0;
      up.on("data", (chunk) => {
        answered += chunk.length;
        if (answered > sizes.answer) {
          up.destroy();
          res.destroy();
        }
      });
      const out = { ...pick(up.headers, PASS_OUT), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
      if (compresses(req, up)) {
        delete out["content-length"];
        res.writeHead(up.statusCode ?? 502, { ...out, "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
        up.pipe(zlib.createGzip({ level: 5 })).pipe(res);
      } else {
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      }
    });
    upstream.on("error", () => {
      if (!res.headersSent) json(res, 502, "tethr isn't answering on the Mac.");
      else res.end();
    });
    // The phone went away: stop asking tethr.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    // A body sent without its size (chunked) is counted as it comes.
    let sent = 0;
    req.on("data", (chunk) => {
      sent += chunk.length;
      if (sent > sizes.body) {
        upstream.destroy();
        req.unpipe(upstream);
        if (!res.headersSent) json(res, 413, "That file is too big to send to tethr.");
        req.destroy();
      }
    });
    req.pipe(upstream);
  });
  // The app polls; nothing here needs a websocket.
  server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 404 Not Found\r\n\r\n"));
  server.maxConnections = 64;
  server.headersTimeout = 20_000;
  server.requestTimeout = 120_000;
  return server;
}

// ---- commands --------------------------------------------------------------------------------

function setPassword() {
  const password = newPassword();
  writePrivate(FILES.hash, hashPassword(password) + "\n");
  let saved = [];
  try {
    execFileSync("pbcopy", [], { input: password });
    saved.push("copied to the clipboard (paste it on the iPhone with Universal Clipboard)");
  } catch {}
  try {
    // Through stdin (`security -i`), so the password never shows in the process list. The password
    // alphabet has no quotes, spaces or backslashes.
    execFileSync("security", ["-i"], { input: `add-generic-password -U -a ${USER} -s "${KEYCHAIN_SERVICE}" -w ${password}\n`, stdio: ["pipe", "ignore", "ignore"] });
    saved.push(`saved in the login keychain as "${KEYCHAIN_SERVICE}" (Keychain Access)`);
  } catch {}
  log("password changed");
  console.log(`New gate password set. It is ${saved.length ? saved.join(", and ") : "NOT saved anywhere: run this again"}.`);
  console.log("It isn't shown here. Every phone signed in with the old one is refused from its next request.");
}

/** Copies the password back to the clipboard from the login keychain (for a second phone or a
 * clipboard that has moved on). Never prints it. */
function copyPassword() {
  try {
    const password = execFileSync("security", ["find-generic-password", "-a", USER, "-s", KEYCHAIN_SERVICE, "-w"]).toString().trim();
    execFileSync("pbcopy", [], { input: password });
    console.log("The gate password is on the clipboard.");
  } catch {
    console.log(`No gate password in the login keychain. Run: node phone-gate.mjs set-password`);
    process.exitCode = 1;
  }
}

function enroll(minutes = 30) {
  const state = readDevices();
  state.enrollUntil = Date.now() + minutes * 60_000;
  writeDevices(state);
  log(`enrollment open for ${minutes} minutes`);
  console.log(`For the next ${minutes} minutes, the first phone that signs in with the password is approved. Then it closes.`);
}

function devices() {
  const state = readDevices();
  if (!state.devices.length) console.log("No phones approved yet.");
  for (const d of state.devices) console.log(`${shortId(d.id)}  approved ${d.addedAt}`);
  if (state.enrollUntil > Date.now()) console.log(`Enrollment open until ${new Date(state.enrollUntil).toLocaleTimeString()}.`);
}

function forget(which) {
  const state = readDevices();
  const before = state.devices.length;
  if (which !== "all" && !/^[0-9a-f]{8,64}$/.test(String(which ?? ""))) {
    console.log("Name the phone by its id (at least 8 characters, from: node phone-gate.mjs devices), or say all.");
    process.exitCode = 1;
    return;
  }
  state.devices = which === "all" ? [] : state.devices.filter((d) => !d.id.startsWith(which));
  state.enrollUntil = 0;
  writeDevices(state);
  log(`forgot ${before - state.devices.length} phone(s)`);
  console.log(`Removed ${before - state.devices.length} phone(s).`);
}

function serve(hostsArg, port = "3210") {
  if (!hostsArg) throw new Error("usage: node phone-gate.mjs serve <host>[,<host>] [port]");
  if (!readHash()) console.warn("No password yet: every request is refused until you run set-password.");
  const hosts = hostsArg.split(",");
  const server = createGate({ hosts });
  server.listen(Number(port), "127.0.0.1", () => {
    console.log(`phone gate for ${hosts.join(", ")} on http://127.0.0.1:${port} -> ${TARGET.host}:${TARGET.port}`);
    log(`serving ${hosts.join(", ")} on ${port}`);
  });
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (isMain) {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "set-password": setPassword(); break;
    case "copy-password": copyPassword(); break;
    case "enroll": enroll(Number(args[0]) || 30); break;
    case "devices": devices(); break;
    case "forget": forget(args[0]); break;
    case "serve": serve(args[0], args[1]); break;
    default:
      console.log("usage: node phone-gate.mjs set-password | copy-password | enroll [minutes] | devices | forget <id|all> | serve <host>[,<host>] [port]");
      process.exitCode = command ? 1 : 0;
  }
}

export const __test = { ROUTES, hashPassword, newPassword, deviceId, FILES, SIZES };
