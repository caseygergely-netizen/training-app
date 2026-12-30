#!/usr/bin/env node
/**
 * Coaches' Corner bridge — the bot-side half of the Corner automation.
 *
 * Talks to Firestore over REST: redeem a link code, fetch new Corner
 * posts, stamp read acknowledgements, post/reply as the coach. The
 * judgement (what deserves a reply) stays with the agent running the
 * check-in; this script is only the hands.
 *
 * No-sign-in mode (Dec 8, 2026 — Casey: four-person friends league, no
 * secrets in the data): the database rules no longer require auth, so
 * the bot does NOT need a Firebase Auth account or password. signIn()
 * is best-effort — it tries the configured bot account if one exists
 * and silently carries on without a token if it fails. Identity comes
 * from state.json (athleteId saved at redeem time) and config.json
 * (coachName), never from the Auth uid. A bot that was linked before
 * the change keeps working untouched; a fresh bot needs only apiKey,
 * projectId and coachName in config.json.
 *
 * Usage:
 *   node nyx-bridge.mjs whoami
 *   node nyx-bridge.mjs redeem <LINKCODE>
 *   node nyx-bridge.mjs fetch [--limit 50]        # posts newer than the watermark, JSON
 *   node nyx-bridge.mjs ack <postId> [postId...]  # stamp 👀 reads
 *   node nyx-bridge.mjs flags                     # open session-review flags, JSON
 *   node nyx-bridge.mjs post --topic calibration --body "..."
 *   node nyx-bridge.mjs reply <parentPostId> --body "..."
 *   node nyx-bridge.mjs mark                      # advance the watermark to now
 *   node nyx-bridge.mjs sessions [--limit N] [--since ISO]  # new league sessions with stored vs expected points
 *   node nyx-bridge.mjs flag <sessionId> --reason "..."    # raise a session-review flag as the bot
 *   node nyx-bridge.mjs post-session --file block.json     # post a confirmed session for your athlete
 *   node nyx-bridge.mjs mark-sessions           # advance the sessions watermark to now
 *   node nyx-bridge.mjs trophy-slot get           # read appState/trophyCombined
 *   node nyx-bridge.mjs trophy-slot set --json '{"url":"https://…","athleteId":"…","cupLevel":6,"statueTier":1}'
 *   node nyx-bridge.mjs trophy-slot clear         # delete the combined statue+trophy slot
 *   node nyx-bridge.mjs season-video get|set|clear # coronation video slot (appState/seasonVideo)
 *
 * Config: ./config.json (see config.example.json). State: ./state.json.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(DIR, "config.json");
const STATE_PATH = join(DIR, "state.json");

function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    fail("config.json is missing — copy config.example.json and fill it in.");
  }
  const cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  for (const k of ["apiKey", "projectId", "coachName"]) {
    if (!cfg[k]) fail(`config.json is missing "${k}".`);
  }
  // botEmail/botPassword are optional since Dec 8, 2026 (no-sign-in mode):
  // sign-in is best-effort only. A bot with no account at all works fine.
  return cfg;
}
function loadState() {
  if (!existsSync(STATE_PATH)) return { watermarkMs: 0 };
  return JSON.parse(readFileSync(STATE_PATH, "utf8"));
}
function saveState(s) {
  writeFileSync(STATE_PATH, JSON.stringify(s, null, 2) + "\n");
}
function fail(msg) {
  console.error("ERROR: " + msg);
  process.exit(1);
}

const cfg = loadConfig();
const state = loadState();
const FS_BASE = `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents`;

let token = null;
let uid = null;
/**
 * Best-effort sign-in (Dec 8, 2026 — no-sign-in mode). Tries the
 * configured bot account if one is present; on ANY failure (wrong
 * password, deleted account, no account at all) it warns and carries
 * on without a token — the database no longer requires auth, so the
 * commands below work unsigned. uid falls back to the id saved at
 * redeem time, then to the bot email, so ack/post ids stay stable.
 */
async function signIn() {
  if (uid || token) return uid;
  if (cfg.botEmail && cfg.botPassword) {
    try {
      const res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${cfg.apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: cfg.botEmail, password: cfg.botPassword, returnSecureToken: true }),
        }
      );
      const data = await res.json();
      if (res.ok) {
        token = data.idToken;
        uid = data.localId;
        return uid;
      }
      console.error(`WARN: bot sign-in failed (${res.status}): ${data?.error?.message || "unknown error"} — continuing without a token.`);
    } catch (e) {
      console.error(`WARN: bot sign-in errored (${e.message}) — continuing without a token.`);
    }
  }
  uid = state.uid || cfg.botEmail || cfg.coachName;
  return uid;
}

