import { type CSSProperties, useEffect, useRef } from "react";
import {
  BANDS,
  MAX_CROSSFADE_S,
  MAX_EQ_DB,
  PRESETS,
  type Preset,
  presetOf,
  type Sleep,
} from "../player/sound";
import { setSleep, setSound, useSleep, useSound } from "../player/soundStore";
import { CloseIcon } from "./Icons";
import "./sound.css";

export const SoundIcon = () => (
  <svg className="ic" viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
    <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
    <circle cx="15" cy="6" r="2" />
    <circle cx="9" cy="12" r="2" />
    <circle cx="17" cy="18" r="2" />
  </svg>
);

const SLEEP_MINUTES = [15, 30, 45, 60];

const bandLabel = (hz: number) => (hz >= 1000 ? `${hz / 1000}k` : String(hz));
const signed = (db: number) => (db > 0 ? `+${db}` : String(db));

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function sleepNote(sleep: Sleep): string {
  if (sleep.kind === "at") return `Fades out and pauses at ${clock(sleep.at)}.`;
  if (sleep.kind === "endOfSong") return "Fades out and pauses when this song ends.";
  return "Fades out over 10 seconds, then pauses.";
}

type Props = { open: boolean; onClose: () => void };

/** Crossfade, volume normalization, the equalizer and the sleep timer. */
export function SoundPanel({ open, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sound = useSound();
  const sleep = useSleep();
  const preset = presetOf(sound.eq);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  const setBand = (band: number, db: number) =>
    setSound({ eq: sound.eq.map((old, i) => (i === band ? db : old)) });

  return (
    <dialog
      ref={dialog}
      className="dialog sound-panel"
      aria-labelledby="sound-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="sound-head">
        <h2 id="sound-title" className="dialog-title">
          Sound
        </h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <section className="sound-section" aria-labelledby="crossfade-title">
        <div className="sound-row">
          <h3 id="crossfade-title" className="sound-label">
            Crossfade
          </h3>
          <span className="sound-value">
            {sound.crossfadeS === 0 ? "Off" : `${sound.crossfadeS} s`}
          </span>
        </div>
        <input
          type="range"
          className="slider"
          aria-labelledby="crossfade-title"
          aria-valuetext={sound.crossfadeS === 0 ? "Off" : `${sound.crossfadeS} seconds`}
          min={0}
          max={MAX_CROSSFADE_S}
          step={1}
          value={sound.crossfadeS}
          style={{ "--fill": `${(sound.crossfadeS / MAX_CROSSFADE_S) * 100}%` } as CSSProperties}
          onChange={(e) => setSound({ crossfadeS: Number(e.target.value) })}
        />
        <p className="hint">
          {sound.crossfadeS === 0
            ? "Songs play back to back with no gap."
            : "Each song fades into the next."}
        </p>
      </section>

      <button
        type="button"
        className="autoplay-toggle sound-toggle"
        aria-pressed={sound.normalize}
        onClick={() => setSound({ normalize: !sound.normalize })}
      >
        <span className="track-text">
          <span className="sound-label">Even out volume</span>
          <span className="hint">Plays every song at a similar loudness</span>
        </span>
        <span className="switch" />
      </button>

      <section className="sound-section" aria-labelledby="eq-title">
        <div className="sound-row">
          <h3 id="eq-title" className="sound-label">
            Equalizer
          </h3>
          <span className="sound-value">{preset ?? "Custom"}</span>
        </div>
        <fieldset className="sound-chips" aria-label="Presets">
          {(Object.keys(PRESETS) as Preset[]).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={preset === name}
              onClick={() => setSound({ eq: PRESETS[name] })}
            >
              {name}
            </button>
          ))}
        </fieldset>
        <div className="eq">
          {BANDS.map((hz, i) => {
            const db = sound.eq[i] ?? 0;
            return (
              <label key={hz} className="eq-band">
                <span className="eq-db">{signed(db)}</span>
                <input
                  type="range"
                  className="eq-slider"
                  aria-label={`${bandLabel(hz)}Hz`}
                  aria-valuetext={`${signed(db)} dB`}
                  min={-MAX_EQ_DB}
                  max={MAX_EQ_DB}
                  step={1}
                  value={db}
                  onChange={(e) => setBand(i, Number(e.target.value))}
                />
                <span className="eq-hz">{bandLabel(hz)}</span>
              </label>
            );
          })}
        </div>
      </section>

      <section className="sound-section" aria-labelledby="sleep-title">
        <h3 id="sleep-title" className="sound-label">
          Sleep timer
        </h3>
        <fieldset className="sound-chips" aria-labelledby="sleep-title">
          <button
            type="button"
            aria-pressed={sleep.kind === "off"}
            onClick={() => setSleep({ kind: "off" })}
          >
            Off
          </button>
          {SLEEP_MINUTES.map((minutes) => (
            <button
              key={minutes}
              type="button"
              aria-pressed={sleep.kind === "at" && sleep.minutes === minutes}
              onClick={() => setSleep({ kind: "at", at: Date.now() + minutes * 60_000, minutes })}
            >
              {minutes === 60 ? "1 hour" : `${minutes} min`}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={sleep.kind === "endOfSong"}
            onClick={() => setSleep({ kind: "endOfSong" })}
          >
            End of song
          </button>
        </fieldset>
        <p className="hint">{sleepNote(sleep)}</p>
      </section>
    </dialog>
  );
}
