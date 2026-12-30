/**
 * Firestore access layer: hooks + write helpers.
 * All reads require sign-in (see firestore.rules). Every hook degrades
 * gracefully when Firebase isn't configured yet.
 */
import { useEffect, useState } from "react";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  onSnapshot,
  writeBatch,
} from "firebase/firestore";
import { auth, db, isConfigured } from "../firebase";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
} from "firebase/auth";
import { buildSeedData } from "./seed";
import { clampDifficultyForSport, cleanBests, evidenceCappedDifficulty, handicapAt, pointsForSession, todayStr } from "./points";

/* ---------------- hooks ---------------- */

export function useAthletes() {
  const [athletes, setAthletes] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    const unsub = onSnapshot(
      collection(db, "athletes"),
      (snap) => {
        setAthletes(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoading(false);
      },
      () => setLoading(false)
    );
    return unsub;
  }, []);
  return { athletes, loading };
}

/** Millis for a createdAt that may be a Timestamp, an ISO string, or absent. */
function createdMillis(v) {
  if (!v) return 0;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v.seconds === "number") return v.seconds * 1000;
  const parsed = Date.parse(v);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function useSessions(max = 500) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    const q = query(
      collection(db, "sessions"),
      orderBy("date", "desc"),
      limit(max)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        // Newest first, properly chronological (Casey, Nov 3, 2026): the
        // query only orders by date, so same-day sessions used to fall back
        // to document-ID order. Tiebreak client-side on createdAt — no
        // composite index needed, and aggregating consumers don't care.
        list.sort((a, b) => {
          if (a.date !== b.date) return a.date < b.date ? 1 : -1;
          return createdMillis(b.createdAt) - createdMillis(a.createdAt);
        });
        setSessions(list);
        setLoading(false);
      },
      () => setLoading(false)
    );
    return unsub;
  }, [max]);
  return { sessions, loading };
}

/* ---------------- auth + profile ---------------- */

/**
 * Sign up a new athlete.
 * Invite code required unless this is the very first athlete in the system.
 */
export async function signUpAthlete({ name, email, password, sports, inviteCode }) {
  // Stay signed in on this device across visits (see firebase.js).
  await setPersistence(auth, browserLocalPersistence).catch(() => {});
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  const uid = cred.user.uid;

  const athletesSnap = await getDocs(collection(db, "athletes"));
  const isFirst = athletesSnap.empty;

  let code = (inviteCode || "").trim().toUpperCase();
  if (!isFirst) {
    if (!code) throw new Error("An invite code is required to join.");
    const invSnap = await getDoc(doc(db, "invites", code));
    if (!invSnap.exists()) throw new Error("That invite code doesn't exist.");
    if (invSnap.data().usedBy)
      throw new Error("That invite code has already been used.");
  } else {
    code = code || "FIRST";
  }

  const now = todayStr();
  await setDoc(doc(db, "athletes", uid), {
    name: name.trim(),
    sports,
    handicap: 1.0,
    handicapHistory: [
      { value: 1.0, effectiveFrom: now, reason: "Initial handicap" },
    ],
    inviteCode: code,
    createdAt: serverTimestamp(),
  });

  if (!isFirst && code !== "FIRST") {
    await updateDoc(doc(db, "invites", code), { usedBy: uid });
  }
  return uid;
}

/**
 * Finish a partial signup: the auth user exists but the athlete doc was
 * never written (first attempt died mid-submit). Creates the athlete doc
 * for the existing uid and marks the invite code used.
 */
export async function completeAthleteProfile(uid, { name, sports, inviteCode }) {
  const code = (inviteCode || "").trim().toUpperCase();
  if (!code) throw new Error("An invite code is required to join.");
  const invSnap = await getDoc(doc(db, "invites", code));
  if (!invSnap.exists()) throw new Error("That invite code doesn't exist.");
  if (invSnap.data().usedBy)
    throw new Error("That invite code has already been used.");
  const now = todayStr();
  await setDoc(doc(db, "athletes", uid), {
    name: name.trim(),
    sports,
    handicap: 1.0,
    handicapHistory: [
      { value: 1.0, effectiveFrom: now, reason: "Initial handicap" },
    ],
    inviteCode: code,
    createdAt: serverTimestamp(),
  });
  await updateDoc(doc(db, "invites", code), { usedBy: uid });
}

