import { useSyncExternalStore } from "react";
import { parseSound, type Sleep, type SoundSettings } from "./sound";

// The sound settings, shared by the Sound panel and the sound engine. They are this device's
// preference, so they live in localStorage. The sleep timer is for tonight only: never stored.

const KEY = "looptone.sound";

function load(): SoundSettings {
  try {
    return parseSound(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return parseSound(null);
  }
}

let sound = load();
let sleep: Sleep = { kind: "off" };
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

export const getSound = (): SoundSettings => sound;
export const getSleep = (): Sleep => sleep;

export function setSound(change: Partial<SoundSettings>): void {
  sound = { ...sound, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(sound));
  } catch {
    // Storage full or blocked: the setting holds until the page reloads.
  }
  emit();
}

export function setSleep(next: Sleep): void {
  sleep = next;
  emit();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useSound = (): SoundSettings => useSyncExternalStore(subscribe, getSound);
export const useSleep = (): Sleep => useSyncExternalStore(subscribe, getSleep);
