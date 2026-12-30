/**
 * Athlete statue portraits (Casey, Nov 16–17, 2026): a full tiered
 * ladder of generated trophy statues per athlete, bundled as static
 * assets in public/statues/. Every athlete has NINE portraits:
 *
 *   Win side (Throne reign, consecutive weekly wins):
 *     T1 gold · T2 bright gold · T3 radiant gold · T4 THE
 *     COLOSSUS (monument on a stepped pedestal) · T5 THE
 *     ASCENDANT (levitating diamond) — reshuffled Dec 17–19,
 *     2026: platinum read as a downgrade from gold, so radiant
 *     gold dropped to T3 and the top end escalates by scale and
 *     prominence instead of material.
 *   Loss side (Spoon streak, consecutive last-place finishes):
 *     L1 tarnished bronze, obese · L2 corroded verdigris/rust ·
 *     L3 cracked clay · L4 crumbling clay, sunk in sludge ·
 *     L5 dissolved clay, face in the rubble (Pat only) — shifted
 *     Dec 19, 2026: the old L1 (sad but still gold and fit) was
 *     barely a punishment, so the whole ladder dropped a step and
 *     a new bottom tier was generated. Graham's new L4 art is
 *     still outstanding (image tool blocked it Dec 19); he caps
 *     at L3 until it exists.
 *
 * (This replaces the Nov 16 design where one gold master portrait was
 * escalated by CSS filters; Casey asked for a different statue image
 * per tier, generated Nov 17, 2026, faces matched per athlete.)
 * Keyed by athleteId with the display name as fallback, mirroring
 * avatars.js (same IDs, verified Nov 15, 2026).
 */
const STATUE_SLUG_BY_ATHLETE_ID = {
  "jnvRd5FdaXM8PRHGKY8GJJCG9Cs1": "casey", // Casey Gergely
  "iMPdZlvQjoWVwrPcAvTCsmm2PQC2": "pat", // Pat Edwards (Patrick Boreskie)
  "MxXK68G3gsUjWiqrM9FYJesIrs52": "braeden", // Braeden Taylor
  "ey5MXHvO45Ubc4SLEFtsBFjHc1k2": "graham", // Graham O'Bray
};

const STATUE_SLUG_BY_NAME = {
  "Casey Gergely": "casey",
  "Pat Edwards": "pat",
  "Patrick Boreskie": "pat",
  "Braeden Taylor": "braeden",
  "Graham O’Bray": "graham",
};

/** Statue asset slug ("casey" | "pat" | "braeden" | "graham") or null. */
export function statueSlugFor(athlete) {
  if (!athlete) return null;
  return (
    STATUE_SLUG_BY_ATHLETE_ID[athlete.id] ||
    STATUE_SLUG_BY_NAME[athlete.name] ||
    null
  );
}

export const STATUE_MAX_WIN_TIER = 5;
export const STATUE_MAX_LOSS_TIER = 4;

/**
 * Per-athlete loss-tier caps: Pat's ladder runs one deeper than
 * everyone else's (L5 dissolved clay — he was the one living down
 * there). Graham caps at L3 until his crumbling-clay L4 art is
 * generated (Dec 19, 2026). Pointing a tier URL at a file that
 * doesn't exist would render a broken image, so caps track the
 * art that actually exists.
 */
export const STATUE_MAX_LOSS_TIER_BY_SLUG = { pat: 5, graham: 3 };

/** Highest loss tier with a generated statue for this athlete (default 4). */
export function statueMaxLossTierFor(athlete) {
  const slug = statueSlugFor(athlete);
  return STATUE_MAX_LOSS_TIER_BY_SLUG[slug] || STATUE_MAX_LOSS_TIER;
}

/**
 * Tiered statue URL for an athlete. `side` is "win" (Throne reign,
 * tier 1..5) or "loss" (Spoon streak, tier 1..4); out-of-range tiers
 * clamp to the ladder. Returns null for an athlete with no statues.
 */
export function statueTierUrlFor(athlete, side, tier) {
  const slug = statueSlugFor(athlete);
  if (!slug) return null;
  if (side === "loss") {
    const t = Math.max(1, Math.min(statueMaxLossTierFor(athlete), Number(tier) || 1));
    return `/statues/${slug}-l${t}.webp`;
  }
  const t = Math.max(1, Math.min(STATUE_MAX_WIN_TIER, Number(tier) || 1));
  return `/statues/${slug}-t${t}.webp`;
}

/** The base trophy statue (win tier 1). */
export function statueUrlFor(athlete) {
  return statueTierUrlFor(athlete, "win", 1);
}

/**
 * Trophy cups (Casey, Nov 18–19, 2026): the rolling-title cups in
 * public/trophies/, one per athlete per level (L1–L10) — the
 * holder's face engraved on the cup, escalating in absurdity every
 * level. Generated Nov 18, 2026 (masters in statue-assets/trophy-cups/).
 */
export const TROPHY_CUP_MAX_LEVEL = 20;

/**
 * Per-athlete cup caps (Casey, Nov 25, 2026): Graham's and Pat's
 * face-fixed cups above these levels came out wrong and are parked
 * for a re-do, so their displayed cup clamps here until the fixed
 * files land. Everyone else runs to TROPHY_CUP_MAX_LEVEL.
 */
export const TROPHY_CUP_CAP_BY_SLUG = { graham: 9, pat: 6 };

/** Trophy cup URL for an athlete at a cup level (1..20, clamped). */
export function trophyCupUrlFor(athlete, level) {
  const slug = statueSlugFor(athlete);
  if (!slug) return null;
  const cap = TROPHY_CUP_CAP_BY_SLUG[slug] || TROPHY_CUP_MAX_LEVEL;
  const t = Math.max(1, Math.min(cap, TROPHY_CUP_MAX_LEVEL, Number(level) || 1));
  return `/trophies/${slug}-l${t}.webp`;
}

/** The base sad statue (loss tier 1). */
export function sadStatueUrlFor(athlete) {
  return statueTierUrlFor(athlete, "loss", 1);
}

export const STATUE_MATERIALS = [
  "Gold",
  "Bright gold",
  "Radiant gold",
  "The Colossus",
  "The Ascendant",
];

/** Win-side material name for a reign tier (1..5, clamped). */
export function statueMaterialFor(tier) {
  const t = Math.max(1, Math.min(5, Number(tier) || 1));
  return STATUE_MATERIALS[t - 1];
}

export const STATUE_LOSS_TIERS = [
  "Tarnished bronze",
  "Corroded bronze",
  "Cracked clay",
  "Crumbling clay",
  "Dissolved clay",
];

/** Loss-side material name for a spoon-streak tier (1..5, clamped). */
export function statueLossNameFor(tier) {
  const t = Math.max(1, Math.min(STATUE_LOSS_TIERS.length, Number(tier) || 1));
  return STATUE_LOSS_TIERS[t - 1];
}

/**
 * Season champion glamour shots (Casey, Dec 29, 2026): cheesy
 * early-2000s portrait — looking off top-right, awkward smile,
 * radiant glory background — shown beside the brand in the
 * header while that athlete reigns over a season. Generated per
 * champion as needed; slugs listed here are the ones that exist.
 */
export const GLAMOUR_SLUGS = new Set(["braeden"]);

/** Glamour-shot URL for an athlete, or null if none generated yet. */
export function glamourUrlFor(athlete) {
  const slug = statueSlugFor(athlete);
  return slug && GLAMOUR_SLUGS.has(slug)
    ? `/statues/${slug}-glamour.webp`
    : null;
}