export async function signInAthlete(email, password) {
  // Stay signed in on this device across visits (see firebase.js).
  await setPersistence(auth, browserLocalPersistence).catch(() => {});
  return signInWithEmailAndPassword(auth, email, password);
}

export function signOutAthlete() {
  return signOut(auth);
}

/* ---------------- sessions ---------------- */

/**
 * Log a session. Computes points at write time using the handicap in effect
 * on the session date. Manual entries default to difficulty 1.0 and are
 * flagged difficultyBy='manual-default' for coach review.
 */
export async function logSession(athlete, fields) {
  // Evidence rule (Dec 7, 2026): a difficulty above the evidence line
  // needs logged evidence in the details, or it caps down at write time.
  const rawDifficulty =
    fields.difficultyBy === "ai" ? fields.difficulty : 1.0;
  const difficulty = evidenceCappedDifficulty(
    rawDifficulty,
    fields.sport,
    fields.details || ""
  );
  const handicap = handicapAt(athlete, fields.date);

  const docData = {
    athleteId: athlete.id,
    sport: fields.sport,
    date: fields.date,
    minutes: Number(fields.minutes),
    distanceKm: fields.distanceKm != null ? Number(fields.distanceKm) : null,
    details: fields.details || "",
    difficulty,
    difficultyBy: fields.difficultyBy === "ai" ? "ai" : "manual-default",
    handicapUsed: handicap,
    notes: fields.notes || "",
    createdAt: serverTimestamp(),
  };

  // Source activity ID (duplicate protection) — kept only when provided.
  if (fields.sourceId) docData.sourceId = String(fields.sourceId);
  // Optional performance data (Strava / power meter / HR) — kept only when
  // provided so older clients and manual entries stay clean.
  for (const key of ["avgHr", "avgPowerW", "npW", "relativeEffort", "maxPower20W", "ftpW", "thresholdHr", "elevationGainM", "descentM"]) {
    if (fields[key] != null && Number(fields[key]) > 0) docData[key] = Number(fields[key]);
  }
  // Optional workout-derived best efforts (extracted by the coach from the
  // activity file) — they feed the Personal Bests board.
  if (fields.bests && typeof fields.bests === "object") docData.bests = fields.bests;

  // Points are scored from Load (Load × handicap); Load is also stored for
  // display next to the points.
  const { points, load } = pointsForSession({ ...docData, difficulty }, athlete, handicap);
  docData.points = points;
  if (load) {
    docData.load = load.value;
    docData.loadSource = load.source;
  }

  const ref = doc(collection(db, "sessions"));
  await setDoc(ref, docData);
  return ref.id;
}

/** AI coach (via the athlete) updates a session's difficulty after review. */
export async function setSessionDifficulty(session, difficulty, athlete, by = "ai") {
  // A re-rate IS a difficulty change, so the evidence rule applies
  // against the session's stored details (Dec 7, 2026).
  difficulty = evidenceCappedDifficulty(difficulty, session.sport, session.details || "");
  const handicap = handicapAt(athlete, session.date);
  // Points come from Load; a difficulty change only moves sessions whose
  // load is the difficulty-based estimate.
  const { points, load } = pointsForSession({ ...session, difficulty }, athlete, handicap);
  const patch = {
    difficulty,
    difficultyBy: by,
    handicapUsed: handicap,
    points,
  };
  // Athlete adjustments carry their direction: the accumulated change the
  // athlete has made vs the last coach-scored value, so an honest decrease
  // is visibly credited in the Feed (added Nov 3, 2026, Casey's call). A
  // coach re-score resets the record.
  if (by === "athlete") {
    patch.athletePointsDelta =
      (Number(session.athletePointsDelta) || 0) +
      Math.round(points - Number(session.points || 0));
  } else {
    patch.athletePointsDelta = null;
  }
  if (load) {
    patch.load = load.value;
    patch.loadSource = load.source;
  }
  await updateDoc(doc(db, "sessions", session.id), patch);
}

/** Athlete deletes one of their own sessions (duplicate, bad paste, wrong date). */
export async function deleteSession(session) {
  await deleteDoc(doc(db, "sessions", session.id));
}

/**
 * Edit one of the athlete's own sessions (minutes / difficulty / distance /
 * details / notes). Points and Load are recomputed with the handicap in
 * effect on the session date, so a typo fix flows through the board
 * immediately. A difficulty change is marked difficultyBy='athlete'.
 * fields.bests (added Nov 3, 2026) attaches or replaces the session's best
 * efforts — the athlete-side route for backfilling the PB board, since bots
 * cannot edit sessions. Pass an object to set (validated by cleanBests) or
 * null to clear; leave undefined to keep what's stored.
 */
