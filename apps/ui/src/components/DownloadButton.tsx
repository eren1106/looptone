import { isLocalId, type Track } from "@looptone/core";
import { type ReactNode, useState } from "react";
import { revealFile } from "../api";
import { listDownload } from "../library/downloadState";
import { useDownloads } from "../library/useDownloads";
import { inAndroidApp } from "../platform";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  DownloadCircleIcon,
  DownloadedIcon,
  DownloadIcon,
  FolderIcon,
  RetryIcon,
  TrashIcon,
} from "./Icons";
import { Menu } from "./Menu";
import { ProgressRing } from "./ProgressRing";

type Control = {
  /** The accessible name, which says what a press does. */
  label: string;
  /** The short state, for a tooltip. */
  hint: string;
  /** What a menu item says. */
  action: string;
  icon: ReactNode;
  run: () => void;
};

/**
 * What a song's download control shows and does in each state: download it, see it wait, fill up
 * and finish, retry a failure, or remove the download. Local files are on this computer already
 * and get none.
 */
function useDownloadControl(track: Track): (Control & { state: string | undefined }) | null {
  const { statusOf, download, remove } = useDownloads();
  if (isLocalId(track.id)) return null;
  const status = statusOf(track.id);
  const { title } = track;
  const get = (): Control => {
    switch (status?.state) {
      case undefined:
        return {
          label: `Download ${title}`,
          hint: "Download",
          action: "Download",
          icon: <DownloadIcon />,
          run: () => download([track]),
        };
      case "queued":
        return {
          label: `${title} is waiting to download. Cancel the download`,
          hint: "Waiting to download",
          action: "Cancel download",
          icon: <ProgressRing percent={0} waiting />,
          run: () => remove([track]),
        };
      case "downloading":
        return {
          label: `Downloading ${title}, ${status.percent}%. Cancel the download`,
          hint: `Downloading ${status.percent}%`,
          action: `Cancel download (${status.percent}%)`,
          icon: <ProgressRing percent={status.percent} />,
          run: () => remove([track]),
        };
      case "done":
        return {
          label: `${title} is downloaded. Remove the download`,
          hint: "Downloaded",
          action: "Remove download",
          icon: <DownloadedIcon />,
          run: () => remove([track]),
        };
      case "failed":
        return {
          label: `Download ${title} again. It failed: ${status.reason}`,
          hint: `Couldn't download. ${status.reason}`,
          action: "Download again",
          icon: <RetryIcon />,
          run: () => download([track]),
        };
    }
  };
  return { ...get(), state: status?.state };
}

/** Open the file manager at a song's file. For a finished download or a local file. */
function ShowInFolderItem({ track, close }: { track: Track; close: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      className="menu-item menu-pick"
      onClick={() => {
        // A file that went missing has nothing to show; the downloads list catches up later.
        revealFile(track.id).catch(() => {});
        close();
      }}
    >
      <span className="menu-thumb">
        <FolderIcon />
      </span>
      Show in folder
    </button>
  );
}

/**
 * A song's download button, beside it in a list. Once the song is downloaded it opens a menu, so
 * that a click never removes a download by accident and the file can be shown in its folder.
 */
export function DownloadButton({ track }: { track: Track }) {
  const control = useDownloadControl(track);
  if (!control) return null;
  if (control.state === "done")
    return (
      <Menu
        label={`${track.title} is downloaded. ${inAndroidApp ? "Remove it" : "Show it in its folder or remove it"}`}
        className="icon-btn dl-btn dl-done"
        icon={control.icon}
        menuLabel={`${track.title}, downloaded`}
        width={220}
        align="end"
      >
        {(close) => (
          <>
            {!inAndroidApp && <ShowInFolderItem track={track} close={close} />}
            <button
              type="button"
              role="menuitem"
              className="menu-item menu-pick"
              onClick={() => {
                control.run();
                close();
              }}
            >
              <span className="menu-thumb">
                <TrashIcon />
              </span>
              {control.action}
            </button>
          </>
        )}
      </Menu>
    );
  return (
    <button
      type="button"
      className={`icon-btn dl-btn${control.state && control.state !== "done" ? " dl-shown" : ""}`}
      aria-pressed={control.state === "done"}
      aria-label={control.label}
      title={control.hint}
      onClick={control.run}
    >
      {control.icon}
    </button>
  );
}

/**
 * The same control as an item in a song's menu, and "Show in folder" for a song with a file on
 * this computer: a finished download or a local file.
 */
export function DownloadItem({ track, close }: { track: Track; close: () => void }) {
  const control = useDownloadControl(track);
  const onDisk = isLocalId(track.id) || control?.state === "done";
  return (
    <>
      {control && (
        <button
          type="button"
          role="menuitem"
          className="menu-item menu-pick"
          aria-label={control.label}
          onClick={() => {
            control.run();
            close();
          }}
        >
          <span className="menu-thumb">{control.icon}</span>
          {control.action}
        </button>
      )}
      {onDisk && !inAndroidApp && <ShowInFolderItem track={track} close={close} />}
    </>
  );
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