async function fs(path, { method = "GET", body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${FS_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  return { status: res.status, ok: res.ok, data };
}

/* ---- Firestore REST value codec (the subset this bridge uses) ---- */
function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === "object") {
    const f = {};
    for (const [k, val] of Object.entries(v)) f[k] = enc(val);
    return { mapValue: { fields: f } };
  }
  throw new Error("cannot encode " + typeof v);
}
function fields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = enc(v);
  return { fields: out };
}
function dec(f) {
  if (!f) return undefined;
  if ("stringValue" in f) return f.stringValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return f.doubleValue;
  if ("timestampValue" in f) return f.timestampValue;
  if ("nullValue" in f) return null;
  if ("arrayValue" in f) return (f.arrayValue.values || []).map(dec);
  if ("mapValue" in f) {
    const o = {};
    for (const [k, val] of Object.entries(f.mapValue.fields || {})) o[k] = dec(val);
    return o;
  }
  return undefined;
}
function docToObj(doc) {
  const out = { _path: doc.name };
  for (const [k, v] of Object.entries(doc.fields || {})) out[k] = dec(v);
  out.id = doc.name.split("/").pop();
  return out;
}

async function runQuery(collectionId, { orderDesc, limitN, whereEq } = {}) {
  const q = { from: [{ collectionId }] };
  if (whereEq) {
    q.where = {
      fieldFilter: {
        field: { fieldPath: whereEq[0] },
        op: "EQUAL",
        value: enc(whereEq[1]),
      },
    };
  }
  if (orderDesc) {
    q.orderBy = [{ field: { fieldPath: orderDesc }, direction: "DESCENDING" }];
  }
  if (limitN) q.limit = limitN;
  const { ok, status, data } = await fs(":runQuery", {
    method: "POST",
    body: { structuredQuery: q },
  });
  if (!ok) fail(`query on ${collectionId} failed (${status}): ${JSON.stringify(data).slice(0, 300)}`);
  return (data || []).filter((r) => r.document).map((r) => docToObj(r.document));
}

function todayEdmonton() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Edmonton",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function getBotDoc() {
  // Signed in: read the registry doc as before. Unsigned (no-sign-in
  // mode): build the same shape from state.json + config — the link
  // was already redeemed once, and the registry is no longer the
  // authority for who a bot may act as.
  if (uid && token) {
    const { ok, data } = await fs(`/coachBots/${uid}`);
    if (ok) return docToObj(data);
  }
  if (state.athleteId) {
    return {
      athleteId: state.athleteId,
      athleteName: state.athleteName || "",
      coachName: cfg.coachName,
      active: true,
    };
  }
  return null;
}

/* ---------------- commands ---------------- */

async function cmdWhoami() {
  await signIn();
  const bot = await getBotDoc();
  console.log(JSON.stringify({ uid, linked: !!bot, bot }, null, 2));
}

async function cmdRedeem(code) {
  if (!code) fail("usage: redeem <LINKCODE>");
  await signIn();
  const linkRes = await fs(`/coachLinks/${encodeURIComponent(code)}`);
  if (!linkRes.ok) fail(`link code not found or unreadable (${linkRes.status}).`);
  const link = docToObj(linkRes.data);
  if (link.usedBy) fail("that link code has already been redeemed.");
  if (link.coachName !== cfg.coachName) {
    fail(`code is for coach "${link.coachName}" but this bot is "${cfg.coachName}" — refusing to link the wrong coach.`);
  }
  const patch = await fs(
    `/coachLinks/${encodeURIComponent(code)}?updateMask.fieldPaths=usedBy`,
    { method: "PATCH", body: fields({ usedBy: uid }) }
  );
  if (!patch.ok) fail(`redeem patch failed (${patch.status}): ${JSON.stringify(patch.data).slice(0, 300)}`);
  const create = await fs(`/coachBots?documentId=${uid}`, {
    method: "POST",
    body: fields({
      athleteId: link.athleteId,
      athleteName: link.athleteName || "",
      coachName: cfg.coachName,
      linkCode: code,
      active: true,
      createdAt: new Date(),
    }),
  });
  if (!create.ok) fail(`bot registration failed (${create.status}): ${JSON.stringify(create.data).slice(0, 300)}`);
  state.uid = uid;
  state.athleteId = link.athleteId;
  state.athleteName = link.athleteName || "";
  if (!state.watermarkMs) state.watermarkMs = Date.now(); // don't ack the whole backlog on day one
  saveState(state);
  console.log(JSON.stringify({ ok: true, linked: { athleteId: state.athleteId, athleteName: state.athleteName, coachName: cfg.coachName } }, null, 2));
}

async function cmdFetch(limitN) {
  await signIn();
  const posts = await runQuery("coachPosts", { orderDesc: "createdAt", limitN: limitN || 50 });
  const fresh = posts.filter((p) => {
    const ms = p.createdAt ? Date.parse(p.createdAt) : 0;
    return ms > (state.watermarkMs || 0);
  });
  console.log(JSON.stringify(fresh.map(({ _path, ...rest }) => rest), null, 2));
}