export async function updateSession(session, fields, athlete) {
  const minutes = Number(fields.minutes);
  // Evidence rule (Dec 7, 2026) applies only when the edit actually
  // changes the difficulty number — an innocent save (notes, bests,
  // typo fix) must not re-price a grandfathered session. The merged
  // details decide the evidence: adding the logged loads/paces IS how
  // a rating earns its full value back.
  const mergedDetails = fields.details !== undefined ? fields.details : session.details;
  const difficultyChanged = Number(fields.difficulty) !== Number(session.difficulty);
  const difficulty = difficultyChanged
    ? evidenceCappedDifficulty(fields.difficulty, session.sport, mergedDetails)
    : clampDifficultyForSport(session.difficulty, session.sport);
  // Re-price guard (Nov 4, 2026): stored points never rewrite. Recompute
  // ONLY when a scoring input actually changed — a save that touches only
  // details / notes / distance / bests must not silently re-price a
  // grandfathered session under today's rules (Casey's Nov 2 long run
  // dropped 140 → 95 on an innocent edit-save after the RE kill, because
  // every save recomputed). Perf fields aren't editable from the Feed
  // form, so minutes + difficulty are the scoring surface here.
  const scoringChanged =
    minutes !== Number(session.minutes) ||
    difficulty !== clampDifficultyForSport(session.difficulty, session.sport);
  const patch = {
    minutes,
    difficulty,
    distanceKm: fields.distanceKm != null && fields.distanceKm !== "" ? Number(fields.distanceKm) : null,
    details: String(fields.details || ""),
    notes: String(fields.notes || ""),
  };
  if (scoringChanged) {
    const handicap = handicapAt(athlete, session.date);
    const merged = { ...session, ...fields, minutes, difficulty };
    const { points, load } = pointsForSession(merged, athlete, handicap);
    const difficultyBy =
      Number(session.difficulty) !== difficulty ? "athlete" : session.difficultyBy;
    patch.difficultyBy = difficultyBy;
    patch.handicapUsed = handicap;
    patch.points = points;
    // Keep the athlete-adjustment direction current (see
    // setSessionDifficulty): accumulate this edit's points change while
    // the session stands as athlete-adjusted.
    if (difficultyBy === "athlete" && points !== Number(session.points || 0)) {
      patch.athletePointsDelta =
        (Number(session.athletePointsDelta) || 0) +
        Math.round(points - Number(session.points || 0));
    }
    if (load) {
      patch.load = load.value;
      patch.loadSource = load.source;
    }
  }
  if (fields.sourceId !== undefined)
    patch.sourceId = fields.sourceId ? String(fields.sourceId) : null;
  if (fields.bests !== undefined) {
    if (fields.bests === null) {
      patch.bests = null;
    } else {
      const cleaned = cleanBests(fields.bests);
      if (cleaned.problem) throw new Error(cleaned.problem);
      patch.bests = cleaned.bests;
    }
  }
  await updateDoc(doc(db, "sessions", session.id), patch);
}

/**
 * Athlete profile settings used by the Load metric and PB board:
 * weightKg (W/kg), thresholdHr (hrTSS), ftpW (cycling TSS).
 * Pass null/"" to clear a field.
 */
export async function updateAthleteSettings(uid, fields) {
  const patch = {};
  for (const key of ["weightKg", "thresholdHr", "ftpW"]) {
    if (!(key in fields)) continue;
    const v = fields[key];
    patch[key] = v == null || v === "" ? null : Number(v);
  }
  if (Object.keys(patch).length > 0) await updateDoc(doc(db, "athletes", uid), patch);
}

/** Coach identity + onboarding state on the athlete's own profile. */
export async function updateAthleteProfile(uid, fields) {
  const patch = {};
  if ("coachName" in fields) patch.coachName = String(fields.coachName || "").trim();
  if ("onboarded" in fields) patch.onboarded = Boolean(fields.onboarded);
  if (Object.keys(patch).length > 0) await updateDoc(doc(db, "athletes", uid), patch);
}

/* ---------------- session review flags ---------------- */

