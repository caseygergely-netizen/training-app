import { Link } from "react-router-dom";
import { useAthletes, useSessions, useReviewFlags, useTrophySlot, useSeasonVideo, usePageViews, seedDemoData, clearDemoData } from "../lib/firestore.js";
import { seasonState, hallOfChampions } from "../lib/season.js";
import SeasonSplash from "../components/SeasonSplash.jsx";
import { useAuth } from "../App.jsx";
import Onboarding from "./Onboarding.jsx";
import {
  rolling14Day,
  rangeStandings,
  hypeBadges,
  weeklyWinners,
  quarterlyStandings,
  currentThrone,
  trophyState,
  REST_RULES_FROM,
  kingHasFallen,
  hallOfKings,
  currentSpoon,
  throneGrip,
  weeklyRecap,
  taxedWeeklyStandings,
  mondayOf,
  addDays,
  todayStr,
  prettyDate,
  SPORT_META,
} from "../lib/points.js";
import { achievementUnlocksInWeek } from "../lib/achievements.js";
import RaceLane, { LANE_COLORS } from "../components/RaceLane.jsx";
import Avatar from "../components/Avatar.jsx";
import Statue from "../components/Statue.jsx";
import TrophyPedestal from "../components/TrophyPedestal.jsx";
import WeeklyRecap from "../components/WeeklyRecap.jsx";
import { statueUrlFor, sadStatueUrlFor, statueTierUrlFor } from "../lib/statues.js";
import { Fragment, useState } from "react";

function TrendArrow({ delta, prior }) {
  if (prior === 0 && delta === 0) return <span className="trend flat">—</span>;
  if (delta > 0)
    return <span className="trend up">▲ {delta}</span>;
  if (delta < 0)
    return <span className="trend down">▼ {Math.abs(delta)}</span>;
  return <span className="trend flat">—</span>;
}

function athleteName(athletes, id) {
  return athletes.find((a) => a.id === id)?.name || "Unknown";
}

/**
 * What's popular (Casey, Nov 25, 2026): all-time page-view totals
 * from /pageViews, quiet card at the bottom of the Dashboard.
 */
