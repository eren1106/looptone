import type { ReactNode } from "react";

// Icons from the screen designs. All are decorative: the button around each one carries the label.

function Stroke({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg className="ic" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      {children}
    </svg>
  );
}

function Fill({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
      {children}
    </svg>
  );
}

type Size = { size?: number };

export const HomeIcon = () => (
  <Stroke>
    <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />
  </Stroke>
);

export const SearchIcon = ({ size }: Size) => (
  <Stroke {...(size ? { size } : {})}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </Stroke>
);

export const CloseIcon = () => (
  <Stroke>
    <path d="M6 6l12 12M18 6 6 18" />
  </Stroke>
);

export const BackIcon = () => (
  <Stroke>
    <path d="M15 5l-7 7 7 7" />
  </Stroke>
);

export const LockIcon = () => (
  <Stroke size={16}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Stroke>
);

export const ShuffleIcon = () => (
  <Stroke>
    <path d="M16 4h4v4M4 20 20 4M20 16v4h-4M14.5 14.5 20 20M4 4l5 5" />
  </Stroke>
);

export const RepeatIcon = () => (
  <Stroke>
    <path d="M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4" />
  </Stroke>
);

export const QueueIcon = () => (
  <Stroke>
    <path d="M4 6h16M4 12h16M4 18h10" />
  </Stroke>
);

export const VolumeIcon = ({ muted }: { muted: boolean }) => (
  <Stroke>
    <path d="M11 5 6 9H3v6h3l5 4z" />
    {muted ? (
      <path d="M16 9.5l5 5M21 9.5l-5 5" />
    ) : (
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
    )}
  </Stroke>
);

export const PlayIcon = ({ size = 18 }: Size) => (
  <Fill size={size}>
    <path d="M7 4.5v15l13-7.5z" />
  </Fill>
);

export const PauseIcon = ({ size = 18 }: Size) => (
  <Fill size={size}>
    <rect x="6" y="4.5" width="4" height="15" rx="1" />
    <rect x="14" y="4.5" width="4" height="15" rx="1" />
  </Fill>
);

export const PreviousIcon = () => (
  <Fill>
    <path d="M18 5v14L8 12z" />
    <rect x="5" y="5" width="2.4" height="14" rx="1" />
  </Fill>
);

export const NextIcon = () => (
  <Fill>
    <path d="M6 5v14l10-7z" />
    <rect x="16.6" y="5" width="2.4" height="14" rx="1" />
  </Fill>
);

const HEART =
  "M12 20.5s-7.5-4.6-9.3-9.2C1.6 8.3 3.6 5 6.9 5c2 0 3.3 1 5.1 3 1.8-2 3.1-3 5.1-3 3.3 0 5.3 3.3 4.2 6.3-1.8 4.6-9.3 9.2-9.3 9.2z";

export const HeartIcon = ({ filled = false, size }: { filled?: boolean } & Size) => (
  <Stroke {...(size ? { size } : {})}>
    <path d={HEART} fill={filled ? "currentColor" : "none"} />
  </Stroke>
);

export function Logo() {
  return (
    <span className="logo">
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r="14" fill="#FF4E6B" />
        <rect x="8" y="11" width="3" height="8" rx="1.5" fill="#000" />
        <rect x="12.5" y="7" width="3" height="14" rx="1.5" fill="#000" />
        <rect x="17" y="10" width="3" height="9" rx="1.5" fill="#000" />
      </svg>
      Looptone
    </span>
  );
}