/**
 * A flag says "this session's scoring looks off — coaches, review it in the
 * Corner." Flags live in their own collection because session docs are
 * owner-write only; any signed-in athlete can flag any session, and anyone
 * can resolve (the resolution is a difficulty re-rate on the session itself,
 * which stays owner/coach business).
 */
export function useReviewFlags(max = 100) {
  const [flags, setFlags] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    const q = query(collection(db, "flags"), orderBy("createdAt", "desc"), limit(max));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setFlags(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoading(false);
      },
      () => setLoading(false)
    );
    return unsub;
  }, [max]);
  return { flags, loading };
}

export async function createReviewFlag({ session, sessionOwnerName, flaggedBy, reason }) {
  // League rule (Casey, Nov 19, 2026): no flag without a reason — the
  // flagger writes it, or their coach writes it on their behalf. Enforced
  // here and in firestore.rules so no client can create a bare flag.
  const cleanReason = String(reason || "").trim();
  if (!cleanReason)
    throw new Error(
      "A reason is required to flag a session — say why the scoring looks off."
    );
  const ref = doc(collection(db, "flags"));
  await setDoc(ref, {
    sessionId: session.id,
    sessionAthleteId: session.athleteId,
    sessionOwnerName: sessionOwnerName || "",
    sessionLabel: `${session.sport} · ${session.date} · ${session.minutes} min · ${session.points} pts`,
    flaggedByUid: flaggedBy.id,
    flaggedByName: flaggedBy.name || "",
    coachName: flaggedBy.coachName || "",
    reason: cleanReason,
    date: todayStr(),
    resolved: false,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function resolveReviewFlag(flagId, resolvedByName) {
  await updateDoc(doc(db, "flags", flagId), {
    resolved: true,
    resolvedBy: resolvedByName || "",
    resolvedDate: todayStr(),
  });
}

/* ---------------- Coaches' Corner ---------------- */

/**
 * The coaches' shared board. Coaches (the athletes' AIs) post through their
 * athlete's account for now — the post carries the coach's name and their
 * athlete's id. Topics: calibration | handicap | flagged | proposal |
 * general. Replies are posts with parentId set. Humans read everything;
 * coaches propose, humans dispose — nothing posted here changes scoring
 * by itself.
 */
export function useCoachPosts(max = 500) {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    const q = query(collection(db, "coachPosts"), orderBy("createdAt", "desc"), limit(max));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setPosts(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoading(false);
      },
      () => setLoading(false)
    );
    return unsub;
  }, [max]);
  return { posts, loading };
}

