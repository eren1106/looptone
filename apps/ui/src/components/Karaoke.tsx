import { KARAOKE_MODEL_MB, type KaraokeSong, karaokeReady, type Track } from "@looptone/core";
import { useEffect } from "react";
import { inAndroidApp } from "../platform";
import {
  downloadKaraokeModel,
  type KaraokeState,
  refreshSetup,
  removeKaraoke,
  setKaraokeOn,
  useKaraoke,
} from "../player/karaokeStore";
import { KaraokeIcon } from "./Icons";
import { Menu } from "./Menu";
import { ProgressRing } from "./ProgressRing";
import { Tooltip, TooltipProgress } from "./Tooltip";
import "./karaoke.css";

/**
 * The player bar's karaoke button. Once karaoke is set up it turns karaoke on and off, with a ring
 * while the song playing is made. Until then it opens a popover that says what karaoke is and
 * sets it up: nothing is downloaded before the owner asks.
 */
export function KaraokeButton({ track }: { track: Track | null }) {
  if (inAndroidApp) return null;
  return <KaraokeControl track={track} />;
}

function KaraokeControl({ track }: { track: Track | null }) {
  const karaokeState = useKaraoke();
  const { setup, songs, unsupported } = karaokeState;
  const karaoke = track !== null && karaokeState.on === track.id;

  if (karaokeReady(setup)) {
    const song = karaoke && track && !unsupported ? songs[track.id] : undefined;
    const making = song?.state === "queued" || song?.state === "working";
    // Karaoke is on for this song only. Turning it off stops the instrumental being made; turning
    // it on again starts that over.
    const tip = (head: string, text: string, percent?: number) => (
      <>
        <span className="tooltip-head">
          <span>{head}</span>
          {percent !== undefined && <span className="tooltip-percent">{percent}%</span>}
        </span>
        {percent !== undefined && <TooltipProgress percent={percent} />}
        <span className="tooltip-text">{text}</span>
      </>
    );
    const content = !karaoke
      ? tip("Karaoke", "Play this song without the singer.")
      : unsupported
        ? tip("Karaoke", unsupported)
        : song?.state === "failed"
          ? tip("Couldn't remove the vocals", `${song.reason} Click to turn off.`)
          : song?.state === "queued"
            ? tip("Getting ready", "Waiting to remove the vocals. Click to turn off.")
            : song?.state === "working"
              ? tip(
                  "Removing vocals",
                  "Plays with vocals until ready. Click to stop.",
                  song.percent,
                )
              : tip("Karaoke on", "Click to turn off.");
    const toggle = () => setKaraokeOn(karaoke || !track ? null : track);
    return (
      <Tooltip content={content}>
        {(describedBy) => (
          <Menu
            label="Karaoke"
            className="icon-btn karaoke-btn"
            icon={
              <>
                <KaraokeIcon />
                {making && (
                  <ProgressRing
                    percent={song.state === "working" ? song.percent : 0}
                    waiting={song.state === "queued"}
                  />
                )}
              </>
            }
            menuLabel="Karaoke"
            width={280}
            align="end"
            pressed={karaoke}
            describedBy={describedBy}
            // A touch screen has no hover, so a tap while the song is made shows its progress,
            // and turning off is a choice there rather than one stray tap.
            onPress={(open, pointerType) => {
              if (making && pointerType === "touch") open();
              else toggle();
            }}
          >
            {(close) => <Making on={karaoke} song={song} close={close} />}
          </Menu>
        )}
      </Tooltip>
    );
  }

  const model = setup?.model;
  return (
    <Menu
      label={model?.state === "downloading" ? "Karaoke, setting up" : "Karaoke, not set up"}
      className="icon-btn karaoke-btn"
      icon={
        <>
          <KaraokeIcon />
          {model?.state === "downloading" && <ProgressRing percent={model.percent} />}
        </>
      }
      menuLabel="Karaoke"
      width={300}
      align="end"
    >
      {(close) => <SetUp state={karaokeState} track={track} close={close} />}
    </Menu>
  );
}

