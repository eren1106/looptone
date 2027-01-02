import {
  KARAOKE_MODELS,
  KARAOKE_VOICES,
  type KaraokeMade,
  type KaraokeVoices,
} from "@looptone/core";
import { useEffect, useState } from "react";
import { getKaraokeMade } from "../api";
import { artistNames, formatBytes } from "../format";
import { inPhoneApp, savesKaraoke } from "../platform";
import {
  clearKaraokeSongs,
  downloadKaraokeModel,
  type Remover,
  removeKaraoke,
  setKaraokeRemover,
  useKaraoke,
} from "../player/karaokeStore";
import { Check } from "./AddToPlaylist";
import { ConfirmDialog } from "./ConfirmDialog";
import { Cover } from "./Cover";
import "./karaoke.css";

const songs = (n: number) => `${n} ${n === 1 ? "song" : "songs"}`;

/** Settings › Karaoke: what removes vocals, and the songs made without them. */
export function KaraokeSettings() {
  const { setup, unsupported, remover } = useKaraoke();
  const problem = setup ? unsupported : "Couldn't reach the Looptone server.";
  // The one chosen takes over from the other once it is here.
  const used = [remover, ...REMOVERS].find((r) => setup?.[r].model.state === "ready");
  return (
    <>
      <section className="settings-row karaoke-removers" aria-labelledby="karaoke-remover-title">
        <h3 id="karaoke-remover-title" className="sound-label">
          Vocal remover
        </h3>
        {problem && <p className="hint">{problem}</p>}
        {setup && inPhoneApp && <Model voices="light" />}
        {setup && !inPhoneApp && (
          <fieldset aria-labelledby="karaoke-remover-title">
            {REMOVERS.map((r) => (
              <Model
                key={r}
                voices={r}
                pick={{ on: r === used, run: () => setKaraokeRemover(r) }}
              />
            ))}
          </fieldset>
        )}
      </section>
      {setup && !inPhoneApp && (
        <div className="settings-row">
          <Model voices="lead" />
        </div>
      )}
      {savesKaraoke && <MadeSongs />}
    </>
  );
}

const REMOVERS: readonly Remover[] = ["all", "light"];

/** What each model is called in the list and in a sentence, its real name, and what it is for. */
const MODELS: Record<KaraokeVoices, { name: string; long: string; model: string; use: string }> = {
  all: {
    name: "Best quality",
    long: "best quality vocal remover",
    model: "MDX-Net HQ 4",
    use: "Takes out more of the singer",
  },
  light: {
    name: "Light",
    long: "light vocal remover",
    model: "Spleeter",
    use: `${inPhoneApp ? "" : "For slower computers. "}You may still hear the singer faintly`,
  },
  lead: {
    name: "Lead singer remover",
    long: "lead singer remover",
    model: "MDX-Net KARA 2",
    use: "Karaoke needs it to keep the backing vocals",
  },
};

/**
 * A model: download it, follow the download, or remove it with every song made with it. With
 * `pick` it is one of a few to choose from, and choosing it downloads it first.
 */
function Model({
  voices,
  pick,
}: {
  voices: KaraokeVoices;
  pick?: { on: boolean; run: () => void };
}) {
  const { setup: each, unsupported, engine } = useKaraoke();
  const setup = each?.[voices];
  const { name, long, model: realName, use } = MODELS[voices];
  const { mb } = KARAOKE_MODELS[voices];
  const [confirming, setConfirming] = useState(false);

  const model = setup?.model;
  const ready = model?.state === "ready";
  const slow = voices === "all" && engine === "processor";
  const about = slow ? `${use}, but slower here without a graphics card` : use;
  const line =
    model?.state === "downloading"
      ? `Downloading… ${model.percent}%`
      : model?.state === "failed"
        ? `Couldn't download it. ${model.reason}`
        : ready
          ? `${about} · ${mb} MB`
          : about;

  const button = (label: string, run: () => void) => (
    <button
      type="button"
      className="ghost-btn done-btn"
      aria-label={`${label}: ${long}`}
      onClick={run}
    >
      {label}
    </button>
  );
  // A browser that can't run it may still remove what another one set up.
  const canDownload = !unsupported && (model?.state === "missing" || model?.state === "failed");
  const text = (
    <span className="track-text">
      {inPhoneApp ? (
        <span className="sound-label">{realName}</span>
      ) : (
        <span className="sound-label">
          {name} <span className="karaoke-real-name">· {realName}</span>
        </span>
      )}
      <span className="hint karaoke-status">{line}</span>
    </span>
  );

  return (
    <div className="karaoke-model">
      {pick ? (
        <button
          type="button"
          className="karaoke-use"
          aria-pressed={pick.on}
          disabled={!!unsupported}
          onClick={pick.run}
        >
          <span className="karaoke-dot" />
          {text}
        </button>
      ) : (
        text
      )}
      {canDownload &&
        button(
          model.state === "failed" ? "Try again" : `Download · ${mb} MB`,
          pick?.run ?? (() => downloadKaraokeModel(voices)),
        )}
      {model?.state === "downloading" && button("Cancel", () => removeKaraoke(voices))}
      {ready && button("Remove", () => setConfirming(true))}
      <ConfirmDialog
        open={confirming}
        title={`Remove the ${long}?`}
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

/** A song may be made more than one way. */
const keyOf = ({ id, voices }: KaraokeMade) => `${voices} ${id}`;

/** The songs made without vocals: tick some to clear them, or clear them all. */
function MadeSongs() {
  const { setup } = useKaraoke();
  const [made, setMade] = useState<KaraokeMade[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);

  // Asked again whenever the count or size changes: a song made, or some cleared.
  const sum = (part: "songs" | "bytes") =>
    setup && KARAOKE_VOICES.reduce((n, voices) => n + setup[voices][part], 0);
  const count = sum("songs");
  const bytes = sum("bytes");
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
          Songs you've turned karaoke on for. Each is saved on this device so it plays without the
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
                  {m.voices === "light" && !inPhoneApp && "Light vocal remover · "}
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
