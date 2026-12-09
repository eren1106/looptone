import { KARAOKE_MODEL_MB, type KaraokeSetup, karaokeReady, type Track } from "@looptone/core";
import { useEffect, useState } from "react";
import { formatBytes } from "../format";
import {
  clearKaraokeSongs,
  downloadKaraokeModel,
  refreshSetup,
  removeKaraoke,
  useKaraoke,
} from "../player/karaokeStore";
import { setSound, useSound } from "../player/soundStore";
import { ConfirmDialog } from "./ConfirmDialog";
import { KaraokeIcon } from "./Icons";
import { Menu } from "./Menu";
import { ProgressRing } from "./ProgressRing";
import "./karaoke.css";

const INSTALL = 'pip install "audio-separator[gpu]"';

/**
 * The player bar's karaoke button. Once karaoke is set up it turns karaoke on and off, with a ring
 * while the song playing is made. Until then it opens a popover that says what karaoke is and
 * sets it up: nothing is downloaded before the owner asks.
 */
export function KaraokeButton({ track }: { track: Track | null }) {
  const { karaoke } = useSound();
  const { setup, songs } = useKaraoke();

  if (karaokeReady(setup)) {
    const song = karaoke && track ? songs[track.id] : undefined;
    const making = song?.state === "queued" || song?.state === "working";
    const title = !karaoke
      ? "Karaoke"
      : song?.state === "failed"
        ? `Karaoke: couldn't remove the vocals. ${song.reason}`
        : making
          ? "Karaoke: removing the vocals of this song. It plays with them until then."
          : "Karaoke: on";
    return (
      <button
        type="button"
        className="icon-btn karaoke-btn"
        aria-label="Karaoke"
        aria-pressed={karaoke}
        title={title}
        onClick={() => setSound({ karaoke: !karaoke })}
      >
        <KaraokeIcon />
        {making && (
          <ProgressRing
            percent={song.state === "working" ? song.percent : 0}
            waiting={song.state === "queued"}
          />
        )}
      </button>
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
      {(close) => <SetUp setup={setup} close={close} />}
    </Menu>
  );
}

/** The popover's words and actions for each step of the setup. */
function SetUp({ setup, close }: { setup: KaraokeSetup | null; close: () => void }) {
  // Installed since the page loaded, or the download finished elsewhere: ask again on each open.
  useEffect(refreshSetup, []);
  const [copied, setCopied] = useState(false);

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
  } else if (!setup.installed) {
    body = (
      <>
        <p className="hint">
          Plays songs without the singer. It needs audio-separator, a free vocal remover that runs
          on this computer. Install it with:
        </p>
        <code className="karaoke-command">{INSTALL}</code>
        <p className="hint">Without an NVIDIA graphics card, use audio-separator[cpu].</p>
      </>
    );
    actions = (
      <>
        {item(copied ? "Copied" : "Copy command", () => {
          navigator.clipboard.writeText(INSTALL).then(
            () => setCopied(true),
            () => {},
          );
        })}
        {notNow}
      </>
    );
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
        remover, once.
      </p>
    );
    actions = (
      <>
        {item(
          failed ? "Try again" : `Set up · ${KARAOKE_MODEL_MB} MB`,
          () => {
            downloadKaraokeModel();
            // Karaoke starts as soon as the vocal remover is here.
            setSound({ karaoke: true });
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

/** Settings › Sound: karaoke's setup, the space its songs take, and removing it. */
export function KaraokeSetting() {
  const { setup } = useKaraoke();
  const [confirming, setConfirming] = useState(false);

  const model = setup?.model;
  const line = !setup
    ? "Couldn't reach the Looptone server."
    : !setup.installed
      ? `Needs audio-separator, a free vocal remover that runs on this computer. Install it with ${INSTALL}.`
      : model?.state === "downloading"
        ? `Downloading the vocal remover… ${model.percent}%`
        : model?.state === "failed"
          ? `Couldn't download the vocal remover. ${model.reason}`
          : model?.state === "ready"
            ? setup.songs === 0
              ? "Ready. Turn it on with the microphone in the player."
              : `Ready. ${setup.songs} ${setup.songs === 1 ? "song" : "songs"} made, ${formatBytes(setup.bytes)}.`
            : `Downloads a ${KARAOKE_MODEL_MB} MB vocal remover, once.`;

  const button = (label: string, run: () => void) => (
    <button type="button" className="ghost-btn done-btn" onClick={run}>
      {label}
    </button>
  );

  return (
    <div className="settings-row">
      <span className="track-text">
        <span className="sound-label">Karaoke</span>
        <span className="hint">Plays songs without the singer.</span>
        <span className="hint karaoke-status">{line}</span>
      </span>
      {setup?.installed && (
        <span className="karaoke-buttons">
          {(model?.state === "missing" || model?.state === "failed") &&
            button(
              model.state === "failed" ? "Try again" : `Download · ${KARAOKE_MODEL_MB} MB`,
              () => downloadKaraokeModel(),
            )}
          {model?.state === "downloading" && button("Cancel", removeKaraoke)}
          {model?.state === "ready" && setup.songs > 0 && button("Clear songs", clearKaraokeSongs)}
          {model?.state === "ready" && button("Remove", () => setConfirming(true))}
        </span>
      )}
      <ConfirmDialog
        open={confirming}
        title="Remove karaoke?"
        body={`Deletes the vocal remover${setup?.songs ? ` and ${setup.songs} ${setup.songs === 1 ? "song" : "songs"} made without vocals (${formatBytes(setup.bytes)})` : ""}. You can set it up again later.`}
        confirmLabel="Remove"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          setSound({ karaoke: false });
          removeKaraoke();
        }}
      />
    </div>
  );
}
