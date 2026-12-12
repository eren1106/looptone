import { type ReactNode, useState } from "react";
import { InfoIcon, KaraokeIcon, SettingsIcon, SoundIcon } from "../components/Icons";
import { KaraokeSettings } from "../components/KaraokeSettings";
import { SoundSettings } from "../components/SoundSettings";
import { inAndroidApp } from "../platform";
import type { Player } from "../player/usePlayer";
import { type SettingsSection, useNavigation } from "../route";
import { loadTheme, saveTheme, type Theme } from "../storage";
import { applyTheme } from "../theme";
import { AboutSettings } from "./AboutSettings";
import "./settings.css";

type Section = { id: SettingsSection; name: string; icon: ReactNode };

const ALL_SECTIONS: Section[] = [
  { id: "general", name: "General", icon: <SettingsIcon /> },
  { id: "sound", name: "Sound", icon: <SoundIcon /> },
  { id: "karaoke", name: "Karaoke", icon: <KaraokeIcon /> },
  { id: "about", name: "About", icon: <InfoIcon /> },
];
const SECTIONS = ALL_SECTIONS.filter((s) => !(inAndroidApp && s.id === "karaoke"));

/** Matches the phone layout in styles.css: one column, the dock at the bottom. */
const PHONE = "(max-width: 900px)";

type Props = { section: SettingsSection | undefined; player: Player };

/**
 * A list of sections beside the one open. On a phone the list is a screen of its own: a section
 * opens on top of it, and Back returns to the list.
 */
export function SettingsScreen({ section, player }: Props) {
  const navigation = useNavigation();
  const shown = section ?? SECTIONS[0]?.id ?? "general";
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
          {shown === "general" && (
            <>
              <ThemeSetting />
              <AutoplaySetting player={player} />
            </>
          )}
          {shown === "sound" && <SoundSettings />}
          {shown === "karaoke" && <KaraokeSettings />}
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

function ThemeSetting() {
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

function AutoplaySetting({ player }: { player: Player }) {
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