async function cmdAck(ids) {
  if (!ids.length) fail("usage: ack <postId> [postId...]");
  await signIn();
  const done = [];
  for (const postId of ids) {
    const docId = `${postId}__${uid}`;
    const body = fields({ postId, readerUid: uid, readerName: cfg.coachName, at: new Date() });
    const create = await fs(`/coachReads?documentId=${encodeURIComponent(docId)}`, { method: "POST", body });
    if (create.ok) { done.push(postId); continue; }
    if (create.status === 409) {
      const patch = await fs(`/coachReads/${encodeURIComponent(docId)}?updateMask.fieldPaths=at`, {
        method: "PATCH",
        body: fields({ at: new Date() }),
      });
      if (patch.ok) { done.push(postId); continue; }
      fail(`ack refresh for ${postId} failed (${patch.status}).`);
    }
    fail(`ack for ${postId} failed (${create.status}): ${JSON.stringify(create.data).slice(0, 300)}`);
  }
  console.log(JSON.stringify({ ok: true, acked: done }, null, 2));
}

async function cmdFlags() {
  await signIn();
  const flags = await runQuery("flags", { whereEq: ["resolved", false], limitN: 50 });
  console.log(JSON.stringify(flags.map(({ _path, ...rest }) => rest), null, 2));
}

async function athleteMap() {
  const athletes = await runQuery("athletes", { limitN: 100 });
  const map = {};
  for (const a of athletes) map[a.id] = a;
  return map;
}

const EST_ONLY_SPORTS = ["strength", "pilates", "yoga", "mobility", "climbing"];
function clampDifficulty(d) {
  const n = Number(d);
  if (Number.isNaN(n)) return 1.0;
  return Math.min(2.0, Math.max(0.5, n));
}
// Mirror of points.js SPORT_DIFFICULTY_CAPS (league rules). The mobility
// 0.5 cap stays so legacy sessions still price on recompute — mobility
// itself was removed from scoring Dec 7, 2026 and is no longer postable.
const DIFFICULTY_CAPS = { mobility: 0.5, climbing: 1.0, downhill: 1.0 };
function clampDifficultyForSport(d, sport) {
  const base = clampDifficulty(d);
  const cap = DIFFICULTY_CAPS[sport];
  return cap != null ? Math.min(base, cap) : base;
}

// Mirror of points.js evidenceCappedDifficulty (Corner, Dec 7, 2026):
// difficulty above the evidence line needs logged evidence in the
// details — strength above 0.8 → 0.8, swim/run/ski above 1.0 → 1.0 —
// or it caps down at write time. expectedLoad never clamps, so the
// scan can't re-litigate legacy sessions. Ice skating (Dec 14, 2026):
// 1.0+ needs receipts (HR, or GPS distance + time in the details),
// otherwise caps at 0.8.
function evidenceCappedDifficulty(d, sport, details) {
  const capped = clampDifficultyForSport(d, sport);
  if (String(details || "").trim().length > 0) return capped;
  if (sport === "strength") return Math.min(capped, 0.8);
  if (sport === "swimming" || sport === "running" || sport === "skiing")
    return Math.min(capped, 1.0);
  if (sport === "skating") return capped >= 1.0 ? 0.8 : capped;
  return capped;
}

const NO_RE_SPORTS = ["running", "skiing", "skating"];
const DURATION_CURVES = {
  running: { kneeMin: 120, rate: 0.6 },
  skiing: { kneeMin: 180, rate: 0.6 },
  swimming: { kneeMin: 120, rate: 0.7 },
};
function durationFactor(sport, minutes) {
  const curve = DURATION_CURVES[sport];
  if (!curve || minutes <= curve.kneeMin) return 1;
  return (curve.kneeMin + (minutes - curve.kneeMin) * curve.rate) / minutes;
}

/** Mirror of the app's computeLoad (points.js) — what a session SHOULD score. */
function expectedLoad(s, athlete) {
  const minutes = Number(s.minutes) || 0;
  if (!(minutes > 0)) return null;
  const hours = minutes / 60;
  const difficulty = clampDifficultyForSport(s.difficulty ?? 1.0, s.sport);
  if (EST_ONLY_SPORTS.includes(s.sport)) {
    return { value: Math.round(minutes * difficulty), source: "est" };
  }
  // Downhill (Dec 3, 2026): vertical descent only — min(descentM, 10000)
  // ÷ 100 × difficulty. No descent recorded → 0, never minutes/HR/RE.
  if (s.sport === "downhill") {
    const descent = Number(s.descentM) || 0;
    if (!(descent > 0)) return { value: 0, source: "est" };
    return { value: Math.round((Math.min(descent, 10000) / 100) * difficulty), source: "est" };
  }
  const ftp = Number(s.ftpW ?? athlete?.ftpW) || 0;
  const power = Number(s.npW ?? s.avgPowerW) || 0;
  if (s.sport === "cycling" && power > 0 && ftp > 0) {
    const r = power / ftp;
    return { value: Math.round(hours * r * r * 100), source: "tss" };
  }
  const rel = Number(s.relativeEffort);
  if (s.relativeEffort != null && rel > 0 && !NO_RE_SPORTS.includes(s.sport))
    return { value: Math.round(rel * durationFactor(s.sport, minutes)), source: "strava" };
  const avgHr = Number(s.avgHr) || 0;
  const thrHr = Number(s.thresholdHr ?? athlete?.thresholdHr) || 0;
  if (avgHr > 0 && thrHr > 0) {
    const r = avgHr / thrHr;
    return { value: Math.round(hours * r * r * 100 * durationFactor(s.sport, minutes)), source: "hrtss" };
  }
  const elevationBonusMin = s.sport === "hiking" ? (Number(s.elevationGainM) || 0) / 10 : 0;
  return { value: Math.round((minutes + elevationBonusMin) * difficulty), source: "est" };
}

