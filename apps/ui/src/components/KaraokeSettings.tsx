import { KARAOKE_MODELS, type KaraokeMade, type KaraokeVoices } from "@looptone/core";
import { useEffect, useState } from "react";
import { getKaraokeMade } from "../api";
import { artistNames, formatBytes } from "../format";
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

/** Settings › Karaoke: what removes vocals, and the songs made without them. */
export function KaraokeSettings() {
  return (
    <>
      <VocalRemover voices="all" />
      <VocalRemover voices="lead" />
      <MadeSongs />
    </>
  );
}

const REMOVERS: Record<KaraokeVoices, { name: string; use: string }> = {
  all: { name: "Vocal remover", use: "Karaoke needs it" },
  lead: { name: "Lead singer remover", use: "Karaoke needs it to keep the backing vocals" },
};

/** A model: download it, follow the download, or remove it with every song made with it. */
function VocalRemover({ voices }: { voices: KaraokeVoices }) {
  const { setup: each, unsupported, engine } = useKaraoke();
  const setup = each?.[voices];
  const { name, use } = REMOVERS[voices];
  const { mb } = KARAOKE_MODELS[voices];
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
            ? `Ready · ${mb} MB · runs on your ${engine === "processor" ? "processor, as there's no graphics card to use" : "graphics card"}`
            : `Not downloaded. ${use}: ${mb} MB, once.`;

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
        <span className="sound-label">{name}</span>
        <span className="hint karaoke-status">{line}</span>
      </span>
      {setup && (
        <span className="karaoke-buttons">
          {canDownload &&
            button(model.state === "failed" ? "Try again" : `Download · ${mb} MB`, () =>
              downloadKaraokeModel(voices),
            )}
          {model?.state === "downloading" && button("Cancel", () => removeKaraoke(voices))}
          {model?.state === "ready" && button("Remove", () => setConfirming(true))}
        </span>
      )}
      <ConfirmDialog
        open={confirming}
        title={`Remove the ${name.toLowerCase()}?`}
        body={`Deletes it${setup?.songs ? ` and the ${songs(setup.songs)} made with it (${formatBytes(setup.bytes)})` : ""}. You can download it again later.`}
        confirmLabel="Remove"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          removeKaraoke(voices);
        }}
      />
    </div>
  );
}

/** A song may be made both ways. */
const keyOf = ({ id, voices }: KaraokeMade) => `${voices} ${id}`;

/** The songs made without vocals: tick some to clear them, or clear them all. */
function MadeSongs() {
  const { setup } = useKaraoke();
  const [made, setMade] = useState<KaraokeMade[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);

  // Asked again whenever the count or size changes: a song made, or some cleared.
  const count = setup && setup.all.songs + setup.lead.songs;
  const bytes = setup && setup.all.bytes + setup.lead.bytes;
  // biome-ignore lint/correctness/useExhaustiveDependencies: count and bytes say when to ask again.
  useEffect(() => {
    let live = true;
    getKaraokeMade().then(
      (list) => {
        if (!live) return;
        setMade(list);
        // A song cleared or gone is no longer picked.
        setPicked((now) => new Set(list.map(keyOf).filter((key) => now.has(key))));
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
  const flip = (key: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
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
                onChange={() => setPicked(all ? new Set() : new Set(list.map(keyOf)))}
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
                    void clearKaraokeSongs(list.filter((m) => picked.has(keyOf(m))));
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
            <label key={keyOf(m)} className="karaoke-song">
              <input
                type="checkbox"
                className="sr-only"
                checked={picked.has(keyOf(m))}
                onChange={() => flip(keyOf(m))}
              />
              <Check on={picked.has(keyOf(m))} />
              <Cover src={m.track?.artworkUrl ?? ""} seed={m.id} size={40} radius={4} />
              <span className="track-text">
                <span className="karaoke-song-title ellipsis">
                  {m.track?.title ?? "Unknown song"}
                </span>
                <span className="track-artist ellipsis">
                  {m.voices === "lead" && "With backing vocals · "}
                  {m.track ? artistNames(m.track) : m.id}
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