function PagePopularityCard() {
  const { views } = usePageViews();
  if (!views.length) return null;
  const counts = {};
  for (const v of views) counts[v.page] = (counts[v.page] || 0) + 1;
  const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return (
    <div className="card">
      <h3>📊 What's popular</h3>
      <p className="small muted">Page views across the league, all time.</p>
      {rows.map(([page, n]) => (
        <div className="hist-row" key={page}>
          <span>{page}</span>
          <strong>{n}</strong>
        </div>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const { athletes, loading: aLoading } = useAthletes();
  const { sessions, loading: sLoading } = useSessions();
  const { flags } = useReviewFlags();
  const trophySlot = useTrophySlot();
  const seasonVideo = useSeasonVideo();
  const { athlete } = useAuth();
  const [replayOpen, setReplayOpen] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seedError, setSeedError] = useState("");
  const [clearing, setClearing] = useState(false);
  const [recapClosed, setRecapClosed] = useState(false);

  const loading = aLoading || sLoading;
  const asOf = todayStr();
  const board = rolling14Day(sessions, athletes, asOf);
  // Layout (Casey, Nov 16, 2026): prestige first, live action second,
  // history last — Throne hero → the Spoon strip → this week's race
  // → rolling 14-day board → season race → Hall of Kings →
  // past winners → hype chips.
  const weekStart = mondayOf(asOf);
  const throne = currentThrone(sessions, athletes, asOf, flags);
  // The Trophy (Nov 19, 2026): the rolling-board title, displayed
  // beside the Throne in the hero. A DOUBLE-HOLD (same athlete on
  // both titles) shows one combined image once the holder's coach
  // publishes it to the slot — the slot only counts while it still
  // matches the live standings (athlete, cup level, statue tier).
  const trophy = trophyState(sessions, athletes, asOf);
  const doubleHolder =
    trophy.holders.find((t) =>
      (throne?.holders || []).some((h) => h.athlete.id === t.athlete.id)
    ) || null;
  const doubleReign = doubleHolder
    ? throne.holders.find((h) => h.athlete.id === doubleHolder.athlete.id)
    : null;
  const combinedUrl =
    doubleHolder &&
    trophySlot &&
    trophySlot.url &&
    trophySlot.athleteId === doubleHolder.athlete.id &&
    Number(trophySlot.cupLevel) === doubleHolder.level &&
    Number(trophySlot.statueTier) ===
      Math.max(1, Math.min(5, doubleReign?.reignWeeks || 1))
      ? trophySlot.url
      : null;
  const pedestalCount =
    (throne?.holders.length || 0) + trophy.holders.length - (combinedUrl ? 1 : 0);
  const spoon = currentSpoon(sessions, athletes, asOf);
  const grip = throneGrip(sessions, athletes, asOf, flags);
  const bleeding = grip ? grip.find((g) => g.bleeding) : null;
  const fallen = kingHasFallen(sessions, athletes, asOf, flags);
  // Golden-asterisk wins by week, for the past-winners markers.
  const goldenByWeek = new Set();
  for (const w of throne?.history || [])
    for (const a of w.winners)
      if (w.goldenByWinner?.[a.id]) goldenByWeek.add(`${w.weekStart}|${a.id}`);
  // Comeback wins by week ("The King Has Not Fallen"), same markers.
  const comebackByWeek = new Set();
  for (const w of throne?.history || [])
    for (const a of w.winners)
      if (w.comebackByWinner?.[a.id]) comebackByWeek.add(`${w.weekStart}|${a.id}`);
  const hall = hallOfKings(sessions, athletes, asOf, flags);
  const weekRows = taxedWeeklyStandings(sessions, athletes, weekStart, throne, spoon);
  const reignById = {};
  for (const h of throne?.holders || []) reignById[h.athlete.id] = h.reignWeeks;
  const spoonById = {};
  for (const h of spoon.holders) spoonById[h.athlete.id] = h;
  // On Fire: the rolling 7-day points leader wears the flame.
  const fireRows = rangeStandings(sessions, athletes, addDays(asOf, -6), asOf);
  const fireTop = fireRows.length > 0 ? fireRows[0].points : 0;
  const fireIds = new Set(
    fireTop > 0 ? fireRows.filter((r) => r.points === fireTop).map((r) => r.athlete.id) : []
  );
  const pastWinners = weeklyWinners(sessions, athletes, asOf, flags);
  // Monday-morning recap (Casey, Nov 16, 2026): the coronation for
  // the week just closed, shown once per week per browser — the key
  // is the recapped week's Monday, so a new week re-arms it.
  const recap = weeklyRecap(sessions, athletes, asOf, flags);
  const recapAchievements = recap
    ? achievementUnlocksInWeek(sessions, athletes, flags, recap.weekStart, asOf)
    : [];
  const recapSeen = (() => {
    if (!recap) return true;
    try {
      return localStorage.getItem(`fomo.recapSeen.${recap.weekStart}`) === "1";
    } catch {
      return false;
    }
  })();
  const showRecap = !!recap && !recapSeen && !recapClosed;
  function closeRecap() {
    try {
      if (recap) localStorage.setItem(`fomo.recapSeen.${recap.weekStart}`, "1");
    } catch {
      /* private mode — the in-state close still applies */
    }
    setRecapClosed(true);
  }
  const { quarter, rows: quarterRows } = quarterlyStandings(sessions, athletes, asOf);
  // Season Takeover (Dec 29, 2026): reigning champion, coronation
  // replay, Hall of Champions plaques.
  const season = seasonState(sessions, athletes, asOf);
  const champHall = hallOfChampions(sessions, athletes, asOf);
  const seasonVideoUrl =
    season &&
    seasonVideo?.url &&
    seasonVideo.seasonLabel === season.season.label
      ? seasonVideo.url
      : null;
  const badges = hypeBadges(sessions, athletes, asOf);
  const hasDemo =
    athletes.some((a) => a.demo) || sessions.some((s) => s.demo);

  async function handleSeed() {
    setSeeding(true);
    setSeedError("");
    try {
      await seedDemoData();
    } catch (e) {
      setSeedError(e.message || "Seeding failed.");
    } finally {
      setSeeding(false);
    }
  }

  async function handleClearDemo() {
    if (
      !window.confirm(
        "Remove all demo athletes and sessions? Your real data stays untouched."
      )
    )
      return;
    setClearing(true);
    setSeedError("");
    try {
      await clearDemoData();
    } catch (e) {
      setSeedError(e.message || "Could not remove demo data.");
    } finally {
      setClearing(false);
    }
  }

  if (loading) {
    return (
      <div className="page">
        <div className="skel" style={{ height: 200, marginBottom: 12 }} />
        <div className="skel" style={{ height: 120 }} />
      </div>
    );
  }

  // First-run setup: a brand-new athlete (no sessions of their own, setup
  // not finished or skipped) gets the wizard instead of the board.
  const mySessions = athlete
    ? sessions.filter((s) => s.athleteId === athlete.id)
    : [];
  if (athlete && !athlete.onboarded && mySessions.length === 0) {
    return <Onboarding athlete={athlete} />;
  }

  return (
    <div className="page">
      <h1>🏆 The Board</h1>
      <p className="sub">
        Points = load × handicap — the king is taxed, the spoon is
        boosted, and everyone is watching.
      </p>
      {athlete && mySessions.length === 0 && sessions.length > 0 && (
        <div className="card" style={{ borderColor: "#3a4a1f" }}>
          <h3>🏁 Start here</h3>
          <p className="small" style={{ lineHeight: 1.55 }}>
            You're on the board with zero sessions — the goose egg is
            temporary. Log a workout, or paste a coach block from your AI
            coach, and you're racing.
          </p>
          <Link to="/coaches-hub" className="btn" style={{ marginTop: 8 }}>
            ➕ Log your first session
          </Link>
        </div>
      )}
      {seedError && <div className="error">{seedError}</div>}
      {hasDemo && (
        <div style={{ marginBottom: 12 }}>
          <button className="btn ghost" onClick={handleClearDemo} disabled={clearing}>
            {clearing ? "Removing demo data…" : "Remove demo data"}
          </button>
        </div>
      )}

      {sessions.length === 0 ? (
        <div className="empty">
          <div className="big">🌱</div>
          <p>No sessions yet. Load the demo data to see the app come alive, or log your first session.</p>
          {seedError && <div className="error">{seedError}</div>}
          <button className="btn" onClick={handleSeed} disabled={seeding}>
            {seeding ? "Loading demo data…" : "Load demo data"}
          </button>
          <div style={{ marginTop: 10 }}>
            <Link to="/coaches-hub" className="btn ghost">Log a session instead</Link>
          </div>
        </div>
      ) : (
        <>
          {/* ——— 0 · Season Takeover champion hero (Dec 29, 2026) ——— */}
          {season && (
            <div className="card season-hero">
              {statueTierUrlFor(season.athlete, "win", 4) && (
                <img
                  className="season-hero-img"
                  src={statueTierUrlFor(season.athlete, "win", 4)}
                  alt=""
                />
              )}
              <div className="season-hero-bar">
                <div className="season-hero-title">
                  👑 Home of the {season.quarter.label} Champion —{" "}
                  {season.athlete.name}
                </div>
                <div className="small muted">
                  {Math.round(season.points).toLocaleString()} points, won by{" "}
                  {Math.round(season.margin).toLocaleString()} ·{" "}
                  {season.season.label} is {season.seasonName}
                  {season.preview ? " · preview, only you see this" : ""}
                </div>
                {season.splashWindow && (
                  <button
                    className="btn season-replay"
                    onClick={() => setReplayOpen(true)}
                  >
                    ▶ Replay the coronation
                  </button>
                )}
              </div>
            </div>
          )}
          {replayOpen && season && (
            <SeasonSplash
              season={season}
              videoUrl={seasonVideoUrl}
              onClose={() => setReplayOpen(false)}
            />
          )}
          {/* ——— 1 · The Throne hero ——— */}
          <div className="card throne-card throne-hero">
            <div className={`hero-pedestals${pedestalCount >= 2 ? " duo" : ""}`}>
            {throne ? (
              throne.holders.map((h) =>
                combinedUrl && doubleHolder && h.athlete.id === doubleHolder.athlete.id ? (
                  <TrophyPedestal
                    key={h.athlete.id}
                    holder={doubleHolder}
                    combinedUrl={combinedUrl}
                    throneHolder={h}
                  />
                ) : (
                <Fragment key={h.athlete.id}>
                  {statueUrlFor(h.athlete) ? (
                    <Statue
                      athlete={h.athlete}
                      reign={h.reignWeeks}
                      variant="hero"
                      unveilWatch
                      goldenAsterisk={h.goldenAsterisk}
                      overlay={
                        <>
                          <div className="throne-name">{h.athlete.name}</div>
                          <div className="throne-title">
                            👑 {h.title} · reign of {h.reignWeeks} week
                            {h.reignWeeks === 1 ? "" : "s"}
                            {h.goldenAsterisk ? " ✳" : ""}
                          </div>
                          <div className="small" style={{ color: "#d8deea" }}>
                            Won the week of {prettyDate(throne.weekStart)} —
                            defends this week at{" "}
                            <strong>×{h.taxFactor.toFixed(2)}</strong> (dynasty
                            tax, weekly-race points only)
                            {h.goldenAsterisk
                              ? " · ✳ GOLDEN ASTERISK: this crown was won on the spoon boost. Well deserved."
                              : ""}
                            {h.comeback
                              ? " · 👑 THE KING HAS NOT FALLEN: this reign includes a comeback win — declared dead mid-week, won anyway."
                              : ""}
                          </div>
                        </>
                      }
                    />
                  ) : (
                    <div className="throne-holder">
                      <Avatar athlete={h.athlete} size={84} reign={h.reignWeeks} crownScale={1.05} />
                      <div>
                        <div className="throne-name">{h.athlete.name}</div>
                        <div className="throne-title">
                          {h.title} · reign of {h.reignWeeks} week
                          {h.reignWeeks === 1 ? "" : "s"}
                        </div>
                        <div className="small muted" style={{ marginTop: 4 }}>
                          Won the week of {prettyDate(throne.weekStart)} — and
                          defends the throne this week at{" "}
                          <strong>×{h.taxFactor.toFixed(2)}</strong> (dynasty
                          tax on weekly-race points only).
                        </div>
                      </div>
                    </div>
                  )}
                </Fragment>
                )
              )
            ) : trophy.holders.length === 0 ? (
              <p className="small muted" style={{ margin: 6 }}>
                The throne sits empty. Win a weekly race to take it — then
                defend it, if you can.
              </p>
            ) : null}
            {!combinedUrl &&
              trophy.holders.map((t) => (
                <TrophyPedestal key={t.athlete.id} holder={t} />
              ))}
            </div>
            {!throne && trophy.holders.length > 0 ? (
              <p className="small muted" style={{ margin: 6 }}>
                The throne sits empty. Win a weekly race to take it — then
                defend it, if you can.
              </p>
            ) : null}
            {grip &&
              grip.map((g) =>
                g.challenger ? (
                  <div className="grip" key={g.holder.athlete.id}>
                    <div className="grip-label">
                      {g.bleeding ? (
                        <>
                          🩸 <strong>{g.challenger.name}</strong> is ahead{" "}
                          {g.challengerPoints}–{g.kingPoints} — the king is
                          bleeding
                        </>
                      ) : (
                        <>
                          Grip — nearest challenger {g.challenger.name} at{" "}
                          {g.gripPct}% of the king ({g.challengerPoints} vs{" "}
                          {g.kingPoints})
                        </>
                      )}
                    </div>
                    <div className="grip-track">
                      <div
                        className={`grip-fill${g.bleeding ? " bleeding" : ""}`}
                        style={{ width: `${Math.min(g.gripPct, 100)}%` }}
                      />
                    </div>
                  </div>
                ) : null
              )}
            <p className="small muted" style={{ marginTop: 10 }}>
              Win the week, take the Throne: reigns earn titles and a
              dynasty tax that keeps stepping down — no floor. Two
              straight last-place finishes arm the Spoon's boost:
              ×1.10, then +0.05 a week, no cap.
            </p>
          </div>

          {/* ——— 1b · The Spoon, on display (Casey, Dec 7, 2026) ——— */}
          {/* The weekly spoon only, at hero scale like the Throne
              and the Trophy: a big clear picture of the shame.
              Old spoon reigns are gone from the Dashboard — no
              Cellar history any more. No unveilWatch here: the
              hero shares the remembered-tier key with the Throne
              hero, and watching it would fire the ribbon every time
              the two surfaces disagreed (Nov 18, 2026). */}
          {spoon.holders.length > 0 && (
            <div className="card throne-card" style={{ marginTop: 12, borderColor: "#54627f" }}>
              <div className="hero-pedestals">
                {spoon.holders.map((h) =>
                  sadStatueUrlFor(h.athlete) ? (
                    <Statue
                      key={h.athlete.id}
                      athlete={h.athlete}
                      variant="hero"
                      spoonStreak={h.streak}
                      overlay={
                        <>
                          <div className="throne-name">🥄 {h.athlete.name}</div>
                          <div className="throne-title">
                            {h.title} · {h.streak}-week streak
                          </div>
                          <div className="small" style={{ color: "#d8deea" }}>
                            Serving the spoon this week
                            {h.boostActive
                              ? ` — climbing out at ×${h.boostFactor.toFixed(2)} (spoon boost, +0.05 a week, no cap)`
                              : " — two straight lasts arm the boost"}
                          </div>
                        </>
                      }
                    />
                  ) : (
                    <div className="throne-holder" key={h.athlete.id}>
                      <Avatar athlete={h.athlete} size={84} />
                      <div>
                        <div className="throne-name">🥄 {h.athlete.name}</div>
                        <div className="throne-title">
                          {h.title} · {h.streak}-week streak
                        </div>
                        <div className="small muted" style={{ marginTop: 4 }}>
                          Serving the spoon this week
                          {h.boostActive
                            ? ` — climbing out at ×${h.boostFactor.toFixed(2)}`
                            : ""}
                        </div>
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>
          )}

          {/* ——— 2 · This week's race ——— */}
          <h1 style={{ fontSize: 18, marginTop: 18 }}>🏁 This week's race</h1>
          <div className="card race-card" style={{ marginTop: 8 }}>
            {fallen.length > 0
              ? fallen.map((f) => (
                  <div className="fallen-banner" key={f.holder.athlete.id}>
                    👑 <strong>THE KING IS ON THE ROPES</strong> — {f.leader.name}{" "}
                    leads {f.holder.athlete.name} {f.leaderPoints}–
                    {f.kingPoints}, and closing the gap would take more
                    than a best-ever day ({f.bestDay} pts) on every one of
                    the {f.daysLeft} remaining day
                    {f.daysLeft === 1 ? "" : "s"}. By the numbers the reign
                    is gone — but numbers have been wrong before: win it
                    from here and it's a comeback for the ages. 👑 The
                    King Has Not Fallen, yet.
                  </div>
                ))
              : bleeding && (
                  <div className="bleeding-banner">
                    🩸 <strong>THE KING IS BLEEDING</strong> —{" "}
                    {bleeding.challenger.name} leads {bleeding.holder.athlete.name}{" "}
                    {bleeding.challengerPoints}–{bleeding.kingPoints} in this
                    week's race.
                  </div>
                )}
            {weekRows.map((row, i) => (
              <RaceLane
                key={row.athlete.id}
                row={row}
                topPoints={weekRows.length > 0 ? weekRows[0].points : 0}
                color={LANE_COLORS[i % LANE_COLORS.length]}
                reign={reignById[row.athlete.id] || 0}
                spoonStreak={spoonById[row.athlete.id]?.streak || 0}
                onFire={fireIds.has(row.athlete.id)}
                rankTitle={
                  row.rank === 2
                    ? "The Heir"
                    : row.rank === 3
                      ? "The Pretender"
                      : spoonById[row.athlete.id]?.title || ""
                }
                boardId="weekly"
              />
            ))}
            <p className="small muted" style={{ marginTop: 6 }}>
              Week of {prettyDate(mondayOf(asOf))} → {prettyDate(addDays(mondayOf(asOf), 6))} ·
              winner takes the trophy 🏆 — and the Throne 👑
              {throne
                ? ` — ${throne.holders.map((h) => h.athlete.name).join(" & ")} defend${
                    throne.holders.length === 1 ? "s" : ""
                  } it at ×${throne.holders[0].taxFactor.toFixed(2)}`
                : ""}
              {spoon.holders.some((h) => h.boostActive)
                ? ` · ${spoon.holders
                    .filter((h) => h.boostActive)
                    .map((h) => `${h.athlete.name} ×${h.boostFactor.toFixed(2)}`)
                    .join(" & ")} climb${
                    spoon.holders.filter((h) => h.boostActive).length === 1 ? "s" : ""
                  } with the spoon boost`
                : ""}{" "}
              {weekStart >= REST_RULES_FROM
                ? "Best 6 of 7 days count — a rest day is free. "
                : ""}
              — past winners below.
            </p>
            {weekRows.length > 0 && (
              <p className="small muted" style={{ marginTop: 4 }}>
                🥄 Spoon watch:{" "}
                {weekRows[weekRows.length - 1].athlete.name} is on cellar
                pace this week
                {spoon.holders.length > 0
                  ? ` · ${spoon.holders
                      .map(
                        (h) =>
                          `${h.athlete.name} holds the spoon at a ${h.streak}-week streak${
                            h.boostActive ? ` — ×${h.boostFactor.toFixed(2)} boost ARMED` : ""
                          }`
                      )
                      .join(" · ")}`
                  : ""}
                .
              </p>
            )}
          </div>

          {/* ——— 3 · Rolling 14-day board ——— */}
          <h1 style={{ fontSize: 18, marginTop: 18 }}>📊 Rolling 14 days</h1>
          <div className="card" style={{ padding: "6px 14px", marginTop: 8 }}>
            {board.map((row) => (
              <Link
                key={row.athlete.id}
                to={`/athletes/${row.athlete.id}`}
                className="board-row"
              >
                <div className={`rank r${row.rank <= 3 ? row.rank : 0}`}>
                  {row.rank}
                </div>
                <Avatar
                  athlete={row.athlete}
                  size={34}
                  reign={reignById[row.athlete.id] || 0}
                />
                <div className="grow">
                  <div className="ath-name">{row.athlete.name}</div>
                </div>
                <div>
                  <div className="pts">{row.points}</div>
                </div>
                <TrendArrow delta={row.delta} prior={row.prior} />
              </Link>
            ))}
          </div>
          {asOf >= REST_RULES_FROM && (
            <p className="small muted" style={{ marginTop: 6 }}>
              Best 12 of your 14 days count — two rest days are free. Lead
              this board to hold the Trophy 🏆.
            </p>
          )}

          {/* ——— 4 · Season race ——— */}
          <h1 style={{ fontSize: 18, marginTop: 18 }}>
            📅 {season ? `${season.seasonName} — ` : "Season race — "}
            {quarter.label}
          </h1>
          <div className="card race-card" style={{ marginTop: 8 }}>
            {quarterRows.map((row, i) => (
              <RaceLane
                key={row.athlete.id}
                row={row}
                topPoints={quarterRows.length > 0 ? quarterRows[0].points : 0}
                color={LANE_COLORS[i % LANE_COLORS.length]}
                reign={reignById[row.athlete.id] || 0}
                onFire={fireIds.has(row.athlete.id)}
                boardId="quarterly"
              />
            ))}
            <p className="small muted" style={{ marginTop: 6 }}>
              {prettyDate(quarter.start)} → {prettyDate(quarter.end)} · the long
              game — totals reset when the quarter turns. All-time records
              live on each athlete's profile, unranked by design.
            </p>
          </div>

          {/* ——— 5 · Hall of Kings ——— */}
          {hall.length > 0 && (
            <>
              <h1 style={{ fontSize: 18, marginTop: 18 }}>🏛️ Hall of Kings</h1>
              <div className="card" style={{ marginTop: 8 }}>
                {hall.length > 0 && (
                  <div className="hall">
                    {hall.map((r) => (
                      <div
                        className={`hall-king${r.current ? " current" : ""}`}
                        key={`${r.athlete.id}-${r.fromWeek}`}
                      >
                        {statueUrlFor(r.athlete) ? (
                          <Statue athlete={r.athlete} reign={r.weeks} variant="hall" goldenAsterisk={!!r.goldenAsterisk} />
                        ) : (
                          <Avatar
                            athlete={r.athlete}
                            size={44}
                            reign={r.weeks}
                          />
                        )}
                        <div className="hk-name">{r.athlete.name}{r.goldenAsterisk ? " ✳" : ""}</div>
                        <div className="hk-meta">
                          {r.weeks}-week reign
                          <br />
                          {r.title}
                          <br />
                          {r.current ? "👑 reigning" : prettyDate(r.fromWeek)}
                          {r.goldenAsterisk ? (
                            <>
                              <br />
                              ✳ includes a GOLDEN ASTERISK win
                            </>
                          ) : null}
                          {r.comeback ? (
                            <>
                              <br />
                              👑 includes a COMEBACK win — declared fallen,
                              won anyway
                            </>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ——— 5b · Hall of Champions (Dec 29, 2026) ——— */}
          {champHall.length > 0 && (
            <>
              <h1 style={{ fontSize: 18, marginTop: 18 }}>🏆 Hall of Champions</h1>
              <div className="card" style={{ marginTop: 8 }}>
                {champHall.map((c) => (
                  <div className="champ-plaque" key={c.quarter.label}>
                    {statueTierUrlFor(c.athlete, "win", 4) && (
                      <img
                        className="champ-plaque-img"
                        src={statueTierUrlFor(c.athlete, "win", 4)}
                        alt=""
                      />
                    )}
                    <div>
                      <div className="champ-plaque-kick">{c.quarter.label} CHAMPION</div>
                      <div className="champ-plaque-name">
                        {c.athlete.name.toUpperCase()}
                      </div>
                      <div className="small muted">
                        {Math.round(c.points).toLocaleString()} points · margin{" "}
                        {Math.round(c.margin).toLocaleString()}
                      </div>
                    </div>
                  </div>
                ))}
                <p className="small muted" style={{ marginTop: 8 }}>
                  Win the quarter, reign over the next: the season takes
                  your name, the app wears your colours.
                </p>
              </div>
            </>
          )}

          {/* ——— 6 · Past weekly winners ——— */}
          <h1 style={{ fontSize: 18, marginTop: 18 }}>🏆 Past weekly winners</h1>
          <div className="card" style={{ marginTop: 8 }}>
            {pastWinners.length === 0 ? (
              <p className="small muted">
                No completed weeks yet — the first trophy lands when this
                week closes Sunday night.
              </p>
            ) : (
              pastWinners.slice(0, 8).map((w) => {
                const anyAsterisk = w.winners.some(
                  (a) => w.asteriskByWinner?.[a.id]
                );
                const anyGolden = w.winners.some((a) =>
                  goldenByWeek.has(`${w.weekStart}|${a.id}`)
                );
                const anyComeback = w.winners.some((a) =>
                  comebackByWeek.has(`${w.weekStart}|${a.id}`)
                );
                return (
                  <div className="hist-row" key={w.weekStart}>
                    <div>
                      🏆 Week of {prettyDate(w.weekStart)}
                      <div className="small muted">
                        {w.winners
                          .map(
                            (a) =>
                              a.name +
                              (goldenByWeek.has(`${w.weekStart}|${a.id}`)
                                ? " ✳"
                                : w.asteriskByWinner?.[a.id]
                                  ? " *"
                                  : "")
                          )
                          .join(" & ")}{" "}
                        won with {w.points} pts
                        {!anyAsterisk && !anyGolden && !anyComeback
                          ? " · clean win ✨"
                          : ""}
                      </div>
                      {anyGolden && (
                        <div className="small muted">
                          ✳ GOLDEN ASTERISK — that win rode the spoon
                          boost. Glorious. Tainted. Both.
                        </div>
                      )}
                      {anyComeback && (
                        <div className="small muted">
                          👑 THE KING HAS NOT FALLEN — declared dead
                          mid-week, came back and took it anyway.
                        </div>
                      )}
                      {anyAsterisk && (
                        <div className="small muted">
                          * a session counting toward that win was flagged —
                          they won, but did they really win?
                        </div>
                      )}
                    </div>
                    <div style={{ fontSize: 18 }}>🏆</div>
                  </div>
                );
              })
            )}
          </div>

          {/* ——— 7 · Hype chips ——— */}
          <div className="hype-chips">
            <span className="hype-chip">
              💥 Biggest session:{" "}
              {badges.biggestSession ? (
                <>
                  {SPORT_META[badges.biggestSession.sport]?.icon}{" "}
                  {athleteName(athletes, badges.biggestSession.athleteId)} ·{" "}
                  {badges.biggestSession.points} pts
                </>
              ) : (
                "—"
              )}
            </span>
            <span className="hype-chip">
              ⚡ Longest streak:{" "}
              {badges.longestStreak
                ? `${badges.longestStreak.athlete.name} · ${badges.longestStreak.days} days`
                : "—"}
            </span>
            <span className="hype-chip">
              🚀 Comeback:{" "}
              {badges.comeback
                ? `${badges.comeback.athlete.name} · +${badges.comeback.delta} pts`
                : "—"}
            </span>
          </div>
        </>
      )}
      <PagePopularityCard />
      {showRecap && (
        <WeeklyRecap
          recap={recap}
          achievements={recapAchievements}
          onClose={closeRecap}
        />
      )}
    </div>
  );
}
