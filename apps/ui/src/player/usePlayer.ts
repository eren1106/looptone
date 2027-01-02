import {
  current,
  ended,
  needsAutoplay,
  type RadioFrom,
  SKIP_MS,
  type Track,
  upcoming,
  type VideoId,
  videoIdOf,
} from "@looptone/core";
import { type Dispatch, useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  deleteDislike,
  getRadio,
  getSuggestions,
  prefetch,
  putDislike,
  putPlay,
  youtubeUnreachable,
} from "../api";
import { CHECK_SERVER, inIosApp } from "../platform";
import { loadQueue, loadResume, loadVolume, saveQueue, saveResume, saveVolume } from "../storage";
import { listenToAndroid, showOnAndroid } from "./androidMedia";
import { IosOutput } from "./iosOutput";
import { endKaraoke } from "./karaokeStore";
import {
  finished,
  heard,
  type Listen,
  newListenId,
  resumeFrom,
  seeked,
  startListen,
  toReport,
  withLength,
} from "./listen";
import { Output, type PlayerAudio } from "./output";
import {
  type PlayerAction,
  type PlayerState,
  playerReducer,
  type QueueEntry,
  restorePlayer,
  toSaved,
  waiting,
} from "./player";

/** A button on a message, such as Undo. */
export type ToastAction = { label: string; run: () => void };

export type Notify = (text: string, tone?: "info" | "error", action?: ToastAction) => void;

/** Where a radio starts: a song plays first; an artist or a list of songs leads to similar songs. */
export type RadioSource =
  | { from: "song"; track: Track }
  | { from: RadioFrom; id: string; name: string };

export type Player = {
  state: PlayerState;
  dispatch: Dispatch<PlayerAction>;
  /** Play, pause, seek and volume live here. The reducer owns only the queue. */
  audio: PlayerAudio;
  togglePlay: () => void;
  /**
   * Play the list from `start`, or pause or resume that song when it is the one loaded already.
   * `loop`: the list starts over after its last song.
   */
  play: (tracks: readonly Track[], start: number, loop?: boolean) => void;
  previous: () => void;
  /** "Not for me" on a suggestion in the queue: it leaves the queue and is not suggested again. */
  notForMe: (entry: QueueEntry) => void;
  /** "Not for me" anywhere else. `onUndo` runs when the owner takes it back. */
  dislike: (track: Track, onUndo?: () => void) => void;
  startRadio: (source: RadioSource) => void;
};

/**
 * How often the resume spot is saved on this device while a song plays. The server hears about a
 * listen only when it changes meaning: at 30 s (it counts as a play), and when it stops (pause,
 * skip, end, or the window closing).
 */
const SAVE_RESUME_EVERY_MS = 5000;

/** The second at which the song restored from last time stopped. */
function restoredSecond(track: Track | null): number {
  const resume = loadResume();
  if (!track || resume?.track.id !== track.id) return 0;
  return resumeFrom(resume.positionMs, track.durationMs) / 1000;
}

/** What plays the songs: the page itself, or the app around it on an iPhone. */
function createAudio(startS: number): PlayerAudio {
  if (!inIosApp) return new Output(loadVolume(), startS);
  const app = window.__TAURI_INTERNALS__;
  const invoke = async (command: string, args: object, options?: object) =>
    app?.invoke(command, args, options);
  return new IosOutput(
    loadVolume(),
    startS,
    (message) => invoke("player", { message }),
    ({ body, headers }) => invoke("karaoke_sound", body, { headers }),
  );
}

