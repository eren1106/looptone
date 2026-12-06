import { createContext, useContext } from "react";
import { RadioIcon } from "../components/Icons";
import type { RadioSource } from "./usePlayer";

type StartRadio = (source: RadioSource) => void;

/** Starts a radio from anywhere in the tree: song rows, artist and playlist headers. */
export const RadioContext = createContext<StartRadio | null>(null);

/** "Start radio" in a menu. Closing the menu first leaves focus where it was. */
export function RadioItem({ source, close }: { source: RadioSource; close: () => void }) {
  const startRadio = useContext(RadioContext);
  if (!startRadio) return null;
  return (
    <button
      type="button"
      role="menuitem"
      className="menu-item"
      onClick={() => {
        close();
        startRadio(source);
      }}
    >
      <RadioIcon size={18} />
      Start radio
    </button>
  );
}
