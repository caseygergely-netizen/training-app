import { useState } from "react";
import { statueTierUrlFor } from "../lib/statues.js";

/**
 * Coronation splash (Casey, Dec 29, 2026): full-screen winner
 * moment on first open in a new season. Tap-to-play so the video
 * gets sound (phones block autoplay with audio). With no video
 * published yet it still works as a statue coronation screen —
 * the mechanism ships before the video exists, and the video URL
 * is swapped in through appState/seasonVideo with no redeploy.
 */
export default function SeasonSplash({ season, videoUrl, onClose }) {
  const [playing, setPlaying] = useState(false);
  const statue = statueTierUrlFor(season.athlete, "win", 4);
  const first = season.athlete.name.split(" ")[0];

  return (
    <div className="season-splash" role="dialog" aria-label={`${season.quarter.label} champion`}>
      {playing && videoUrl ? (
        <video
          className="season-splash-video"
          src={videoUrl}
          autoPlay
          controls
          playsInline
          onEnded={onClose}
        />
      ) : (
        <>
          {statue && <img className="season-splash-img" src={statue} alt="" />}
          <div className="season-splash-shade" />
          <div className="season-splash-txt">
            {videoUrl && (
              <button
                className="season-play"
                onClick={() => setPlaying(true)}
                aria-label="Play the coronation video"
              >
                <span className="season-play-tri" />
              </button>
            )}
            <div className="season-kick">{season.quarter.label} CHAMPION</div>
            <div className="season-big">
              {season.athlete.name.toUpperCase()}
            </div>
            <div className="season-sub">
              {Math.round(season.points).toLocaleString()} points · wins by{" "}
              {Math.round(season.margin).toLocaleString()}
            </div>
            <div className="season-sub" style={{ marginTop: 6 }}>
              {season.season.label} is {season.seasonName}.
            </div>
            <button className="season-enter" onClick={onClose}>
              ENTER {first.toUpperCase()}'S SEASON
            </button>
            {season.preview && (
              <div className="season-sub" style={{ marginTop: 10, opacity: 0.75 }}>
                Preview — only you can see this.
              </div>
            )}
          </div>
        </>
      )}
      {playing && videoUrl && (
        <button className="season-skip" onClick={onClose}>
          Skip ✕
        </button>
      )}
    </div>
  );
}