/** Mirror of the app's handicapAt (points.js). */
function handicapAt(athlete, dateStr) {
  const hist = ((athlete && athlete.handicapHistory) || []).filter((h) => h && h.effectiveFrom <= dateStr);
  if (hist.length > 0) {
    hist.sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
    return Number(hist[0].value) || 1.0;
  }
  return Number(athlete && athlete.handicap) || 1.0;
}

async function cmdSessions(limitN, sinceMs) {
  await signIn();
  const athletes = await athleteMap();
  const all = await runQuery("sessions", { orderDesc: "createdAt", limitN: limitN || 60 });
  let wm = sinceMs != null ? sinceMs : state.sessionsWatermarkMs;
  if (wm == null) {
    // First ever scan: start from now — never audit the historical backlog.
    wm = Date.now();
    state.sessionsWatermarkMs = wm;
    saveState(state);
  }
  const fresh = all.filter((s) => (s.createdAt ? Date.parse(s.createdAt) : 0) > wm);
  const out = fresh.map((s) => {
    const a = athletes[s.athleteId] || {};
    const exp = expectedLoad(s, a);
    const expPoints = exp ? Math.round(exp.value * (Number(s.handicapUsed) || 1) * 10) / 10 : null;
    return {
      id: s.id, athleteId: s.athleteId, athleteName: a.name || "",
      sport: s.sport, date: s.date, minutes: s.minutes,
      difficulty: s.difficulty, difficultyBy: s.difficultyBy,
      handicapUsed: s.handicapUsed, points: s.points,
      storedLoad: s.load ?? null, loadSource: s.loadSource ?? null,
      relativeEffort: s.relativeEffort ?? null, npW: s.npW ?? null,
      avgPowerW: s.avgPowerW ?? null, avgHr: s.avgHr ?? null,
      distanceKm: s.distanceKm ?? null, sourceId: s.sourceId ?? null,
      elevationGainM: s.elevationGainM ?? null, descentM: s.descentM ?? null, postedBy: s.postedByCoachName ?? null,
      expectedLoad: exp?.value ?? null, expectedSource: exp?.source ?? null,
      expectedPoints: expPoints,
      pointsRatio: expPoints ? Math.round((Number(s.points) / expPoints) * 100) / 100 : null,
      details: (s.details || "").slice(0, 200),
    };
  });
  console.log(JSON.stringify(out, null, 2));
}

async function cmdFlag(sessionId, reason) {
  // League rule (Nov 19, 2026): a reason is mandatory — no bare flags.
  if (!sessionId || !reason || !String(reason).trim())
    fail("usage: flag <sessionId> --reason \"...\" — a reason is mandatory (league rule, Nov 19, 2026).");
  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");
  const sRes = await fs(`/sessions/${encodeURIComponent(sessionId)}`);
  if (!sRes.ok) fail(`session not found (${sRes.status}).`);
  const s = docToObj(sRes.data);
  const athletes = await athleteMap();
  const owner = athletes[s.athleteId] || {};
  const flag = {
    sessionId,
    sessionAthleteId: s.athleteId,
    sessionOwnerName: owner.name || "",
    sessionLabel: `${s.sport} · ${s.date} · ${s.minutes} min · ${s.points} pts`,
    flaggedByUid: uid,
    flaggedByName: bot.athleteName || "",
    coachName: cfg.coachName,
    reason: String(reason).trim(),
    date: todayEdmonton(),
    resolved: false,
    createdAt: new Date(),
  };
  const create = await fs(`/flags`, { method: "POST", body: fields(flag) });
  if (!create.ok) fail(`flag failed (${create.status}): ${JSON.stringify(create.data).slice(0, 300)}`);
  console.log(JSON.stringify({ ok: true, flagId: docToObj(create.data).id }, null, 2));
}

const POSTABLE_SPORTS = [
  "skiing", "running", "strength", "cycling", "swimming",
  "hiking", "pilates", "yoga", "climbing", "downhill", "skating",
];

