import { KARAOKE_MODEL_MB, type KaraokeMade, type TrackId } from "@looptone/core";
import { useEffect, useState } from "react";
import { getKaraokeMade } from "../api";
import { formatBytes } from "../format";
import {
  clearKaraokeSongs,
  downloadKaraokeModel,
  removeKaraoke,
  useKaraoke,
} from "../player/karaokeStore";
import { Check } from "./AddToPlaylist";
import { ConfirmDialog } from "./ConfirmDialog";
import { Cover } from "./Cover";
import "./karaoke.css";

const songs = (n: number) => `${n} ${n === 1 ? "song" : "songs"}`;

/** Settings › Karaoke: the vocal remover, and the songs made without vocals. */
export function KaraokeSettings() {
  return (
    <>
      <VocalRemover />
      <MadeSongs />
    </>
  );
}

/** The model: download it, follow the download, or remove it with every song. */
function VocalRemover() {
  const { setup, unsupported, engine } = useKaraoke();
  const [confirming, setConfirming] = useState(false);

  const model = setup?.model;
  const line = !setup
    ? "Couldn't reach the Looptone server."
    : model?.state === "downloading"
      ? `Downloading… ${model.percent}%`
      : model?.state === "failed"
        ? `Couldn't download it. ${model.reason}`
        : unsupported
          ? unsupported
          : model?.state === "ready"
            ? `Ready · ${KARAOKE_MODEL_MB} MB · runs on your ${engine === "processor" ? "processor, as there's no graphics card to use" : "graphics card"}`
            : `Not downloaded. Karaoke needs it: ${KARAOKE_MODEL_MB} MB, once.`;

  const button = (label: string, run: () => void) => (
    <button type="button" className="ghost-btn done-btn" onClick={run}>
      {label}
    </button>
  );
  // A browser that can't run it may still remove what another one set up.
  const canDownload = !unsupported && (model?.state === "missing" || model?.state === "failed");

  return (
    <div className="settings-row karaoke-remover">
      <span className="track-text">
        <span className="sound-label">Vocal remover</span>
        <span className="hint karaoke-status">{line}</span>
      </span>
      {setup && (
        <span className="karaoke-buttons">
          {canDownload &&
            button(
              model.state === "failed" ? "Try again" : `Download · ${KARAOKE_MODEL_MB} MB`,
              downloadKaraokeModel,
            )}
          {model?.state === "downloading" && button("Cancel", removeKaraoke)}
          {model?.state === "ready" && button("Remove", () => setConfirming(true))}
        </span>
      )}
      <ConfirmDialog
        open={confirming}
        title="Remove the vocal remover?"
        body={`Deletes the vocal remover${setup?.songs ? ` and ${songs(setup.songs)} made without vocals (${formatBytes(setup.bytes)})` : ""}. You can download it again later.`}
        confirmLabel="Remove"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          removeKaraoke();
        }}
      />
    </div>
  );
}

/** The songs made without vocals: tick some to clear them, or clear them all. */
function MadeSongs() {
  const { setup } = useKaraoke();
  const [made, setMade] = useState<KaraokeMade[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<TrackId>>(new Set());
  const [confirming, setConfirming] = useState(false);

  // Asked again whenever the count or size changes: a song made, or some cleared.
  const count = setup?.songs;
  const bytes = setup?.bytes;
  // biome-ignore lint/correctness/useExhaustiveDependencies: count and bytes say when to ask again.
  useEffect(() => {
    let live = true;
    getKaraokeMade().then(
      (list) => {
        if (!live) return;
        setMade(list);
        // A song cleared or gone is no longer picked.
        setPicked((now) => new Set(list.map((m) => m.id).filter((id) => now.has(id))));
      },
      () => {
        if (live) setMade(null);
      },
    );
    return () => {
      live = false;
    };
  }, [count, bytes]);

  const list = made ?? [];
  const total = list.reduce((n, m) => n + m.bytes, 0);
  const all = list.length > 0 && picked.size === list.length;
  const flip = (id: TrackId) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section className="settings-row karaoke-made" aria-labelledby="karaoke-made-title">
      <div className="track-text">
        <h3 id="karaoke-made-title" className="sound-label">
          Songs without vocals
        </h3>
        <p className="hint">
          Songs you've turned karaoke on for. Each is saved on this computer so it plays without the
          singer straight away next time. Clearing a song frees its space; it's made again the next
          time you turn karaoke on for it.
        </p>
        {list.length > 0 && (
          <p className="hint">
            {songs(list.length)} · {formatBytes(total)}
          </p>
        )}
      </div>

      {made === null ? null : list.length === 0 ? (
        <p className="hint karaoke-empty">
          None yet. Turn karaoke on for a song with the microphone in the player.
        </p>
      ) : (
        <div className="karaoke-list">
          <div className="karaoke-list-bar">
            <label className="karaoke-pick-all">
              <input
                type="checkbox"
                className="sr-only"
                checked={all}
                ref={(box) => {
                  if (box) box.indeterminate = picked.size > 0 && !all;
                }}
                onChange={() => setPicked(all ? new Set() : new Set(list.map((m) => m.id)))}
              />
              {picked.size > 0 && !all ? (
                <span className="check-mixed" aria-hidden="true" />
              ) : (
                <Check on={all} />
              )}
              {picked.size > 0 ? `${picked.size} selected` : "Select all"}
            </label>
            <span className="karaoke-buttons">
              {picked.size > 0 && (
                <button
                  type="button"
                  className="ghost-btn done-btn karaoke-clear-picked"
                  onClick={() => {
                    void clearKaraokeSongs([...picked]);
                    setPicked(new Set());
                  }}
                >
                  Clear {picked.size}
                </button>
              )}
              <button
                type="button"
                className="ghost-btn done-btn"
                onClick={() => setConfirming(true)}
              >
                Clear all
              </button>
            </span>
          </div>
          {list.map((m) => (
            <label key={m.id} className="karaoke-song">
              <input
                type="checkbox"
                className="sr-only"
                checked={picked.has(m.id)}
                onChange={() => flip(m.id)}
              />
              <Check on={picked.has(m.id)} />
              <Cover src={m.track?.artworkUrl ?? ""} seed={m.id} size={40} radius={4} />
              <span className="track-text">
                <span className="karaoke-song-title ellipsis">
                  {m.track?.title ?? "Unknown song"}
                </span>
                <span className="track-artist ellipsis">
                  {m.track ? m.track.artists.map((a) => a.name).join(", ") : m.id}
                </span>
              </span>
              <span className="karaoke-song-size">{formatBytes(m.bytes)}</span>
            </label>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        title="Clear every song without vocals?"
        body={`Deletes ${songs(list.length)} (${formatBytes(total)}). Each is made again the next time you turn karaoke on for it.`}
        confirmLabel="Clear all"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          setPicked(new Set());
          void clearKaraokeSongs();
        }}
      />
    </section>
  );
}
