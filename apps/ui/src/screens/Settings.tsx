import { type ReactNode, useState } from "react";
import { InfoIcon, RadioIcon, SoundIcon, ThemeIcon } from "../components/Icons";
import { SoundSettings } from "../components/SoundSettings";
import type { Player } from "../player/usePlayer";
import { type SettingsSection, useNavigation } from "../route";
import { loadTheme, saveTheme, type Theme } from "../storage";
import { applyTheme } from "../theme";
import { AboutSettings } from "./AboutSettings";
import "./settings.css";

type Section = { id: SettingsSection; name: string; icon: ReactNode };

const SECTIONS: Section[] = [
  { id: "appearance", name: "Appearance", icon: <ThemeIcon /> },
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
  const shown = section ?? SECTIONS[0]?.id ?? "appearance";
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
          {shown === "appearance" && <AppearanceSettings />}
          {shown === "sound" && <SoundSettings />}
          {shown === "playback" && <PlaybackSettings player={player} />}
          {shown === "about" && <AboutSettings />}
        </div>
      </section>
    </div>
  );
}

const THEMES: { id: Theme; name: string }[] = [
  { id: "dark", name: "Dark" },
  { id: "light", name: "Light" },
  { id: "system", name: "Match system" },
];

function AppearanceSettings() {
  const [theme, setTheme] = useState(loadTheme);
  const pick = (next: Theme) => {
    setTheme(next);
    saveTheme(next);
    applyTheme(next);
  };
  return (
    <section className="sound-section" aria-labelledby="theme-title">
      <h3 id="theme-title" className="sound-label">
        Theme
      </h3>
      <fieldset className="sound-chips" aria-labelledby="theme-title">
        {THEMES.map((t) => (
          <button key={t.id} type="button" aria-pressed={theme === t.id} onClick={() => pick(t.id)}>
            {t.name}
          </button>
        ))}
      </fieldset>
      <p className="hint">Match system follows your device's light or dark setting.</p>
    </section>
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