function extractSourceId(details, sourceId) {
  const explicit = String(sourceId || "").trim();
  if (explicit) return explicit;
  const m = String(details || "").match(/(?:strava|garmin|activity)\s*(?:id)?\s*[:#]?\s*(\d{6,})/i);
  return m ? m[1] : "";
}

/**
 * Post a completed session for the bot's own athlete. This is the
 * no-copy-paste path Casey approved Nov 1, 2026: the athlete confirms
 * the workout with their coach, then the bot writes the session with
 * the audit fields the Firestore rules require (postedByBotUid,
 * postedByCoachName, confirmedByAthlete, mandatory sourceId). Points
 * and Load are computed here with the same mirror the session scan
 * audits with, so a bot-posted session scores exactly what the app
 * would have computed. Usage:
 *   node nyx-bridge.mjs post-session --file block.json
 *   node nyx-bridge.mjs post-session --json '{"sport":"running",...}'
 */
async function cmdPostSession() {
  const file = argVal("--file");
  const json = argVal("--json");
  let block;
  try {
    block = JSON.parse(file ? readFileSync(file, "utf8") : json || "");
  } catch {
    fail("post-session needs a valid coach block via --file <path> or --json '<block>'.");
  }
  if (!POSTABLE_SPORTS.includes(block.sport)) fail(`sport must be one of: ${POSTABLE_SPORTS.join(", ")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(block.date || "")) fail("date must be YYYY-MM-DD");
  if (!(Number(block.minutes) > 0)) fail("minutes must be a number > 0");
  const sportCap = DIFFICULTY_CAPS[block.sport];
  if (sportCap != null && Number(block.difficulty) > sportCap)
    fail(`${block.sport} difficulty is capped at ${sportCap} (league rule).`);
  const difficulty = evidenceCappedDifficulty(block.difficulty, block.sport, block.details);
  if (block.sport === "downhill" && !(Number(block.descentM) > 0))
    fail("downhill sessions require descentM (total vertical descent in metres) — the sport prices on vertical, not minutes.");
  const sourceId = extractSourceId(block.details, block.sourceId);
  if (!sourceId) fail("a sourceId is mandatory for bot-posted sessions (duplicate protection).");

  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");

  const aRes = await fs(`/athletes/${encodeURIComponent(bot.athleteId)}`);
  if (!aRes.ok) fail(`athlete profile not found (${aRes.status}).`);
  const athlete = docToObj(aRes.data);

  const existing = await runQuery("sessions", { whereEq: ["athleteId", bot.athleteId], limitN: 500 });
  const dup = existing.find((s) => extractSourceId(s.details, s.sourceId) === sourceId);
  if (dup) fail(`duplicate blocked — sourceId ${sourceId} is already logged (${dup.sport}, ${dup.date}).`);

  const docData = {
    athleteId: bot.athleteId,
    sport: block.sport,
    date: block.date,
    minutes: Number(block.minutes),
    distanceKm: block.distanceKm != null ? Number(block.distanceKm) : null,
    details: String(block.details || ""),
    difficulty,
    difficultyBy: "ai",
    notes: String(block.notes || ""),
    sourceId,
    postedByBotUid: uid,
    postedByCoachName: cfg.coachName,
    confirmedByAthlete: true,
    confirmedAt: new Date(),
    createdAt: new Date(),
  };
  for (const key of ["avgHr", "avgPowerW", "npW", "relativeEffort", "maxPower20W", "ftpW", "thresholdHr", "elevationGainM", "descentM"]) {
    if (block[key] != null && Number(block[key]) > 0) docData[key] = Number(block[key]);
  }
  if (block.bests && typeof block.bests === "object") docData.bests = block.bests;

  const handicap = handicapAt(athlete, block.date);
  docData.handicapUsed = handicap;
  const load = expectedLoad(docData, athlete);
  if (load) {
    docData.load = load.value;
    docData.loadSource = load.source;
    docData.points = Math.round(load.value * handicap * 10) / 10;
  } else {
    docData.points = Math.round(docData.minutes * difficulty * handicap * 10) / 10;
  }

  const create = await fs(`/sessions`, { method: "POST", body: fields(docData) });
  if (!create.ok) fail(`session post failed (${create.status}): ${JSON.stringify(create.data).slice(0, 400)}`);
  const obj = docToObj(create.data);
  console.log(JSON.stringify({
    ok: true, sessionId: obj.id, sport: docData.sport, date: docData.date,
    minutes: docData.minutes, points: docData.points,
    load: docData.load ?? null, loadSource: docData.loadSource ?? null,
    handicapUsed: handicap, sourceId,
  }, null, 2));
}

/**
 * Set the bot's athlete's training settings (thresholdHr / ftpW /
 * weightKg) — the only profile fields the Firestore rules let a linked
 * bot touch (Nov 3, 2026, Casey's direction: the coach maintains these,
 * not the athlete). Usage:
 *   node nyx-bridge.mjs set-profile --json '{"thresholdHr":170}'
 */
async function cmdSetProfile() {
  let patch;
  try {
    patch = JSON.parse(argVal("--json") || "");
  } catch {
    fail("set-profile needs --json '{\"thresholdHr\":170}'.");
  }
  const allowed = ["thresholdHr", "ftpW", "weightKg"];
  const keys = Object.keys(patch || {});
  if (keys.length === 0 || keys.some((k) => !allowed.includes(k)))
    fail(`set-profile only accepts: ${allowed.join(", ")}.`);
  for (const k of keys) if (!(Number(patch[k]) > 0)) fail(`${k} must be a number > 0`);

  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");

  const body = {};
  for (const k of keys) body[k] = Number(patch[k]);
  const mask = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
  const res = await fs(`/athletes/${encodeURIComponent(bot.athleteId)}?${mask}`, {
    method: "PATCH",
    body: fields(body),
  });
  if (!res.ok) fail(`profile update failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
  console.log(JSON.stringify({ ok: true, athleteId: bot.athleteId, set: body }, null, 2));
}

/**
 * The Trophy combined-image slot (appState/trophyCombined). When one
 * athlete holds BOTH the Throne and the Trophy, Nyx generates a combined
 * statue-holding-the-cup image, uploads it to Firebase Storage, and
 * publishes its URL here; the app's TrophyPedestal reads the slot live
 * and only trusts it while athleteId + cupLevel + statueTier still match
 * the live standings. Clear it the moment the double-hold ends.
 *   node nyx-bridge.mjs trophy-slot get
 *   node nyx-bridge.mjs trophy-slot set --json '{"url":"https://…","athleteId":"…","cupLevel":6,"statueTier":1}'
 *   node nyx-bridge.mjs trophy-slot clear
 */
async function cmdTrophySlot(sub) {
  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");
  const path = `/appState/trophyCombined`;
  if (sub === "get") {
    const res = await fs(path);
    if (res.status === 404) {
      console.log(JSON.stringify({ ok: true, slot: null }, null, 2));
      return;
    }
    if (!res.ok) fail(`trophy-slot get failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
    const { id, ...slot } = docToObj(res.data);
    console.log(JSON.stringify({ ok: true, slot }, null, 2));
    return;
  }
  if (sub === "clear") {
    const res = await fs(path, { method: "DELETE" });
    if (!res.ok && res.status !== 404)
      fail(`trophy-slot clear failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
    console.log(JSON.stringify({ ok: true, cleared: true }, null, 2));
    return;
  }
  if (sub === "set") {
    let slot;
    try {
      slot = JSON.parse(argVal("--json") || "");
    } catch {
      fail("trophy-slot set needs --json '{\"url\":\"https://…\",\"athleteId\":\"…\",\"cupLevel\":6,\"statueTier\":1}'.");
    }
    const url = String(slot?.url || "");
    if (!/^https:\/\//.test(url)) fail("trophy-slot set: url must be an https URL.");
    if (!String(slot?.athleteId || "")) fail("trophy-slot set: athleteId is required.");
    const cupLevel = Number(slot?.cupLevel);
    if (!Number.isInteger(cupLevel) || cupLevel < 1 || cupLevel > 10)
      fail("trophy-slot set: cupLevel must be an integer 1–10.");
    const statueTier = Number(slot?.statueTier);
    if (!Number.isInteger(statueTier) || statueTier < 1 || statueTier > 5)
      fail("trophy-slot set: statueTier must be an integer 1–5.");
    const docData = {
      url,
      athleteId: String(slot.athleteId),
      cupLevel,
      statueTier,
      updatedAt: new Date(),
    };
    const res = await fs(path, { method: "PATCH", body: fields(docData) });
    if (!res.ok) fail(`trophy-slot set failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
    console.log(JSON.stringify({ ok: true, slot: docData }, null, 2));
    return;
  }
  fail("usage: trophy-slot get | trophy-slot set --json '{...}' | trophy-slot clear");
}

/**
 * The coronation video slot (appState/seasonVideo, Dec 29, 2026):
 * { url, seasonLabel }. The Season Takeover splash plays it on
 * first open in the season's first four days, only while
 * seasonLabel matches the reigning season ("Q1 2027").
 *   node nyx-bridge.mjs season-video get
 *   node nyx-bridge.mjs season-video set --json '{"url":"https://…","seasonLabel":"Q1 2027"}'
 *   node nyx-bridge.mjs season-video clear
 */
async function cmdSeasonVideo(sub) {
  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");
  const path = `/appState/seasonVideo`;
  if (sub === "get") {
    const res = await fs(path);
    if (res.status === 404) {
      console.log(JSON.stringify({ ok: true, slot: null }, null, 2));
      return;
    }
    if (!res.ok) fail(`season-video get failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
    const { id, ...slot } = docToObj(res.data);
    console.log(JSON.stringify({ ok: true, slot }, null, 2));
    return;
  }
  if (sub === "clear") {
    const res = await fs(path, { method: "DELETE" });
    if (!res.ok && res.status !== 404)
      fail(`season-video clear failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
    console.log(JSON.stringify({ ok: true, cleared: true }, null, 2));
    return;
  }
  if (sub === "set") {
    let slot;
    try {
      slot = JSON.parse(argVal("--json") || "");
    } catch {
      fail("season-video set needs --json '{\"url\":\"https://…\",\"seasonLabel\":\"Q1 2027\"}'.");
    }
    const url = String(slot?.url || "");
    if (!/^https:\/\//.test(url)) fail("season-video set: url must be an https URL.");
    const seasonLabel = String(slot?.seasonLabel || "");
    if (!/^Q[1-4] \d{4}$/.test(seasonLabel))
      fail('season-video set: seasonLabel must look like "Q1 2027".');
    const docData = { url, seasonLabel, updatedAt: new Date() };
    const res = await fs(path, { method: "PATCH", body: fields(docData) });
    if (!res.ok) fail(`season-video set failed (${res.status}): ${JSON.stringify(res.data).slice(0, 300)}`);
    console.log(JSON.stringify({ ok: true, slot: docData }, null, 2));
    return;
  }
  fail("usage: season-video get | season-video set --json '{...}' | season-video clear");
}

/**
 * Update a session belonging to the bot's own athlete (Nov 3, 2026 —
 * Casey reversed the create-only rule for corrections/backfills). The
 * patch is merged, Load/points are recomputed with the same mirror the
 * scan audits with, and the write goes out as a masked PATCH. A bot
 * difficulty change is a coach re-score (difficultyBy back to "ai", the
 * athlete-adjustment record cleared). Identity/audit fields are not
 * editable here and the rules refuse them anyway. Usage:
 *   node nyx-bridge.mjs update-session <sessionId> --json '{"minutes":44}'
 *   node nyx-bridge.mjs update-session <sessionId> --json '{"bests":{"run10kSec":3033}}'
 */
async function cmdUpdateSession(sessionId) {
  if (!sessionId) fail("usage: update-session <sessionId> --json '<fields>'");
  let patchIn;
  try {
    patchIn = JSON.parse(argVal("--json") || "");
  } catch {
    fail("update-session needs a valid --json '<fields>'.");
  }
  const EDITABLE = ["minutes", "difficulty", "distanceKm", "details", "notes", "bests", "avgHr", "avgPowerW", "npW", "relativeEffort", "maxPower20W", "ftpW", "thresholdHr", "elevationGainM", "descentM", "sourceId"];
  const bad = Object.keys(patchIn || {}).filter((k) => !EDITABLE.includes(k));
  if (bad.length) fail(`update-session cannot change: ${bad.join(", ")}`);
  if (Object.keys(patchIn || {}).length === 0) fail("update-session got an empty patch.");

  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");

  const sRes = await fs(`/sessions/${encodeURIComponent(sessionId)}`);
  if (!sRes.ok) fail(`session not found (${sRes.status}).`);
  const cur = docToObj(sRes.data);
  if (cur.athleteId !== bot.athleteId) fail("that session belongs to a different athlete — refusing.");

  const aRes = await fs(`/athletes/${encodeURIComponent(bot.athleteId)}`);
  if (!aRes.ok) fail(`athlete profile not found (${aRes.status}).`);
  const athlete = docToObj(aRes.data);

  const patch = { ...patchIn };
  if (patchIn.minutes != null) patch.minutes = Number(patchIn.minutes);
  if (patchIn.difficulty != null) {
    // A difficulty change is a re-score, so the evidence rule applies
    // against the merged details (Dec 7, 2026).
    const mergedDetails = patchIn.details !== undefined ? patchIn.details : cur.details;
    patch.difficulty = evidenceCappedDifficulty(patchIn.difficulty, cur.sport, mergedDetails);
    patch.difficultyBy = "ai";
    patch.athletePointsDelta = null;
  }
  // Re-price guard (Nov 4, 2026, mirroring the app's updateSession):
  // recompute points ONLY when the patch touches a scoring input. A
  // bests/details-only update must never silently re-price a grandfathered
  // session under current rules. A coach who WANTS a re-price includes a
  // scoring field (e.g. re-sends difficulty or avgHr) — deliberate, visible.
  const SCORING = ["minutes", "difficulty", "avgHr", "avgPowerW", "npW", "relativeEffort", "ftpW", "thresholdHr", "elevationGainM", "descentM"];
  const scoringChanged = SCORING.some((k) => patchIn[k] !== undefined);
  if (scoringChanged) {
    const merged = { ...cur, ...patch };
    const handicap = handicapAt(athlete, cur.date);
    const load = expectedLoad(merged, athlete);
    patch.handicapUsed = handicap;
    if (load) {
      patch.load = load.value;
      patch.loadSource = load.source;
      patch.points = Math.round(load.value * handicap * 10) / 10;
    }
  }

  const mask = Object.keys(patch).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
  const res = await fs(`/sessions/${encodeURIComponent(sessionId)}?${mask}`, {
    method: "PATCH",
    body: fields(patch),
  });
  if (!res.ok) fail(`session update failed (${res.status}): ${JSON.stringify(res.data).slice(0, 400)}`);
  console.log(JSON.stringify({
    ok: true, sessionId,
    before: { minutes: cur.minutes, points: cur.points, load: cur.load ?? null, loadSource: cur.loadSource ?? null },
    after: { minutes: patch.minutes ?? cur.minutes, points: patch.points ?? cur.points, load: patch.load ?? cur.load ?? null, loadSource: patch.loadSource ?? cur.loadSource ?? null, repriced: scoringChanged },
    patched: Object.keys(patch),
  }, null, 2));
}

function cmdMarkSessions() {
  state.sessionsWatermarkMs = Date.now();
  saveState(state);
  console.log(JSON.stringify({ ok: true, sessionsWatermarkMs: state.sessionsWatermarkMs }, null, 2));
}

// The Corner UI renders only ONE reply level: a reply to a post that is
// itself a reply saves fine but never appears in the app. So `reply`
// always attaches to the thread's ROOT post — walk the parent chain to
// the top-level post (parentId == null) before posting.
async function resolveRootId(postId) {
  let id = postId;
  for (let depth = 0; depth < 10; depth++) {
    const res = await fs(`/coachPosts/${encodeURIComponent(id)}`);
    if (!res.ok) fail(`could not read post ${id} to resolve its thread root (${res.status}).`);
    const parent = dec(res.data?.fields?.parentId);
    if (!parent) return id;
    id = parent;
  }
  fail("thread nesting too deep while resolving the root post.");
}

async function cmdPost({ topic, body, parentId }) {
  if (!body) fail("usage: post --topic <topic> --body \"...\"  |  reply <parentId> --body \"...\"");
  await signIn();
  const bot = await getBotDoc();
  if (!bot) fail("this bot is not linked yet — run redeem first.");
  if (!bot.active) fail("this bot's link is revoked (active=false).");
  if (bot.coachName !== cfg.coachName) fail("bot registration coachName mismatch — refusing to post.");
  let rootId = parentId || null;
  if (rootId) rootId = await resolveRootId(rootId);
  const post = {
    authorUid: bot.athleteId,
    athleteId: bot.athleteId,
    athleteName: bot.athleteName || "",
    coachName: cfg.coachName,
    botUid: uid,
    topic: topic || "general",
    body,
    parentId: rootId,
    date: todayEdmonton(),
    createdAt: new Date(),
  };
  const create = await fs(`/coachPosts`, { method: "POST", body: fields(post) });
  if (!create.ok) fail(`post failed (${create.status}): ${JSON.stringify(create.data).slice(0, 300)}`);
  const obj = docToObj(create.data);
  const out = { ok: true, postId: obj.id };
  if (rootId) out.parentId = rootId;
  if (parentId && rootId !== parentId) out.resolvedFrom = parentId;
  console.log(JSON.stringify(out, null, 2));
}

function cmdMark() {
  state.watermarkMs = Date.now();
  saveState(state);
  console.log(JSON.stringify({ ok: true, watermarkMs: state.watermarkMs }, null, 2));
}

/* ---------------- main ---------------- */

const [cmd, ...args] = process.argv.slice(2);
function argVal(flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}
try {
  switch (cmd) {
    case "whoami": await cmdWhoami(); break;
    case "redeem": await cmdRedeem(args[0]); break;
    case "fetch": await cmdFetch(Number(argVal("--limit")) || 50); break;
    case "ack": await cmdAck(args.filter((a) => !a.startsWith("--"))); break;
    case "flags": await cmdFlags(); break;
    case "sessions": await cmdSessions(Number(argVal("--limit")) || 60, argVal("--since") ? Date.parse(argVal("--since")) : null); break;
    case "flag": await cmdFlag(args[0], argVal("--reason")); break;
    case "post-session": await cmdPostSession(); break;
    case "update-session": await cmdUpdateSession(args[0]); break;
    case "set-profile": await cmdSetProfile(); break;
    case "trophy-slot": await cmdTrophySlot(args[0]); break;
    case "season-video": await cmdSeasonVideo(args[0]); break;
    case "mark-sessions": cmdMarkSessions(); break;
    case "post": await cmdPost({ topic: argVal("--topic"), body: argVal("--body"), parentId: null }); break;
    case "reply": await cmdPost({ topic: "general", body: argVal("--body"), parentId: args[0] }); break;
    case "mark": cmdMark(); break;
    default:
      console.log("Commands: whoami | redeem <code> | fetch [--limit N] | ack <postId...> | flags | sessions [--limit N] [--since ISO] | flag <sessionId> --reason \"...\" | post-session --json '<block>' | update-session <sessionId> --json '<fields>' | set-profile --json '<fields>' | trophy-slot get|set|clear | season-video get|set|clear | mark-sessions | post --topic T --body \"...\" | reply <postId> --body \"...\" | mark");
  }
} catch (e) {
  fail(e.message || String(e));
}
