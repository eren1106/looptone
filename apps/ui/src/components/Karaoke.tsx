import { KARAOKE_MODELS, karaokeVoices, type Track } from "@looptone/core";
import { useEffect } from "react";
import { formatTime } from "../format";
import { inAndroidApp } from "../platform";
import {
  downloadKaraokeModel,
  type KaraokeState,
  readyKaraoke,
  refreshSetup,
  removeKaraoke,
  setKaraokeOn,
  setKaraokeVoices,
  setSinger,
  useKaraoke,
} from "../player/karaokeStore";
import { KaraokeIcon } from "./Icons";
import { Menu } from "./Menu";
import { ProgressRing } from "./ProgressRing";
import { sliderFill } from "./SeekBar";
import { Tooltip } from "./Tooltip";
import "./sound.css";
import "./karaoke.css";

/**
 * The player bar's karaoke button. Once karaoke is set up, a press turns it on for the song playing,
 * and the next opens a popover with the singer's volume and the way to turn it off. Until then it
 * opens a popover that says what karaoke is and sets it up: nothing is downloaded before the owner
 * asks.
 */
export function KaraokeButton({ track }: { track: Track | null }) {
  if (inAndroidApp) return null;
  return <KaraokeControl track={track} />;
}

function KaraokeControl({ track }: { track: Track | null }) {
  const karaoke = useKaraoke();
  const { setup } = karaoke;

  if (karaokeVoices(setup, karaoke.voices)) {
    const on = track !== null && karaoke.on === track.id;
    const starting = on && karaoke.starting && !karaoke.unsupported;
    const [head, text] = tipOf(karaoke, on);
    return (
      <Tooltip
        content={
          <>
            <span className="tooltip-head">{head}</span>
            <span className="tooltip-text">{text}</span>
          </>
        }
      >
        {(describedBy) => (
          <span
            className="karaoke-ready"
            // The mouse is here a moment before it presses: enough to start on the song.
            onPointerEnter={(e) => {
              if (track && e.pointerType === "mouse") readyKaraoke(track);
            }}
          >
            <Menu
              label="Karaoke"
              className="icon-btn karaoke-btn"
              icon={
                <>
                  <KaraokeIcon />
                  {starting && <span className="spinner" aria-hidden="true" />}
                </>
              }
              menuLabel="Karaoke"
              width={260}
              align="end"
              pressed={on}
              describedBy={describedBy}
              onPress={(open) => {
                if (on) open();
                else setKaraokeOn(track);
              }}
            >
              {(close) => <Singer state={karaoke} on={on} close={close} />}
            </Menu>
          </span>
        )}
      </Tooltip>
    );
  }

  const model = setup?.all.model;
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
      {(close) => <SetUp state={karaoke} track={track} close={close} />}
    </Menu>
  );
}

/** What the button's tooltip says: a few words, and a line that explains them. */
function tipOf(state: KaraokeState, on: boolean) {
  const { unsupported, failed, starting, singer } = state;
  if (!on) return ["Karaoke", "Play this song without the singer."];
  if (unsupported) return ["Karaoke", unsupported];
  if (failed) return ["Couldn't remove the vocals", failed];
  if (starting) return ["Removing vocals", leaving(state)];
  const level = singer === 0 ? "The singer is off." : `The singer is at ${percent(singer)}.`;
  return ["Karaoke on", `${level} Click to change it or turn karaoke off.`];
}

/** When the singer leaves. A computer slower than the song needs a head start on it. */
function leaving({ leavesAt }: KaraokeState): string {
  if (leavesAt === undefined) return "The singer fades out in a moment.";
  return leavesAt === null
    ? "This song ends before that's done. Next time it plays without the singer."
    : `The singer fades out at ${formatTime(leavesAt * 1000)}. Next time it's from the start.`;
}

const percent = (level: number) => `${Math.round(level * 100)}%`;

/** The popover while karaoke is on: how loud the singer is, and turning it off. */
function Singer({ state, on, close }: { state: KaraokeState; on: boolean; close: () => void }) {
  const { singer, unsupported, failed, starting } = state;
  const problem = unsupported ?? failed;
  return (
    <div className="karaoke-setup">
      <p className="menu-title">Karaoke</p>
      {/* Another song may start while the popover is open. */}
      {!on ? (
        <p className="hint">Karaoke is off.</p>
      ) : problem ? (
        <p className="hint">Couldn't remove the vocals. {problem}</p>
      ) : (
        <>
          <label className="karaoke-singer">
            <span className="sound-row">
              <span>Singer</span>
              <span className="sound-value">{singer === 0 ? "Off" : percent(singer)}</span>
            </span>
            <input
              type="range"
              className="slider"
              aria-valuetext={singer === 0 ? "Off" : percent(singer)}
              min={0}
              max={100}
              value={Math.round(singer * 100)}
              style={sliderFill(singer)}
              onChange={(e) => setSinger(Number(e.target.value) / 100)}
            />
            {starting && <span className="hint">{leaving(state)}</span>}
          </label>
          <BackingVocals state={state} />
        </>
      )}
      <div className="karaoke-actions">
        <button
          type="button"
          role="menuitem"
          className="menu-item karaoke-action"
          onClick={() => {
            setKaraokeOn(null);
            close();
          }}
        >
          {on ? "Turn off" : "Close"}
        </button>
      </div>
    </div>
  );
}

/** Taking out only the lead singer. A model of its own does that, downloaded when first asked for. */
function BackingVocals({ state: { setup, voices } }: { state: KaraokeState }) {
  const model = setup?.[voices].model;
  const coming = model?.state === "downloading";
  const kept = (coming ? voices : karaokeVoices(setup, voices)) === "lead";
  const line = coming
    ? `Downloading… ${model.percent}%`
    : model?.state === "failed"
      ? `Couldn't download it. ${model.reason}`
      : setup?.lead.model.state === "ready"
        ? "Takes out the lead singer only"
        : `Takes out the lead singer only. Needs a ${KARAOKE_MODELS.lead.mb} MB download, once.`;
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={kept}
      className="autoplay-toggle karaoke-backing"
      onClick={() => setKaraokeVoices(kept ? "all" : "lead")}
    >
      <span className="track-text">
        <span>Keep backing vocals</span>
        <span className="hint">{line}</span>
      </span>
      <span className="switch" />
    </button>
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
  const { unsupported, engine } = state;
  const setup = state.setup?.all;
  const { mb } = KARAOKE_MODELS.all;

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
          removeKaraoke("all");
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
        Plays songs without the singer. Setting it up downloads a {mb} MB vocal remover, once.{" "}
        {engine === "processor"
          ? "There's no graphics card to use here, so it runs on the processor, which is slower."
          : "It runs on this computer's graphics card."}
      </p>
    );
    actions = (
      <>
        {item(
          failed ? "Try again" : `Set up · ${mb} MB`,
          () => {
            downloadKaraokeModel("all");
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