export function usePlayer(notify: Notify): Player {
  const [state, dispatch] = useReducer(playerReducer, null, () => restorePlayer(loadQueue()));
  const track = current(state.queue);
  const [audio] = useState(() => createAudio(restoredSecond(track)));
  const restored = waiting(state);

  const { queue, suggested } = state;
  useEffect(() => saveQueue(toSaved({ queue, suggested })), [queue, suggested]);

  /** The listen to the current song. A new one starts with every cue to start a song. */
  const listen = useRef<Listen | null>(null);
  const reported = useRef("");
  const savedAt = useRef(0);
  /** Keep the resume spot on this device. Free: no request. */
  const keep = useCallback(() => {
    const now = listen.current;
    const play = now && toReport(now);
    savedAt.current = Date.now();
    if (play)
      saveResume({ track: play.track, playedAt: play.playedAt, positionMs: play.positionMs });
  }, []);
  const report = useCallback(
    (keepalive = false) => {
      keep();
      const now = listen.current;
      const play = now && toReport(now);
      if (!now || !play) return;
      const json = JSON.stringify([now.id, play]);
      if (json === reported.current) return;
      reported.current = json;
      putPlay(now.id, play, keepalive);
    },
    [keep],
  );

  const playAudio = useCallback(() => {
    audio.play().catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "NotAllowedError")
        notify("The browser blocked playback. Press play to start.", "error");
    });
  }, [audio, notify]);

  /** Play what is paused. The song restored from last time is not loaded yet, so it starts. */
  const resume = useCallback(() => {
    if (restored) dispatch({ type: "resume", fromMs: audio.currentTime * 1000 });
    else playAudio();
  }, [audio, restored, playAudio]);

  // The audio element follows the cue, once per cue.
  const applied = useRef(0);
  useEffect(() => {
    const cue = state.cue;
    if (cue.seq === applied.current) return;
    applied.current = cue.seq;
    // The song that was current stopped being current: its listen is final.
    report();
    if (cue.kind === "stop") {
      audio.stop();
      return;
    }
    listen.current = startListen(newListenId(), cue.track, Date.now(), cue.fromMs);
    if (audio.load(cue.track, cue.fromMs)) playAudio();
  }, [audio, state.cue, playAudio, report]);

  // The sound engine loads the next song before the current one ends, to start it with no gap.
  const after = ended(state.queue);
  const nextTrack = after.play === "stop" ? null : current(after.queue);
  useEffect(() => audio.setNext(nextTrack), [audio, nextTrack]);
  useEffect(
    () =>
      audio.connect((back) =>
        dispatch(
          back ? { type: "previous", positionMs: audio.currentTime * 1000 } : { type: "next" },
        ),
      ),
    [audio],
  );

  // Karaoke is on for one song: another song starting turns it off.
  const nowId = current(state.queue)?.id;
  useEffect(() => endKaraoke(nowId), [nowId]);

  useEffect(() => {
    const positionMs = () => audio.currentTime * 1000;
    const lengthMs = () => (Number.isFinite(audio.duration) ? audio.duration * 1000 : 0);
    const update = (change: (l: Listen) => Listen) => {
      if (listen.current) listen.current = change(listen.current);
    };
    const handlers: [string, () => void][] = [
      [
        "ended",
        () => {
          update((l) => finished(l, lengthMs()));
          report();
          // The next song may already play: its time must not count toward this listen.
          listen.current = null;
          dispatch({ type: "ended" });
        },
      ],
      ["playing", () => dispatch({ type: "playing" })],
      [
        "error",
        () => {
          if (audio.track && audio.error) dispatch({ type: "streamFailed", track: audio.track });
        },
      ],
      ["pause", () => report()],
      [
        "seeking",
        () => {
          update((l) => seeked(l, positionMs()));
          keep();
        },
      ],
      [
        "timeupdate",
        () => {
          if (audio.paused || !listen.current) return;
          const before = listen.current.msListened;
          update((l) => heard(withLength(l, lengthMs()), positionMs()));
          // Past 30 s the listen counts as a play: tell the server now, in case nothing follows.
          if (before < SKIP_MS && listen.current.msListened >= SKIP_MS) report();
          else if (Date.now() - savedAt.current >= SAVE_RESUME_EVERY_MS) keep();
        },
      ],
      ["volumechange", () => saveVolume(audio.volume)],
    ];
    const onHide = () => report(true);
    for (const [name, handler] of handlers) audio.addEventListener(name, handler);
    window.addEventListener("pagehide", onHide);
    return () => {
      for (const [name, handler] of handlers) audio.removeEventListener(name, handler);
      window.removeEventListener("pagehide", onHide);
    };
  }, [audio, keep, report]);

  useEffect(() => {
    if (state.error) notify(state.error.text, "error");
  }, [state.error, notify]);

  // Warm up the stream URLs of the next 2 YouTube songs whenever they change, or of the song
  // restored from last time, which is the one to play next.
  const prefetched = useRef("");
  useEffect(() => {
    const soon = restored ? [restored] : upcoming(state.queue, 2);
    const ids = soon.flatMap((t) => videoIdOf(t.id) ?? []);
    const key = ids.join();
    if (key && key !== prefetched.current) prefetch(ids);
    prefetched.current = key;
  }, [state.queue, restored]);

  // Fetch suggestions once per current track when the queue is about to run out. YouTube's
  // "up next" needs a YouTube song to start from, so a local file gets none.
  const seed = needsAutoplay(state.queue) && track ? videoIdOf(track.id) : null;
  const askedFor = useRef<VideoId | null>(null);
  useEffect(() => {
    if (!seed) {
      askedFor.current = null;
      return;
    }
    if (askedFor.current === seed) return;
    askedFor.current = seed;
    getSuggestions(seed).then(
      (suggestions) => dispatch({ type: "suggestions", after: seed, suggestions }),
      // Autoplay is extra. When it fails, the queue ends as it would with autoplay off.
      () => {},
    );
  }, [seed]);

  useMediaSession(audio, track, dispatch, resume);

  const dislike = (song: Track, onUndo?: () => void) => {
    const undo = () =>
      deleteDislike(song.id).then(onUndo, () => notify(`Couldn't undo. ${CHECK_SERVER}`, "error"));
    putDislike(song).then(
      () =>
        notify(`"${song.title}" won't be suggested again`, "info", { label: "Undo", run: undo }),
      () => notify(`Couldn't save that. ${CHECK_SERVER}`, "error"),
    );
  };

  const togglePlay = () => {
    if (!track) return;
    if (audio.error) dispatch({ type: "jumpTo", index: state.queue.position });
    else if (audio.paused) resume();
    else audio.pause();
  };

  return {
    state,
    dispatch,
    audio,
    togglePlay,
    play: (tracks, start, loop = false) => {
      if (track && tracks[start]?.id === track.id) togglePlay();
      else dispatch({ type: "playNow", tracks, start, loop });
    },
    previous: () => dispatch({ type: "previous", positionMs: audio.currentTime * 1000 }),
    notForMe: ({ track, index }) => {
      dispatch({ type: "remove", index });
      dislike(track);
    },
    dislike,
    startRadio: (source) => {
      // A song's radio plays the song at once; autoplay brings the rest, ranked, as it does anyway.
      if (source.from === "song") {
        dispatch({ type: "radio", seed: [source.track], suggestions: [] });
        notify(`Playing a radio from "${source.track.title}"`);
        return;
      }
      getRadio(source.from, source.id).then(
        (suggestions) => {
          if (suggestions.length === 0) {
            notify(`Couldn't find songs for a radio from ${source.name}.`, "error");
            return;
          }
          dispatch({ type: "radio", seed: [], suggestions });
          notify(`Playing a radio from ${source.name}`);
        },
        (e: unknown) =>
          notify(
            youtubeUnreachable(e)
              ? "A radio needs YouTube. Check your internet connection."
              : `Couldn't start the radio. ${CHECK_SERVER}`,
            "error",
          ),
      );
    },
  };
}