/** The popover a tap opens on a touch screen while the song is made: its progress, and turning off. */
function Making({
  on,
  song,
  close,
}: {
  on: boolean;
  song: KaraokeSong | undefined;
  close: () => void;
}) {
  const item = (label: string, run: () => void, primary = false) => (
    <button
      type="button"
      role="menuitem"
      className={`menu-item karaoke-action${primary ? " karaoke-primary" : ""}`}
      onClick={run}
    >
      {label}
    </button>
  );

  // The song may finish, fail or change while the popover is open: it shows where things are now.
  let body: React.ReactNode;
  if (!on) body = <p className="hint">Karaoke is off.</p>;
  else if (song?.state === "ready") body = <p className="hint">Vocals removed. Karaoke is on.</p>;
  else if (song?.state === "failed")
    body = <p className="hint">Couldn't remove the vocals. {song.reason}</p>;
  else {
    const percent = song?.state === "working" ? song.percent : 0;
    body = (
      <div>
        <span className="tooltip-head">
          <span>{song?.state === "working" ? "Removing vocals" : "Getting ready"}</span>
          <span className="tooltip-percent">{percent}%</span>
        </span>
        <TooltipProgress percent={percent} />
        <span className="tooltip-text">The song plays with vocals until it's ready.</span>
      </div>
    );
  }

  return (
    <div className="karaoke-setup">
      <p className="menu-title">Karaoke</p>
      {body}
      <div className="karaoke-actions">
        {on &&
          item("Turn off", () => {
            setKaraokeOn(null);
            close();
          })}
        {item(on && song?.state !== "ready" ? "Keep going" : "Close", close, false)}
      </div>
    </div>
  );
}

/** The popover's words and actions for each step of the setup. */
function SetUp({
  state,
  track,
  close,
}: {
  state: KaraokeState;
  track: Track | null;
  close: () => void;
}) {
  // The download may have finished elsewhere: ask again on each open.
  useEffect(refreshSetup, []);
  const { setup, unsupported } = state;

  const item = (label: string, run: () => void, primary = false) => (
    <button
      type="button"
      role="menuitem"
      className={`menu-item karaoke-action${primary ? " karaoke-primary" : ""}`}
      onClick={run}
    >
      {label}
    </button>
  );
  const notNow = item("Not now", close);

  let body: React.ReactNode;
  let actions: React.ReactNode;
  if (!setup) {
    body = <p className="hint">Couldn't reach the Looptone server.</p>;
    actions = notNow;
  } else if (unsupported) {
    body = <p className="hint">Plays songs without the singer. {unsupported}</p>;
    actions = item("Close", close);
  } else if (setup.model.state === "downloading") {
    body = <p className="hint">Downloading the vocal remover… {setup.model.percent}%</p>;
    actions = (
      <>
        {item("Cancel download", () => {
          removeKaraoke();
          close();
        })}
        {item("Close", close)}
      </>
    );
  } else {
    const failed = setup.model.state === "failed" ? setup.model.reason : null;
    body = failed ? (
      <p className="hint">Couldn't download the vocal remover. {failed}</p>
    ) : (
      <p className="hint">
        Plays songs without the singer. Setting it up downloads a {KARAOKE_MODEL_MB} MB vocal
        remover, once. It runs on this computer's graphics card.
      </p>
    );
    actions = (
      <>
        {item(
          failed ? "Try again" : `Set up · ${KARAOKE_MODEL_MB} MB`,
          () => {
            downloadKaraokeModel();
            // Karaoke starts for the song playing as soon as the vocal remover is here.
            if (track) setKaraokeOn(track);
            close();
          },
          true,
        )}
        {notNow}
      </>
    );
  }

  return (
    <div className="karaoke-setup">
      <p className="menu-title">Karaoke</p>
      {body}
      <div className="karaoke-actions">{actions}</div>
    </div>
  );
}
