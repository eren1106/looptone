import type { Route } from "../route";
import { HomeIcon, Logo, SearchIcon } from "./Icons";

type Props = { route: Route; onNavigate: (route: Route) => void };

export function Sidebar({ route, onNavigate }: Props) {
  const current = (name: Route["name"]) => (route.name === name ? "page" : undefined);
  return (
    <nav className="sidebar panel scroll" aria-label="Main">
      <div className="sidebar-logo">
        <Logo />
      </div>
      <button
        type="button"
        className="nav"
        aria-current={current("home")}
        onClick={() => onNavigate({ name: "home" })}
      >
        <HomeIcon />
        Home
      </button>
      <button
        type="button"
        className="nav"
        aria-current={current("search")}
        aria-keyshortcuts="Control+K"
        onClick={() => onNavigate({ name: "search" })}
      >
        <SearchIcon />
        <span className="grow">Search</span>
        <kbd className="key">Ctrl K</kbd>
      </button>
    </nav>
  );
}
