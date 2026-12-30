import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { BrowserRouter, Routes, Route, Link, Navigate, useNavigate, useLocation } from "react-router-dom";
import Nav from "./components/Nav.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Feed from "./pages/Feed.jsx";
import Benchmarks from "./pages/Benchmarks.jsx";
import CoachesCorner from "./pages/CoachesCorner.jsx";
import AthleteProfile from "./pages/AthleteProfile.jsx";
import Coaches from "./pages/Coaches.jsx";
import Invite from "./pages/Invite.jsx";
import Login from "./pages/Login.jsx";
import FinishSetup from "./pages/FinishSetup.jsx";
import { isConfigured } from "./firebase.js";
import {
  useAuthUser,
  useMyAthlete,
  useAthletes,
  useSessions,
  useSeasonVideo,
  signOutAthlete,
  logPageView,
} from "./lib/firestore.js";
import { seasonState, splashSeenKey } from "./lib/season.js";
import { statueTierUrlFor, glamourUrlFor } from "./lib/statues.js";
import SeasonSplash from "./components/SeasonSplash.jsx";

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

function Header({ season }) {
  const { user, athlete } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  if (!user) return null;
  const champStatue = season
    ? glamourUrlFor(season.athlete) ||
      statueTierUrlFor(season.athlete, "win", 4)
    : null;
  return (
    <header className="topbar">
      <Link to="/" className="brand brand-season">
        {champStatue && (
          <img className="brand-statue" src={champStatue} alt="" />
        )}
        <span className="brand-lines">
          <span className="brand-main">
            FOMO<span>LEAGUE</span>
          </span>
          {season && (
            <span className="brand-season-name">
              {season.season.label} · {season.seasonName}
              {season.preview ? " (preview)" : ""}
            </span>
          )}
        </span>
      </Link>
      <div className="topbar-actions">
        <Link className="chip" to="/invite">
          ✉️ Invite
        </Link>
        <button
          className="chip"
          onClick={() => setMenuOpen((o) => !o)}
          aria-label="Account menu"
        >
          {athlete ? athlete.name.split(" ")[0] : "…"} ▾
        </button>
      </div>
      {menuOpen && (
        <div
          className="card"
          style={{
            position: "absolute",
            top: 52,
            right: 12,
            zIndex: 30,
            minWidth: 190,
            margin: 0,
          }}
        >
          {athlete && (
            <div style={{ marginBottom: 8 }}>
              <Link to={`/athletes/${athlete.id}`} onClick={() => setMenuOpen(false)}>
                👤 My profile
              </Link>
            </div>
          )}
          <div style={{ marginBottom: 8 }}>
            <Link to="/coaches-hub" onClick={() => setMenuOpen(false)}>
              🤖 Coaches — log &amp; contract
            </Link>
          </div>
          <button
            className="chip"
            onClick={() => {
              signOutAthlete();
              setMenuOpen(false);
              navigate("/login");
            }}
          >
            Sign out
          </button>
          <div className="small muted" style={{ marginTop: 10 }}>
            FOMO · Friends Obsessed with Metrics & One-upmanship
          </div>
        </div>
      )}
    </header>
  );
}

/**
 * Page-view counter (Casey, Nov 25, 2026): logs one view per page
 * mount per athlete into /pageViews. Route changes only — a re-render
 * on the same page never double-logs.
 */
