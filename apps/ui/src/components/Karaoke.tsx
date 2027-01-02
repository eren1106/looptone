import { KARAOKE_MODELS, type Track } from "@looptone/core";
import { type ReactNode, useEffect } from "react";
import { formatTime } from "../format";
import { inPhoneApp } from "../platform";
import {
  downloadKaraokeModel,
  type KaraokeState,
  readyKaraoke,
  refreshSetup,
  removeKaraoke,
  setBackingVocals,
  setKaraokeOn,
  setSinger,
  useKaraoke,
  voicesNow,
} from "../player/karaokeStore";
import { ChevronDownIcon, KaraokeIcon } from "./Icons";
import { Menu } from "./Menu";
import { ProgressRing } from "./ProgressRing";
import { sliderFill } from "./SeekBar";
import { Tooltip } from "./Tooltip";
import "./sound.css";
import "./karaoke.css";

/**
 * Karaoke's split button: a microphone that turns karaoke on and off, and an arrow that opens its
 * options. Until karaoke is set up there is only the microphone, which opens a popover that says
 * what karaoke is and sets it up: nothing is downloaded before the owner asks.
 */
export function KaraokeButton({ track }: { track: Track | null }) {
  const karaoke = useKaraoke();
  const { setup } = karaoke;

  if (voicesNow(karaoke) && !karaoke.unsupported) {
    const on = track !== null && karaoke.on === track.id;
    const [head, text] = tipOf(karaoke, on);
    return (
      <span className="karaoke-split">
        <Tooltip
          content={
            <>
              <span className="tooltip-head">{head}</span>
              <span className="tooltip-text">{text}</span>
            </>
          }
        >
          {(describedBy) => (
            <button
              type="button"
              className="icon-btn karaoke-btn"
              aria-label="Karaoke"
              aria-pressed={on}
              aria-describedby={describedBy}
              disabled={!track}
              // The mouse is here a moment before it presses: enough to start on the song.
              onPointerEnter={(e) => {
                if (track && e.pointerType === "mouse") readyKaraoke(track);
              }}
              onClick={() => setKaraokeOn(on ? null : track)}
            >
              <Named>
                {on && karaoke.starting && <span className="spinner" aria-hidden="true" />}
                {on && karaoke.failed && <span className="badge">!</span>}
              </Named>
            </button>
          )}
        </Tooltip>
        <Tooltip content={<span className="tooltip-head">Karaoke options</span>}>
          {() => (
            <Menu
              label="Karaoke options"
              className="icon-btn karaoke-more"
              icon={<ChevronDownIcon size={16} />}
              menuLabel="Karaoke options"
              width={260}
              align="end"
            >
              {() => <Options state={karaoke} on={on} />}
            </Menu>
          )}
        </Tooltip>
      </span>
    );
  }

  const model = setup?.[karaoke.remover].model;
  return (
    <span className="karaoke-split">
      <Menu
        label={model?.state === "downloading" ? "Karaoke, setting up" : "Karaoke, not set up"}
        className="icon-btn karaoke-btn"
        icon={
          <Named>
            {model?.state === "downloading" && <ProgressRing percent={model.percent} />}
          </Named>
        }
        menuLabel="Karaoke"
        width={300}
        align="end"
      >
        {(close) => <SetUp state={karaoke} track={track} close={close} />}
      </Menu>
    </span>
  );
}

/** The microphone, with how it is going drawn on it, and its name, which phones and tablets show. */
function Named({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="karaoke-mic">
        <KaraokeIcon />
        {children}
      </span>
      <span className="karaoke-name">Karaoke</span>
    </>
  );
}

/** What the microphone's tooltip says: a few words, and a line that explains them. */
function tipOf(state: KaraokeState, on: boolean) {
  const { failed, starting, singer } = state;
  if (!on) return ["Karaoke", "Play this song without the singer."];
  if (failed) return ["Couldn't remove the vocals", failed];
  if (starting) return ["Removing vocals", leaving(state)];
  return ["Karaoke on", `Singer volume: ${loudness(singer)}`];
}

/** When the singer leaves. A computer slower than the song needs a head start on it. */
function leaving({ leavesAt }: KaraokeState): string {
  if (leavesAt === undefined) return "The singer fades out in a moment.";
  return leavesAt === null
    ? "This song ends before that's done. Next time it plays without the singer."
    : `The singer fades out at ${formatTime(leavesAt * 1000)}. Next time it's from the start.`;
}

const loudness = (singer: number) => (singer === 0 ? "Silent" : `${Math.round(singer * 100)}%`);

/** The arrow's popover: how loud the singer is and which voices go, kept for every song. */
function Options({ state, on }: { state: KaraokeState; on: boolean }) {
  const { singer, failed, starting } = state;
  return (
    <div className="karaoke-setup">
      <p className="menu-title">Karaoke options</p>
      {on && failed && <p className="hint">Couldn't remove the vocals. {failed}</p>}
      <label className="karaoke-singer">
        <span className="sound-row">
          <span>Singer volume</span>
          <span className="sound-value">{loudness(singer)}</span>
        </span>
        <input
          type="range"
          className="slider"
          aria-valuetext={loudness(singer)}
          min={0}
          max={100}
          value={Math.round(singer * 100)}
          style={sliderFill(singer)}
          onChange={(e) => setSinger(Number(e.target.value) / 100)}
        />
        {on && starting && <span className="hint">{leaving(state)}</span>}
      </label>
      {!inPhoneApp && <BackingVocals state={state} />}
    </div>
  );
}

/** Taking out only the lead singer. A model of its own does that, downloaded when first asked for. */
function BackingVocals({ state }: { state: KaraokeState }) {
  const model = state.setup?.lead.model;
  const coming = model?.state === "downloading";
  const kept = (coming ? state.voices : voicesNow(state)) === "lead";
  const line = coming
    ? `Downloading… ${model.percent}%`
    : model?.state === "failed"
      ? `Couldn't download it. ${model.reason}`
      : model?.state === "ready"
        ? "Takes out the lead singer only"
        : `Takes out the lead singer only. Needs a ${KARAOKE_MODELS.lead.mb} MB download, once.`;
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={kept}
      className="autoplay-toggle karaoke-backing"
      onClick={() => setBackingVocals(!kept)}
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
  const { unsupported, engine, remover } = state;
  const setup = state.setup?.[remover];
  const { mb } = KARAOKE_MODELS[remover];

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
          removeKaraoke(remover);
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
        Plays songs without the singer. Setting it up downloads a {mb} MB vocal remover, once.
        {remover === "all" &&
          (engine === "processor"
            ? " There's no graphics card to use here, so it runs on the processor, which is slower."
            : " It runs on this computer's graphics card.")}
      </p>
    );
    actions = (
      <>
        {item(
          failed ? "Try again" : `Set up · ${mb} MB`,
          () => {
            downloadKaraokeModel(remover);
            // Karaoke starts as soon as the vocal remover is here.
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
