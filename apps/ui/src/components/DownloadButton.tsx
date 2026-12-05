import { isLocalId, type Track } from "@looptone/core";
import { type ReactNode, useState } from "react";
import { listDownload } from "../library/downloadState";
import { useDownloads } from "../library/useDownloads";
import { ConfirmDialog } from "./ConfirmDialog";
import { DownloadCircleIcon, DownloadedIcon, DownloadIcon, RetryIcon } from "./Icons";

/** A ring that fills as a download goes. Dashed while the song waits for its turn. */
function ProgressRing({ percent, waiting = false }: { percent: number; waiting?: boolean }) {
  const r = 8;
  const length = 2 * Math.PI * r;
  return (
    <svg className="dl-ring" viewBox="0 0 24 24" width={20} height={20} aria-hidden="true">
      <circle className={waiting ? "dl-ring-wait" : "dl-ring-track"} cx="12" cy="12" r={r} />
      {!waiting && (
        <circle
          className="dl-ring-fill"
          cx="12"
          cy="12"
          r={r}
          strokeDasharray={`${(Math.max(4, percent) / 100) * length} ${length}`}
          transform="rotate(-90 12 12)"
        />
      )}
    </svg>
  );
}

/**
 * A song's download control: download it, see it wait, fill up and finish, retry a failure, or
 * remove the download. Local files are on this computer already and get none.
 */
export function DownloadButton({ track }: { track: Track }) {
  const { statusOf, download, remove } = useDownloads();
  if (isLocalId(track.id)) return null;
  const status = statusOf(track.id);
  const { title } = track;
  const button = (label: string, hint: string, icon: ReactNode, onClick: () => void) => (
    <button
      type="button"
      className={`icon-btn dl-btn${status && status.state !== "done" ? " dl-shown" : ""}`}
      aria-pressed={status?.state === "done"}
      aria-label={label}
      title={hint}
      onClick={onClick}
    >
      {icon}
    </button>
  );
  switch (status?.state) {
    case undefined:
      return button(`Download ${title}`, "Download", <DownloadIcon />, () => download([track]));
    case "queued":
      return button(
        `${title} is waiting to download. Cancel the download`,
        "Waiting to download",
        <ProgressRing percent={0} waiting />,
        () => remove([track]),
      );
    case "downloading":
      return button(
        `Downloading ${title}, ${status.percent}%. Cancel the download`,
        `Downloading ${status.percent}%`,
        <ProgressRing percent={status.percent} />,
        () => remove([track]),
      );
    case "done":
      return button(
        `${title} is downloaded. Remove the download`,
        "Downloaded",
        <DownloadedIcon />,
        () => remove([track]),
      );
    case "failed":
      return button(
        `Download ${title} again. It failed: ${status.reason}`,
        `Couldn't download. ${status.reason}`,
        <RetryIcon />,
        () => download([track]),
      );
  }
}

/** A playlist's Download button: downloads every song in it, or removes them all once downloaded. */
export function ListDownloadButton({ tracks, name }: { tracks: readonly Track[]; name: string }) {
  const { statusOf, download, remove } = useDownloads();
  const [confirming, setConfirming] = useState(false);
  const list = listDownload(tracks, statusOf);
  if (list.total === 0) return null;
  const { state, done, total, active } = list;
  const text =
    state === "done"
      ? "Downloaded"
      : state === "active"
        ? `Downloading ${active} ${active === 1 ? "song" : "songs"}`
        : state === "partial"
          ? `Download ${total - done} more`
          : "Download";
  return (
    <>
      <button
        type="button"
        className="list-dl"
        aria-pressed={state === "done"}
        aria-label={state === "done" ? `${name} is downloaded. Remove the downloads` : undefined}
        onClick={() => (state === "done" ? setConfirming(true) : download(list.missing))}
        disabled={state === "active" && list.missing.length === 0}
      >
        {state === "done" ? (
          <DownloadedIcon size={26} />
        ) : state === "active" ? (
          <ProgressRing percent={0} waiting />
        ) : (
          <DownloadCircleIcon size={26} />
        )}
        <span>{text}</span>
      </button>
      <ConfirmDialog
        open={confirming}
        title={`Remove the downloads of "${name}"?`}
        body="The songs stay in the playlist and stream when you play them. You can download them again later."
        confirmLabel="Remove downloads"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove(tracks.filter((t) => statusOf(t.id)?.state === "done"));
        }}
      />
    </>
  );
}