const PAGE_NAME_BY_PATH = [
  [/^\/$/, "Dashboard"],
  [/^\/feed$/, "Feed"],
  [/^\/coaches-hub$/, "Coaches hub"],
  [/^\/coaches$/, "Coaches Corner"],
  [/^\/tests$/, "Benchmarks"],
  [/^\/athletes\//, "Profiles"],
  [/^\/invite$/, "Invite"],
];

function PageViewLogger() {
  const { athlete } = useAuth();
  const location = useLocation();
  const lastKeyRef = useRef("");
  useEffect(() => {
    if (!athlete) return;
    const hit = PAGE_NAME_BY_PATH.find(([re]) => re.test(location.pathname));
    if (!hit) return;
    const key = `${athlete.id}:${hit[1]}`;
    if (lastKeyRef.current === key) return;
    lastKeyRef.current = key;
    logPageView(athlete.id, hit[1]).catch(() => {});
  }, [athlete, location.pathname]);
  return null;
}

function RequireAuth({ children }) {
  const { user, athlete, ready, athleteLoading } = useAuth();
  if (!ready || athleteLoading)
    return (
      <div className="page">
        <div className="skel" style={{ height: 120 }} />
      </div>
    );
  if (!user) return <Navigate to="/login" replace />;
  // Signed in but the athlete doc was never written (partial signup):
  // let them finish setup instead of bouncing them to the leaderboard.
  if (!athlete) return <FinishSetup />;
  return children;
}

function AuthProvider({ children }) {
  const { user, ready } = useAuthUser();
  const { athlete, loading: athleteLoading } = useMyAthlete(user?.uid);
  return (
    <AuthCtx.Provider value={{ user, athlete, ready, athleteLoading }}>
      {children}
    </AuthCtx.Provider>
  );
}

/**
 * App shell. First render is gated on the auth state resolving: previously
 * the shell (tab bar, login form, routed page) painted immediately with
 * user=null, then swapped once onAuthStateChanged fired — a signed-in
 * athlete saw a flash of the signed-out landing page / login form on every
 * load (the "landing-page glitch"). Now a clean loading screen shows until
 * we know who's here, and the tab bar only renders for signed-in athletes.
 */
function Shell() {
  const { user, ready, athleteLoading } = useAuth();
  const { athletes } = useAthletes();
  const { sessions } = useSessions();
  const seasonVideo = useSeasonVideo();
  const [splashClosed, setSplashClosed] = useState(false);
  // Season Takeover (Dec 29, 2026): last quarter's champion reigns
  // over this one — accent colour, header statue, season name,
  // coronation splash in the season's first days.
  const season = user ? seasonState(sessions, athletes) : null;
  useEffect(() => {
    const root = document.documentElement;
    if (season) {
      root.style.setProperty("--accent", season.accent);
      root.style.setProperty("--accent-dim", season.accent);
    } else {
      root.style.removeProperty("--accent");
      root.style.removeProperty("--accent-dim");
    }
  }, [season?.accent]);
  const splashSeen = (() => {
    if (!season) return true;
    try {
      return localStorage.getItem(splashSeenKey(season)) === "1";
    } catch {
      return false;
    }
  })();
  const showSplash =
    !!season && season.splashWindow && !splashSeen && !splashClosed;
  const videoUrl =
    season &&
    seasonVideo?.url &&
    seasonVideo.seasonLabel === season.season.label
      ? seasonVideo.url
      : null;
  function closeSplash() {
    try {
      if (season) localStorage.setItem(splashSeenKey(season), "1");
    } catch {
      /* private mode — in-state close still applies */
    }
    setSplashClosed(true);
  }
  if (!ready || (user && athleteLoading)) {
    return (
      <div className="app-shell">
        <div className="page center" style={{ paddingTop: 72 }}>
          <div className="brand" style={{ fontSize: 22 }}>
            FOMO<span>LEAGUE</span>
          </div>
          <div className="skel" style={{ height: 110, marginTop: 24 }} />
          <p className="small muted" style={{ marginTop: 14 }}>
            Loading…
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="app-shell">
      {!isConfigured && (
        <div className="banner">
          ⚠️ Firebase isn't configured yet — paste your config into{" "}
          <code>src/firebase.js</code> (see build-walkthrough.md Part 3),
          then <code>npm run build</code>.
        </div>
      )}
      <Header season={season} />
      {showSplash && (
        <SeasonSplash season={season} videoUrl={videoUrl} onClose={closeSplash} />
      )}
      <PageViewLogger />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<RequireAuth><Dashboard /></RequireAuth>} />
        <Route path="/feed" element={<RequireAuth><Feed /></RequireAuth>} />
        {/* Log + AI Coach merged into one "Coaches" tab (Nov 16, 2026);
            the old paths redirect so existing links keep working. */}
        <Route path="/coaches-hub" element={<RequireAuth><Coaches /></RequireAuth>} />
        <Route path="/log" element={<Navigate to="/coaches-hub" replace />} />
        <Route path="/ai-coach" element={<Navigate to="/coaches-hub" replace />} />
        <Route path="/tests" element={<RequireAuth><Benchmarks /></RequireAuth>} />
        <Route path="/coaches" element={<RequireAuth><CoachesCorner /></RequireAuth>} />
        <Route path="/athletes/:id" element={<RequireAuth><AthleteProfile /></RequireAuth>} />
        <Route path="/invite" element={<RequireAuth><Invite /></RequireAuth>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {user && <Nav />}
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Shell />
      </AuthProvider>
    </BrowserRouter>
  );
}
