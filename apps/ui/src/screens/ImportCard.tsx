import type { ImportPreview, Playlist } from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { linkProblem } from "../api";
import { Cover } from "../components/Cover";
import { CheckedIcon, CheckIcon, InfoIcon, LinkIcon } from "../components/Icons";
import { LinkNote } from "../components/LinkNote";
import { PlaylistCover } from "../components/PlaylistCover";
import { artistNames, formatDuration, formatLength, songCount } from "../format";
import { useLibrary } from "../library/useLibrary";
import type { Notify } from "../player/usePlayer";
import { queries } from "../queries";
import { useNavigation } from "../route";
import { importNotes } from "./importNotes";

const ROWS_SHOWN = 5;
const COVERS = 4;
/** When YouTube gives the playlist no name and the user leaves the field empty. */
const FALLBACK_NAME = "YouTube playlist";

type Props = { listId: string; onCancel: () => void; notify: Notify };

/** A pasted playlist link: read it, show what would be saved, and save it as a new playlist. */
export function ImportCard({ listId, onCancel, notify }: Props) {
  const preview = useQuery(queries.importPreview(listId));
  if (preview.isError && !preview.data)
    return <LinkNote problem={linkProblem(preview.error)} onRetry={() => preview.refetch()} />;
  if (!preview.data)
    return (
      <div className="import-reading" role="status">
        <span className="spinner" aria-hidden="true" />
        <span className="link-note-text">
          <span className="link-note-why">Reading the playlist…</span>
          <span className="muted">
            And swapping music videos for the official audio. 100 songs take about 10 seconds.
          </span>
        </span>
      </div>
    );
  return <ImportReady key={listId} preview={preview.data} onCancel={onCancel} notify={notify} />;
}

type Saving = { status: "idle" } | { status: "saving" } | { status: "saved"; playlist: Playlist };

function ImportReady({
  preview,
  onCancel,
  notify,
}: {
  preview: ImportPreview;
  onCancel: () => void;
  notify: Notify;
}) {
  const library = useLibrary();
  const navigation = useNavigation();
  const [name, setName] = useState(preview.name);
  const [saving, setSaving] = useState<Saving>({ status: "idle" });
  const { tracks } = preview;
  const notes = importNotes(preview);
  const swappedFrom = new Map(preview.swaps.map((s) => [s.to.id, s.from]));
  const covers = [...new Set(tracks.map((t) => t.artworkUrl).filter(Boolean))].slice(0, COVERS);
  const length = formatLength(preview.durationMs);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving.status !== "idle") return;
    setSaving({ status: "saving" });
    const playlist = await library.importPlaylist({
      youtubePlaylistId: preview.youtubePlaylistId,
      name: name.trim() || preview.name || FALLBACK_NAME,
      tracks,
      sourceTracks: preview.sourceTracks,
    });
    if (!playlist) {
      setSaving({ status: "idle" });
      return;
    }
    setSaving({ status: "saved", playlist });
    notify(`Imported ${playlist.name} · ${songCount(playlist.trackIds.length)}`, "info", {
      label: "Open playlist",
      run: () => navigation.open({ name: "playlist", id: playlist.id }),
    });
  };

  return (
    <section className="import" aria-labelledby="import-heading">
      <h2 id="import-heading" className="section-title import-heading">
        <LinkIcon />
        YouTube playlist
      </h2>
      <form className="import-card" onSubmit={save}>
        <div className="import-head">
          <PlaylistCover
            covers={covers}
            songs={tracks.length}
            seed={preview.youtubePlaylistId}
            size={152}
            radius={8}
          />
          <div className="import-meta">
            <label htmlFor="import-name" className="import-label">
              Playlist name
            </label>
            <input
              id="import-name"
              className="import-name"
              type="text"
              autoComplete="off"
              maxLength={200}
              placeholder={preview.name || FALLBACK_NAME}
              value={name}
              readOnly={saving.status !== "idle"}
              onChange={(e) => setName(e.target.value)}
            />
            <span className="muted">
              {songCount(tracks.length)}
              {length && ` · ${length}`}
            </span>
          </div>
        </div>

        {(notes.swapped || notes.skipped || notes.duplicates) && (
          <div className="import-notes">
            {notes.swapped && (
              <span className="import-note">
                <span className="import-note-done">
                  <CheckIcon size={18} />
                </span>
                {notes.swapped}
              </span>
            )}
            {notes.skipped && (
              <span className="import-note muted">
                <InfoIcon size={18} />
                {notes.skipped}
              </span>
            )}
            {notes.duplicates && (
              <span className="import-note muted">
                <InfoIcon size={18} />
                {notes.duplicates}
              </span>
            )}
          </div>
        )}

        <div className="import-list">
          <ol className="import-rows">
            {tracks.slice(0, ROWS_SHOWN).map((track, i) => {
              const from = swappedFrom.get(track.id);
              return (
                <li key={track.id} className="import-row">
                  <span className="track-number">{i + 1}</span>
                  <Cover src={track.artworkUrl} seed={track.id} size={40} radius={4} />
                  <span className="track-text grow">
                    <span className="track-title ellipsis">{track.title}</span>
                    <span className="track-artist ellipsis">{artistNames(track)}</span>
                  </span>
                  <span className="import-swap">
                    {from && (
                      <span className="import-pill" title={`Was the video "${from.title}"`}>
                        Swapped to official audio
                      </span>
                    )}
                  </span>
                  <span className="track-duration">{formatDuration(track.durationMs)}</span>
                </li>
              );
            })}
          </ol>
          {tracks.length > ROWS_SHOWN && (
            <span className="import-more">and {tracks.length - ROWS_SHOWN} more</span>
          )}
        </div>

        {saving.status === "saved" ? (
          <div className="import-actions" role="status">
            <span className="import-done">
              <CheckedIcon />
              Added to your library
            </span>
            <button
              type="button"
              className="white-btn"
              onClick={() => navigation.open({ name: "playlist", id: saving.playlist.id })}
            >
              Open playlist
            </button>
          </div>
        ) : (
          <div className="import-actions">
            <button type="submit" className="pink-btn" disabled={saving.status === "saving"}>
              {saving.status === "saving" ? "Importing…" : "Import as new playlist"}
            </button>
            <button type="button" className="ghost-btn import-cancel" onClick={onCancel}>
              Cancel
            </button>
            <span className="hint">Nothing downloads. Songs stream when you play them.</span>
          </div>
        )}
      </form>
    </section>
  );
}
