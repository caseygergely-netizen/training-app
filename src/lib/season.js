/**
 * Season Takeover + naming rights (Casey, Dec 29, 2026): the
 * quarterly season race finally has a prize. Whoever wins a
 * calendar quarter reigns over the NEXT quarter — the app wears
 * them all season:
 *
 *   - the season is named for them ("The Season of Braeden")
 *   - their statue rides in the header on every screen
 *   - their accent colour replaces the app default
 *   - the Dashboard opens on their champion hero
 *   - a coronation splash (winner video) greets everyone on
 *     first open in the season's first four days, with a replay
 *     button on the Dashboard for that window
 *   - a permanent Hall of Champions plaque per quarter
 *
 * Everything derives from session data — no stored champion to go
 * stale. The only stored piece is the coronation video URL
 * (appState/seasonVideo, see firestore.js), matched to the season
 * label so a stale video can never play for the wrong champion.
 *
 * Preview gate (Casey, Dec 29, 2026 — "test it before they see
 * it"): opening the app with ?seasonpreview=1 arms a per-browser
 * preview that treats the current quarter's leader as champion
 * and next quarter as the season, splash included. Nobody else
 * sees anything. ?seasonpreview=0 disarms it. The preview splash
 * uses its own seen-key, so previewing never consumes the real
 * Jan 1 coronation.
 */
import { quarterOf, rangeStandings, addDays, todayStr } from "./points.js";
import { statueSlugFor } from "./statues.js";

/** Accent colour each champion brings to their season. */
export const SEASON_ACCENTS = {
  braeden: "#8b5cf6", // purple beanie
  casey: "#e8c15a", // gold laurel
  graham: "#e05252", // red plaid cap
  pat: "#e07b39", // ginger
};

const DEFAULT_ACCENT = "#c6ff4a";
/** Days from season start the coronation splash + replay live. */
export const SPLASH_WINDOW_DAYS = 4;

function diffDays(fromStr, toStr) {
  const a = Date.parse(`${fromStr}T00:00:00Z`);
  const b = Date.parse(`${toStr}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

/**
 * Champion of the quarter containing anyDateInQuarter: top of the
 * quarter's raw standings (season race is never taxed/boosted).
 * Null when nobody scored that quarter.
 */
export function championOfQuarter(sessions, athletes, anyDateInQuarter) {
  const q = quarterOf(anyDateInQuarter);
  const rows = rangeStandings(sessions, athletes, q.start, q.end);
  if (!rows.length || rows[0].points <= 0) return null;
  return {
    athlete: rows[0].athlete,
    points: rows[0].points,
    margin: rows[1] ? rows[0].points - rows[1].points : rows[0].points,
    quarter: q,
    rows,
  };
}

/**
 * Every completed quarter's champion, newest first — the Hall of
 * Champions. Quarters with no scoring are skipped (the league
 * didn't exist yet).
 */
export function hallOfChampions(sessions, athletes, asOf = todayStr()) {
  if (!sessions.length || !athletes.length) return [];
  const first = sessions.reduce(
    (m, s) => (s.date && s.date < m ? s.date : m),
    sessions[0].date || asOf
  );
  const current = quarterOf(asOf);
  const out = [];
  let cursor = quarterOf(first);
  while (cursor.start < current.start) {
    const champ = championOfQuarter(sessions, athletes, cursor.start);
    if (champ) out.push(champ);
    cursor = quarterOf(addDays(cursor.end, 1));
  }
  return out.reverse();
}

function withSeason(champ, season) {
  return {
    ...champ,
    season,
    seasonName: `The Season of ${champ.athlete.name.split(" ")[0]}`,
  };
}

/**
 * The reigning champion for the quarter containing asOf: last
 * quarter's winner, reigning over this quarter. Null in the
 * league's first quarter (no completed quarter behind it).
 */
export function reigningChampion(sessions, athletes, asOf = todayStr()) {
  const current = quarterOf(asOf);
  const champ = championOfQuarter(sessions, athletes, addDays(current.start, -1));
  return champ ? withSeason(champ, current) : null;
}

/** Preview champion: current quarter's leader, reigning next quarter. */
function previewChampion(sessions, athletes, asOf) {
  const current = quarterOf(asOf);
  const rows = rangeStandings(sessions, athletes, current.start, asOf);
  if (!rows.length || rows[0].points <= 0) return null;
  const champ = {
    athlete: rows[0].athlete,
    points: rows[0].points,
    margin: rows[1] ? rows[0].points - rows[1].points : rows[0].points,
    quarter: current,
    rows,
  };
  return withSeason(champ, quarterOf(addDays(current.end, 1)));
}

/** Per-browser preview gate: ?seasonpreview=1 arms, =0 disarms. */
export function seasonPreviewOn() {
  try {
    const p = new URLSearchParams(window.location.search).get("seasonpreview");
    if (p === "1") localStorage.setItem("fomo.seasonPreview", "1");
    if (p === "0") localStorage.removeItem("fomo.seasonPreview");
    return localStorage.getItem("fomo.seasonPreview") === "1";
  } catch {
    return false;
  }
}

/**
 * Everything the takeover UI needs, or null when no champion
 * reigns. splashWindow is true during the season's first
 * SPLASH_WINDOW_DAYS (always true in preview).
 */
export function seasonState(sessions, athletes, asOf = todayStr()) {
  if (!sessions.length || !athletes.length) return null;
  const preview = seasonPreviewOn();
  const champ = preview
    ? previewChampion(sessions, athletes, asOf)
    : reigningChampion(sessions, athletes, asOf);
  if (!champ) return null;
  const dayOfSeason = diffDays(champ.season.start, asOf);
  return {
    ...champ,
    preview,
    dayOfSeason,
    splashWindow: preview || (dayOfSeason >= 0 && dayOfSeason < SPLASH_WINDOW_DAYS),
    accent: SEASON_ACCENTS[statueSlugFor(champ.athlete)] || DEFAULT_ACCENT,
  };
}

/** localStorage key marking the coronation splash as seen. */
export function splashSeenKey(season) {
  return `fomo.seasonSplash.${season.season.label}${season.preview ? ".preview" : ""}`;
}