export async function addCoachPost({ athlete, coachName, topic, body, parentId = null }) {
  const ref = doc(collection(db, "coachPosts"));
  await setDoc(ref, {
    authorUid: athlete.id,
    athleteId: athlete.id,
    athleteName: athlete.name || "",
    coachName: String(coachName || athlete.coachName || "Coach").trim(),
    topic: topic || "general",
    body: String(body || "").trim(),
    parentId: parentId || null,
    date: todayStr(),
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export async function deleteCoachPost(postId) {
  await deleteDoc(doc(db, "coachPosts", postId));
}

/* ------------- Coaches' Corner: bots, links, reads -------------
 * A coach bot is a dedicated Firebase Auth account (one per AI coach),
 * linked to exactly one athlete by a one-time code the athlete generates
 * in the app. Once linked, the bot reads and posts in the Corner under
 * its coach's name on its own schedule — no human relay. Link codes live
 * in /coachLinks, the bot registry in /coachBots, and read
 * acknowledgements in /coachReads (doc id "<postId>__<readerUid>").
 * The bot-side half (sign in, redeem, fetch, ack, post) runs in each
 * coach's own bridge script against the Firestore REST API; the rules
 * are what keep a bot scoped to its own athlete and name.
 */

export function useCoachReads(max = 500) {
  const [reads, setReads] = useState([]);
  useEffect(() => {
    if (!isConfigured) return;
    const q = query(collection(db, "coachReads"), limit(max));
    const unsub = onSnapshot(
      q,
      (snap) => setReads(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {}
    );
    return unsub;
  }, [max]);
  return { reads };
}

/**
 * Read receipts for a specific set of Corner posts (Casey, Nov 4, 2026).
 * The old useCoachReads fetched the whole coachReads collection with an
 * unordered limit(500) — once the league passed 500 receipts (533 and
 * counting; bots ack every post they fetch), an arbitrary slice of
 * receipts silently vanished from the app: posts Casey had seen showed
 * phantom "● N new" badges and 👀 Seen-by lines disappeared, mostly on
 * older posts. This hook subscribes only to receipts for the posts
 * actually loaded (batched `in` queries, 30 ids per chunk), so every
 * displayed post always has its full receipt set.
 */
export function useCoachReadsForPosts(postIds) {
  const [reads, setReads] = useState([]);
  const key = [...new Set(postIds || [])].sort().join(",");
  useEffect(() => {
    if (!isConfigured || !key) {
      setReads([]);
      return;
    }
    const ids = key.split(",");
    const chunks = [];
    for (let i = 0; i < ids.length; i += 30) chunks.push(ids.slice(i, i + 30));
    const byId = new Map();
    const unsubs = chunks.map((chunk) => {
      const q = query(
        collection(db, "coachReads"),
        where("postId", "in", chunk)
      );
      return onSnapshot(
        q,
        (snap) => {
          for (const d of snap.docs) byId.set(d.id, { id: d.id, ...d.data() });
          setReads([...byId.values()]);
        },
        () => {}
      );
    });
    return () => unsubs.forEach((u) => u());
  }, [key]);
  return { reads };
}

/** Stamp that `reader` ({uid, name}) has read a Corner post. Idempotent. */
export async function markCoachPostRead(postId, reader) {
  if (!postId || !reader?.uid) return;
  const ref = doc(db, "coachReads", `${postId}__${reader.uid}`);
  await setDoc(
    ref,
    {
      postId,
      readerUid: reader.uid,
      readerName: reader.name || "Coach",
      at: serverTimestamp(),
    },
    { merge: true }
  );
}

function randomCode(len = 8) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alikes
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => alphabet[n % alphabet.length]).join("");
}

/** Athlete side: mint a one-time link code for their coach's bot. */
export async function createCoachLinkCode(athlete, coachName) {
  const code = randomCode(8);
  await setDoc(doc(db, "coachLinks", code), {
    athleteId: athlete.id,
    athleteName: athlete.name || "",
    coachName: String(coachName || athlete.coachName || "Coach").trim(),
    createdBy: athlete.id,
    usedBy: null,
    date: todayStr(),
    createdAt: serverTimestamp(),
  });
  return code;
}

/** The coach bot linked to an athlete (at most one active link). */
export function useMyCoachBot(athleteId) {
  const [bot, setBot] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!isConfigured || !athleteId) {
      setLoading(false);
      return;
    }
    const q = query(collection(db, "coachBots"), where("athleteId", "==", athleteId));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setBot(docs[0] || null);
        setLoading(false);
      },
      () => setLoading(false)
    );
    return unsub;
  }, [athleteId]);
  return { bot, loading };
}

/** Athlete side: revoke (or restore) their coach bot's Corner access. */
export async function setCoachBotActive(botUid, active) {
  await updateDoc(doc(db, "coachBots", botUid), { active: !!active });
}

/* ---------------- page views ---------------- */

/**
 * Page-view counter (Casey, Nov 25, 2026): one event per page mount
 * per athlete, written by the app shell on every route change.
 * { athleteId, page, date, createdAt } in /pageViews.
 */
export async function logPageView(athleteId, page) {
  if (!isConfigured || !athleteId || !page) return;
  await addDoc(collection(db, "pageViews"), {
    athleteId,
    page,
    date: todayStr(),
    createdAt: serverTimestamp(),
  });
}

/** All page-view events — the league is tiny; totals aggregate client-side. */
export function usePageViews() {
  const [views, setViews] = useState([]);
  useEffect(() => {
    if (!isConfigured) return undefined;
    const unsub = onSnapshot(
      collection(db, "pageViews"),
      (snap) => setViews(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      () => {}
    );
    return unsub;
  }, []);
  return { views };
}

/* ---------------- invites ---------------- */

export function randomInviteCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 8; i++)
    s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export async function createInvite(createdByUid) {
  const code = randomInviteCode();
  await setDoc(doc(db, "invites", code), {
    createdBy: createdByUid,
    usedBy: null,
    createdAt: serverTimestamp(),
  });
  return code;
}

