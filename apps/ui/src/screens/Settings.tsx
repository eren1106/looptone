import type { ReactNode } from "react";
import { InfoIcon, RadioIcon, SoundIcon } from "../components/Icons";
import { SoundSettings } from "../components/SoundSettings";
import type { Player } from "../player/usePlayer";
import { type SettingsSection, useNavigation } from "../route";
import { AboutSettings } from "./AboutSettings";
import "./settings.css";

type Section = { id: SettingsSection; name: string; icon: ReactNode };

const SECTIONS: Section[] = [
  { id: "sound", name: "Sound", icon: <SoundIcon /> },
  { id: "playback", name: "Playback", icon: <RadioIcon /> },
  { id: "about", name: "About", icon: <InfoIcon /> },
];

/** Matches the phone layout in styles.css: one column, the dock at the bottom. */
const PHONE = "(max-width: 900px)";

type Props = { section: SettingsSection | undefined; player: Player };

/**
 * A list of sections beside the one open. On a phone the list is a screen of its own: a section
 * opens on top of it, and Back returns to the list.
 */
export function SettingsScreen({ section, player }: Props) {
  const navigation = useNavigation();
  const shown = section ?? SECTIONS[0]?.id ?? "sound";
  const name = SECTIONS.find((s) => s.id === shown)?.name;

  const open = (id: SettingsSection) => {
    if (window.matchMedia(PHONE).matches) navigation.open({ name: "settings", section: id });
    else navigation.replace({ name: "settings", section: id });
  };

  return (
    <div className="settings" data-open={section ? "section" : "list"}>
      <nav className="settings-list" aria-label="Settings">
        <h1 className="library-title">Settings</h1>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            className="nav settings-nav"
            aria-current={s.id === shown ? "page" : undefined}
            onClick={() => open(s.id)}
          >
            {s.icon}
            {s.name}
          </button>
        ))}
      </nav>
      <section className="settings-pane" aria-labelledby="settings-section-title">
        <h2 id="settings-section-title" className="settings-title">
          {name}
        </h2>
        <div className="settings-body">
          {shown === "sound" && <SoundSettings />}
          {shown === "playback" && <PlaybackSettings player={player} />}
          {shown === "about" && <AboutSettings />}
        </div>
      </section>
    </div>
  );
}

function PlaybackSettings({ player }: { player: Player }) {
  const autoplay = player.state.queue.autoplay;
  return (
    <button
      type="button"
      className="autoplay-toggle settings-toggle"
      aria-pressed={autoplay}
      onClick={() => player.dispatch({ type: "autoplay", on: !autoplay })}
    >
      <span className="track-text">
        <span className="sound-label">Autoplay</span>
        <span className="hint">Plays similar songs when your queue ends</span>
      </span>
      <span className="switch" />
    </button>
  );
}