/** Media keys, lock screen and system media controls. The iPhone app's player has its own. */
function useMediaSession(
  audio: PlayerAudio,
  track: Track | null,
  dispatch: Dispatch<PlayerAction>,
  resume: () => void,
) {
  useEffect(() => {
    if (inIosApp || !("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = track
      ? new MediaMetadata({
          title: track.title,
          artist: track.artists.map((a) => a.name).join(", "),
          album: track.album?.name ?? "",
          artwork: track.artworkUrl ? [{ src: track.artworkUrl }] : [],
        })
      : null;
  }, [track]);

  useEffect(() => {
    if (inIosApp || !("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", resume],
      ["pause", () => audio.pause()],
      ["previoustrack", () => dispatch({ type: "previous", positionMs: audio.currentTime * 1000 })],
      ["nexttrack", () => dispatch({ type: "next" })],
      [
        "seekto",
        ({ seekTime }) => {
          if (seekTime !== undefined) audio.currentTime = seekTime;
        },
      ],
    ];
    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // This browser does not support the action.
      }
    };
    for (const [action, handler] of actions) setHandler(action, handler);

    const sync = () => {
      session.playbackState = audio.paused ? "paused" : "playing";
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
      session.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate,
        position: Math.min(audio.currentTime, audio.duration),
      });
    };
    const events = ["play", "pause", "durationchange", "seeked", "ratechange"];
    for (const name of events) audio.addEventListener(name, sync);
    return () => {
      for (const [action] of actions) setHandler(action, null);
      for (const name of events) audio.removeEventListener(name, sync);
    };
  }, [audio, dispatch, resume]);

  // The Android app's notification and lock screen, which the Media Session doesn't reach.
  useEffect(() => {
    const show = () => showOnAndroid(track, !audio.paused);
    show();
    audio.addEventListener("play", show);
    audio.addEventListener("pause", show);
    const stop = listenToAndroid((action) => {
      if (action === "play") resume();
      else if (action === "pause") audio.pause();
      else if (action === "next") dispatch({ type: "next" });
      else dispatch({ type: "previous", positionMs: audio.currentTime * 1000 });
    });
    return () => {
      audio.removeEventListener("play", show);
      audio.removeEventListener("pause", show);
      stop();
    };
  }, [audio, track, dispatch, resume]);
}
