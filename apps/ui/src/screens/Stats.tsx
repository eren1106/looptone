import {
  type Calendar,
  dayKey,
  fromDayKey,
  type RankedSong,
  type Stats,
  type StatsRange,
} from "@looptone/core";
import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Cover } from "../components/Cover";
import { LoadError, Loading } from "../components/Status";
import { TrackList } from "../components/TrackList";
import type { CurrentSong } from "../player/nowPlaying";
import type { Player } from "../player/usePlayer";
import { queries } from "../queries";
import { type Route, useNavigation } from "../route";
import "../components/sound.css";
import "./stats.css";

type Props = {
  range: StatsRange;
  player: Player;
  nowPlaying: CurrentSong | null;
  onNavigate: (route: Route) => void;
};

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;
const plays = (n: number) => count(n, "play");

const hourName = (h: number) =>
  h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`;

/** How much and what the owner listens to, over a range they pick. */
export function StatsScreen({ range, player, nowPlaying, onNavigate }: Props) {
  const navigation = useNavigation();
  // The last range's numbers stay up while the next one loads, so the page doesn't blink.
  const load = useQuery({ ...queries.stats(range), placeholderData: (previous) => previous });
  const thisYear = new Date().getFullYear();
  const years = [...new Set([thisYear, ...(load.data?.years ?? [])])].sort((a, b) => b - a);
  const ranges: [StatsRange, string][] = [
    ["week", "Last 7 days"],
    ["month", "Last 30 days"],
    ...years.map((y): [StatsRange, string] => [y, String(y)]),
    ["all", "All time"],
  ];
  return (
    <>
      <header className="stats-head">
        <h1 className="library-title">Stats</h1>
        <fieldset className="sound-chips" aria-label="Period">
          {ranges.map(([r, name]) => (
            <button
              key={name}
              type="button"
              aria-pressed={r === range}
              onClick={() => navigation.replace({ name: "stats", range: r })}
            >
              {name}
            </button>
          ))}
        </fieldset>
      </header>
      {load.isPending && <Loading />}
      {load.isError && !load.data && (
        <LoadError what="your stats" error={load.error} onRetry={() => load.refetch()} />
      )}
      {load.data && (
        <StatsBody
          stats={load.data}
          player={player}
          nowPlaying={nowPlaying}
          onNavigate={onNavigate}
        />
      )}
    </>
  );
}

type BodyProps = Omit<Props, "range"> & { stats: Stats };

function StatsBody({ stats, player, nowPlaying, onNavigate }: BodyProps) {
  if (stats.years.length === 0)
    return (
      <div className="status">
        <p className="status-title">Nothing played yet</p>
        <p className="muted">Songs you listen to for 30 seconds or more show up here.</p>
      </div>
    );
  const top = stats.topSongs.map((s) => s.track);
  const repeat = stats.onRepeat.map((s) => s.track);
  const forgotten = stats.forgotten.map((s) => s.track);
  const year = typeof stats.range === "number" ? stats.range : null;
  const numbers: [string, string, string?][] = [
    [stats.minutes.toLocaleString(), "minutes listened"],
    [stats.plays.toLocaleString(), "plays"],
    stats.range === "all"
      ? [stats.songs.toLocaleString(), "different songs"]
      : [stats.newSongs.toLocaleString(), "new songs found"],
    [count(stats.streak.current, "day"), "day streak", `best ${count(stats.streak.best, "day")}`],
  ];
  return (
    <>
      <dl className="stats-numbers">
        {numbers.map(([value, label, note]) => (
          <div key={label} className="stats-number">
            <dt>
              {label}
              {note && <span className="stats-note"> · {note}</span>}
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <section className="section" aria-labelledby="stats-days">
        <h2 id="stats-days" className="section-title">
          {year ? `Every day of ${year}` : "Your last 12 months"}
        </h2>
        <Days
          key={stats.calendar.start}
          calendar={stats.calendar}
          player={player}
          nowPlaying={nowPlaying}
        />
      </section>

      {stats.plays === 0 ? (
        <p className="muted">Nothing played in this period.</p>
      ) : (
        <>
          <section className="section" aria-labelledby="stats-songs">
            <h2 id="stats-songs" className="section-title">
              Top songs
            </h2>
            <TrackList
              tracks={top}
              why={stats.topSongs.map((s) => plays(s.plays))}
              nowPlaying={nowPlaying}
              ranked
              onPlay={(i) => player.play(top, i)}
            />
          </section>

          <section className="section" aria-labelledby="stats-artists">
            <h2 id="stats-artists" className="section-title">
              Top artists
            </h2>
            <ol className="card-grid stats-artists">
              {stats.topArtists.map((artist, i) => (
                <li key={artist.name}>
                  <button
                    type="button"
                    className="card"
                    disabled={!artist.id}
                    onClick={() => onNavigate({ name: "artist", id: artist.id })}
                  >
                    <Cover src={artist.artworkUrl} seed={artist.name} radius="50%" />
                    <span className="track-text">
                      <span className="card-title ellipsis">
                        {i + 1}. {artist.name}
                      </span>
                      <span className="card-sub">{plays(artist.plays)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </section>

          <section className="section" aria-labelledby="stats-hours">
            <h2 id="stats-hours" className="section-title">
              When you listen
            </h2>
            <Hours minutes={stats.byHour} tops={stats.topByHour} />
          </section>
        </>
      )}

      {repeat.length > 0 && (
        <section className="section" aria-labelledby="stats-repeat">
          <div className="section-row">
            <h2 id="stats-repeat" className="section-title">
              On repeat
            </h2>
            <span className="section-note">Last 30 days</span>
          </div>
          <TrackList
            tracks={repeat}
            why={stats.onRepeat.map((s) => plays(s.plays))}
            nowPlaying={nowPlaying}
            onPlay={(i) => player.play(repeat, i)}
          />
        </section>
      )}

      {forgotten.length > 0 && (
        <section className="section" aria-labelledby="stats-forgotten">
          <div className="section-row">
            <h2 id="stats-forgotten" className="section-title">
              Forgotten favourites
            </h2>
            <span className="section-note">Liked, not played in 90 days</span>
          </div>
          <TrackList
            tracks={forgotten}
            why={stats.forgotten.map((s) => `${plays(s.plays)} before`)}
            nowPlaying={nowPlaying}
            onPlay={(i) => player.play(forgotten, i)}
          />
        </section>
      )}
    </>
  );
}

const longDate = (day: string) =>
  fromDayKey(day).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** A small label over a square or bar, on hover and on keyboard focus, as GitHub's heatmap has. */
function useTip() {
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const show = (el: Element, text: string) => {
    const outer = box.current?.getBoundingClientRect();
    if (!outer) return;
    const r = el.getBoundingClientRect();
    // Kept off the edges, where half of it would be cut off.
    const x = Math.min(Math.max(r.left + r.width / 2 - outer.left, 80), outer.width - 80);
    setTip({ text, x, y: r.top - outer.top });
  };
  const view = tip && (
    <span className="stats-tip" aria-hidden="true" style={{ left: tip.x, top: tip.y }}>
      {tip.text}
    </span>
  );
  return { box, show, hide: () => setTip(null), view };
}

/** Moves keyboard focus between squares or bars by arrow key, one Tab stop for the lot. */
function arrowStep(e: KeyboardEvent, steps: Record<string, number>): number | null {
  const by = steps[e.key];
  if (by === undefined) return null;
  e.preventDefault();
  return by;
}

type DaysProps = Omit<BodyProps, "stats" | "onNavigate"> & { calendar: Calendar };

/** The heatmap and, under it, the songs of the day picked on it. */
function Days({ calendar, player, nowPlaying }: DaysProps) {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <>
      <Heatmap calendar={calendar} picked={picked} onPick={setPicked} />
      {picked ? (
        <DayDetails day={picked} player={player} nowPlaying={nowPlaying} />
      ) : (
        <p className="muted stats-hint">Pick a day to see what you played.</p>
      )}
    </>
  );
}

/** Songs a day's list shows until Show more opens it all. */
const DAY_SHORT = 5;

function DayDetails({
  day,
  player,
  nowPlaying,
}: Omit<BodyProps, "stats" | "onNavigate"> & { day: string }) {
  const load = useQuery({ ...queries.statsDay(day), placeholderData: (previous) => previous });
  const data = load.data;
  const songs = data?.songs.map((s) => s.track) ?? [];
  // Which day's list is open in full: picking another day starts it short again.
  const [openDay, setOpenDay] = useState<string | null>(null);
  const open = openDay === day;
  const shown = open ? songs : songs.slice(0, DAY_SHORT);
  return (
    <div className="stats-day">
      <p className="stats-day-head" aria-live="polite">
        <span className="stats-day-date">{longDate(day)}</span>
        {data?.day === day && ` · ${count(data.minutes, "minute")} · ${plays(data.plays)}`}
      </p>
      {load.isPending && <Loading />}
      {load.isError && !data && (
        <LoadError what="this day" error={load.error} onRetry={() => load.refetch()} />
      )}
      {data &&
        (songs.length > 0 ? (
          <>
            <TrackList
              tracks={shown}
              why={data.songs.map((s) => plays(s.plays))}
              nowPlaying={nowPlaying}
              onPlay={(i) => player.play(songs, i)}
            />
            {songs.length > DAY_SHORT && (
              <button
                type="button"
                className="stats-more"
                aria-expanded={open}
                onClick={() => setOpenDay(open ? null : day)}
              >
                {open ? "Show less" : "Show more"}
              </button>
            )}
          </>
        ) : (
          <p className="muted">No song played for 30 seconds or more this day.</p>
        ))}
    </div>
  );
}

/** 0 for no listening, else 1 to 4 by the quarter of listening days it falls in, as GitHub does. */
function levels(minutes: Record<string, number>): (value: number) => number {
  const sorted = Object.values(minutes).sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.floor((sorted.length - 1) * p)] ?? 0;
  const [q1, q2, q3] = [at(0.25), at(0.5), at(0.75)];
  return (v) => (v <= 0 ? 0 : v <= q1 ? 1 : v <= q2 ? 2 : v <= q3 ? 3 : 4);
}

type Day = { key: string; minutes: number; shown: boolean };

/** Up and down move a day, left and right a week. */
const DAY_STEPS: Record<string, number> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
};

type HeatmapProps = {
  calendar: Calendar;
  picked: string | null;
  onPick: (day: string | null) => void;
};

/**
 * A square per day, a column per week from Monday, darker for more listening: a calendar heatmap,
 * as on a GitHub profile. On a narrow screen it scrolls sideways, starting at the latest week.
 */
function Heatmap({ calendar, picked, onPick }: HeatmapProps) {
  const today = dayKey(new Date());
  const level = levels(calendar.minutes);
  const first = fromDayKey(calendar.start);
  first.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const weeks: Day[][] = [];
  const months: { name: string; week: number }[] = [];
  for (const d = first; dayKey(d) <= calendar.end; ) {
    const week: Day[] = [];
    for (let i = 0; i < 7; i++) {
      const key = dayKey(d);
      week.push({
        key,
        minutes: calendar.minutes[key] ?? 0,
        shown: key >= calendar.start && key <= calendar.end && key <= today,
      });
      if (d.getDate() === 1 || (weeks.length === 0 && i === 0))
        months.push({
          name: d.toLocaleDateString(undefined, { month: "short" }),
          week: weeks.length,
        });
      d.setDate(d.getDate() + 1);
    }
    weeks.push(week);
  }
  // A month label needs room: drop one that would sit on top of the next.
  const labels = months.filter(
    (m, i) => (months[i + 1]?.week ?? Number.POSITIVE_INFINITY) - m.week >= 3,
  );
  const days = weeks.flat();
  const lastShown = days.findLast((d) => d.shown)?.key ?? null;
  const [cursor, setCursor] = useState(picked ?? lastShown);

  const listened = Object.keys(calendar.minutes).length;
  const best = Object.entries(calendar.minutes).sort((a, b) => b[1] - a[1])[0];
  const summary = best
    ? `${count(listened, "day")} with listening. Most: ${count(best[1], "minute")} on ${longDate(best[0])}.`
    : "No listening in these days.";
  const label = (day: Day) =>
    `${day.minutes ? count(day.minutes, "minute") : "No listening"} on ${longDate(day.key)}`;

  const tip = useTip();
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroll.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, []);
  const move = (e: KeyboardEvent, i: number) => {
    const by = arrowStep(e, DAY_STEPS);
    const next = by === null ? undefined : days[i + by];
    if (!next?.shown) return;
    setCursor(next.key);
    scroll.current?.querySelector<HTMLElement>(`[data-day="${next.key}"]`)?.focus();
  };

  return (
    <div className="stats-tip-box" ref={tip.box}>
      <div className="heatmap-scroll" ref={scroll}>
        <div className="heatmap" style={{ "--weeks": weeks.length } as CSSProperties}>
          <div className="heatmap-months" aria-hidden="true">
            {labels.map((m) => (
              <span key={`${m.name}-${m.week}`} style={{ gridColumn: m.week + 1 }}>
                {m.name}
              </span>
            ))}
          </div>
          <div className="heatmap-weekdays" aria-hidden="true">
            <span>Mon</span>
            <span />
            <span>Wed</span>
            <span />
            <span>Fri</span>
            <span />
            <span />
          </div>
          <fieldset className="heatmap-days" aria-label={summary}>
            {days.map((day, i) =>
              day.shown ? (
                <button
                  key={day.key}
                  type="button"
                  className="heat"
                  data-day={day.key}
                  data-level={level(day.minutes)}
                  aria-label={label(day)}
                  aria-pressed={day.key === picked}
                  tabIndex={day.key === cursor ? 0 : -1}
                  onClick={() => {
                    setCursor(day.key);
                    onPick(day.key === picked ? null : day.key);
                  }}
                  onKeyDown={(e) => move(e, i)}
                  onPointerEnter={(e) => tip.show(e.currentTarget, label(day))}
                  onPointerLeave={tip.hide}
                  onFocus={(e) => tip.show(e.currentTarget, label(day))}
                  onBlur={tip.hide}
                />
              ) : (
                <span key={day.key} className="heat" />
              ),
            )}
          </fieldset>
        </div>
        <div className="heatmap-key" aria-hidden="true">
          Less
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n} className="heat" data-level={n} />
          ))}
          More
        </div>
      </div>
      {tip.view}
    </div>
  );
}

const HOUR_STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

/** Minutes listened by hour of the day, the busiest hour picked out. Pick a bar for its details. */
function Hours({ minutes, tops }: { minutes: number[]; tops: (RankedSong | null)[] }) {
  const max = Math.max(...minutes);
  const peak = minutes.indexOf(max);
  const [picked, setPicked] = useState<number | null>(null);
  const [cursor, setCursor] = useState(peak);
  const tip = useTip();
  const bars = useRef<HTMLFieldSetElement>(null);
  const label = (h: number) =>
    `${hourName(h)} to ${hourName((h + 1) % 24)}: ${count(minutes[h] ?? 0, "minute")}`;
  const top = picked === null ? null : tops[picked];
  const move = (e: KeyboardEvent, h: number) => {
    const by = arrowStep(e, HOUR_STEPS);
    if (by === null || h + by < 0 || h + by > 23) return;
    setCursor(h + by);
    bars.current?.querySelectorAll<HTMLElement>(".hours-bar")[h + by]?.focus();
  };
  return (
    <div className="hours stats-tip-box" ref={tip.box}>
      <p className="muted" aria-live="polite">
        {picked === null
          ? `You listen most around ${hourName(peak)}.`
          : `${label(picked)}${top ? ` · most played: ${top.track.title}, ${plays(top.plays)}` : ""}`}
      </p>
      <fieldset className="hours-bars" ref={bars} aria-label="Minutes listened by hour">
        {minutes.map((m, h) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: the 24 hours never move
            key={h}
            type="button"
            className="hours-bar"
            data-peak={h === peak || undefined}
            aria-label={label(h)}
            aria-pressed={h === picked}
            tabIndex={h === cursor ? 0 : -1}
            style={{ "--h": `${max ? Math.max(2, (m / max) * 100) : 2}%` } as CSSProperties}
            onClick={() => {
              setCursor(h);
              setPicked(h === picked ? null : h);
            }}
            onKeyDown={(e) => move(e, h)}
            onPointerEnter={(e) => tip.show(e.currentTarget, label(h))}
            onPointerLeave={tip.hide}
            onFocus={(e) => tip.show(e.currentTarget, label(h))}
            onBlur={tip.hide}
          />
        ))}
      </fieldset>
      <div className="hours-axis" aria-hidden="true">
        <span>12am</span>
        <span>6am</span>
        <span>12pm</span>
        <span>6pm</span>
      </div>
      {tip.view}
    </div>
  );
}
