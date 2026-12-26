import type { PlatformId } from "../platforms";

// Outline marks drawn like the app's own icons (the .ic stroke style), after Tabler's brand set.
const PATHS: Record<PlatformId, string[]> = {
  windows: [
    "M17.8 20l-12-1.5c-1-.1-1.8-.9-1.8-1.9V7.4c0-1 .8-1.8 1.8-1.9l12-1.5c1.2-.1 2.2.8 2.2 1.9v12.2c0 1.2-1.1 2.1-2.2 1.9z",
    "M12 5v14",
    "M4 12h16",
  ],
  mac: [
    "M8.3 7c-3.2 0-4.3 3.2-4.3 5.9C4 16.2 6.1 21 8.3 21c1.2-.1 1.8-.5 3.2-.5s1.6.5 3.2.5 4.3-3.2 4.3-5.4c0 0-2.6-.4-2.7-3.2 0-2.3 2.6-3.2 2.7-3.2-1.1-1.6-3.2-2.1-3.8-2.2-1.5-.1-3 1.1-3.7 1.1S9.5 7 8.3 7z",
    "M12 4a2 2 0 0 0 2-2 2 2 0 0 0-2 2",
  ],
  android: [
    "M4 10v6",
    "M20 10v6",
    "M7 9h10v8a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a5 5 0 0 1 10 0",
    "M8 3l1 2",
    "M16 3l-1 2",
    "M9 18v3",
    "M15 18v3",
  ],
  source: ["M5 7l5 5-5 5", "M12 19h7"],
};

export function PlatformIcon({ id, size = 28 }: { id: PlatformId; size?: number }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      {PATHS[id].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
