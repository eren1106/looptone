import type { Download, DownloadStatus, Track, TrackId } from "@looptone/core";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { deleteDownload, getDownloads, postDownloads } from "../api";
import type { Notify } from "../player/usePlayer";
import { anyActive, queueLocally } from "./downloadState";

/**
 * How often the list is asked for while a download waits or runs. Short polling instead of a pushed
 * stream: no connection to hold open or to restore after a server restart, nothing extra in the dev
 * proxy, and no requests at all once every download is done.
 */
const POLL_MS = 1000;

const OFFLINE = "Check that the Looptone server is running.";

export type Downloads = {
  /** Every song the user asked to download, the latest request first. */
  list: readonly Download[];
  statusOf: (id: TrackId) => DownloadStatus | null;
  /** Queue songs. Songs already downloaded or on their way are left alone; failed ones try again. */
  download: (tracks: readonly Track[]) => void;
  /** Stop downloads, or delete downloaded files. */
  remove: (tracks: readonly Track[]) => void;
};

const DownloadsContext = createContext<Downloads | null>(null);

export function useDownloads(): Downloads {
  const downloads = useContext(DownloadsContext);
  if (!downloads) throw new Error("useDownloads needs a DownloadsProvider");
  return downloads;
}

const quoted = (tracks: readonly Track[]) =>
  tracks.length === 1 ? `"${tracks[0]?.title}"` : `${tracks.length} songs`;

export function DownloadsProvider({ notify, children }: { notify: Notify; children: ReactNode }) {
  const [list, setList] = useState<readonly Download[]>([]);
  const latest = useRef(list);
  latest.current = list;
  /** Answers arrive out of order: only one to a request newer than the last applied counts. */
  const sent = useRef(0);
  const applied = useRef(0);

  const ask = useCallback((request: () => Promise<Download[]>) => {
    const seq = ++sent.current;
    return request().then((answer) => {
      if (seq <= applied.current) return;
      applied.current = seq;
      setList(answer);
    });
  }, []);
  const refresh = useCallback(() => ask(getDownloads).catch(() => {}), [ask]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const active = anyActive(list);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  const download = useCallback(
    (tracks: readonly Track[]) => {
      if (tracks.length === 0) return;
      applied.current = ++sent.current;
      setList(queueLocally(latest.current, tracks, Date.now()));
      if (tracks.length > 1) notify(`Downloading ${quoted(tracks)}`);
      ask(() => postDownloads({ tracks: [...tracks] })).catch(() => {
        notify(`Couldn't download ${quoted(tracks)}. ${OFFLINE}`, "error");
        refresh();
      });
    },
    [ask, refresh, notify],
  );

  const remove = useCallback(
    (tracks: readonly Track[]) => {
      if (tracks.length === 0) return;
      const ids = new Set<TrackId>(tracks.map((t) => t.id));
      applied.current = ++sent.current;
      setList(latest.current.filter((d) => !ids.has(d.track.id)));
      notify(
        tracks.length === 1
          ? `Removed the download of ${quoted(tracks)}`
          : `Removed ${tracks.length} downloads`,
        "info",
        { label: "Undo", run: () => download(tracks) },
      );
      Promise.all(tracks.map((t) => deleteDownload(t.id))).then(refresh, () => {
        notify(`Couldn't remove the download of ${quoted(tracks)}. ${OFFLINE}`, "error");
        refresh();
      });
    },
    [refresh, notify, download],
  );

  const byId = useMemo(() => new Map(list.map((d) => [d.track.id, d.status])), [list]);
  const value = useMemo(
    () => ({ list, statusOf: (id: TrackId) => byId.get(id) ?? null, download, remove }),
    [list, byId, download, remove],
  );
  return <DownloadsContext.Provider value={value}>{children}</DownloadsContext.Provider>;
}