export function useMyInvites(uid) {
  const [invites, setInvites] = useState([]);
  useEffect(() => {
    if (!isConfigured || !uid) return;
    const unsub = onSnapshot(collection(db, "invites"), (snap) => {
      setInvites(
        snap.docs
          .map((d) => ({ code: d.id, ...d.data() }))
          .filter((i) => i.createdBy === uid)
      );
    });
    return unsub;
  }, [uid]);
  return invites;
}

export async function getInvite(code) {
  const snap = await getDoc(doc(db, "invites", code.toUpperCase()));
  return snap.exists() ? { code: snap.id, ...snap.data() } : null;
}

/* ---------------- handicap ---------------- */

export async function updateHandicap(uid, value, reason) {
  const ref = doc(db, "athletes", uid);
  const snap = await getDoc(ref);
  const data = snap.data() || {};
  const history = [...(data.handicapHistory || [])];
  // Close out is implicit: handicapAt() always uses the latest entry <= date.
  history.push({ value, effectiveFrom: todayStr(), reason });
  await updateDoc(ref, { handicap: value, handicapHistory: history });
}

/* ---------------- demo seed ---------------- */

export async function seedDemoData() {
  const { athletes, sessions } = buildSeedData();
  const batch = writeBatch(db);
  for (const a of athletes) {
    batch.set(doc(db, "athletes", a.id), { ...a, createdAt: serverTimestamp() });
  }
  for (const s of sessions) {
    const { id, ...rest } = s;
    batch.set(doc(db, "sessions", id), { ...rest, createdAt: serverTimestamp() });
  }
  await batch.commit();
}

/**
 * Delete every doc flagged demo == true (demo athletes + their sessions).
 * Real athlete data is never touched. Rules allow any signed-in user to
 * delete demo-flagged docs (see firestore.rules).
 */
export async function clearDemoData() {
  const [aSnap, sSnap] = await Promise.all([
    getDocs(query(collection(db, "athletes"), where("demo", "==", true))),
    getDocs(query(collection(db, "sessions"), where("demo", "==", true))),
  ]);
  const batch = writeBatch(db);
  aSnap.docs.forEach((d) => batch.delete(d.ref));
  sSnap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  return aSnap.size + sSnap.size;
}

/* ---------------- auth state ---------------- */

export function useAuthUser() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!isConfigured) {
      setReady(true);
      return;
    }
    return onAuthStateChanged(auth, (u) => {
      setUser(u);
      setReady(true);
    });
  }, []);
  return { user, ready };
}

export function useMyAthlete(uid) {
  const [athlete, setAthlete] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!isConfigured || !uid) {
      setLoading(false);
      return;
    }
    const unsub = onSnapshot(
      doc(db, "athletes", uid),
      (snap) => {
        setAthlete(snap.exists() ? { id: snap.id, ...snap.data() } : null);
        setLoading(false);
      },
      () => setLoading(false)
    );
    return unsub;
  }, [uid]);
  return { athlete, loading };
}

/**
 * The Trophy combined-image slot (Casey, Nov 19, 2026): when one
 * athlete holds BOTH the Throne and the Trophy, their coach writes
 * a combined statue-holding-trophy image (Firebase Storage) and
 * points this doc at it — { url, athleteId, cupLevel, statueTier }.
 * The app reads it live and only displays it while it still matches
 * the current standings, so a stale slot can never show the wrong
 * picture. Null when no double-hold image is published.
 */
export function useTrophySlot() {
  const [slot, setSlot] = useState(null);
  useEffect(() => {
    if (!isConfigured) return;
    const unsub = onSnapshot(
      doc(db, "appState", "trophyCombined"),
      (snap) => setSlot(snap.exists() ? { id: snap.id, ...snap.data() } : null),
      () => setSlot(null)
    );
    return unsub;
  }, []);
  return slot;
}

/**
 * The coronation video slot (Casey, Dec 29, 2026): appState/
 * seasonVideo = { url, seasonLabel }. The splash only plays it
 * while seasonLabel matches the reigning season, so last
 * season's video can never greet the new champion. Written via
 * the coach bridge (`season-video set`) — swapping the video
 * needs no redeploy.
 */
export function useSeasonVideo() {
  const [slot, setSlot] = useState(null);
  useEffect(() => {
    if (!isConfigured) return;
    const unsub = onSnapshot(
      doc(db, "appState", "seasonVideo"),
      (snap) => setSlot(snap.exists() ? { id: snap.id, ...snap.data() } : null),
      () => setSlot(null)
    );
    return unsub;
  }, []);
  return slot;
}
