import { useRef } from "react";
import { CloseIcon, SearchIcon } from "./Icons";

type Props = { id: string; label: string; value: string; onChange: (value: string) => void };

/** "Find in playlist" and "Find in library": filters what is already on screen. Escape clears. */
export function FindBox({ id, label, value, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="find-box">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <SearchIcon size={18} />
      <input
        ref={input}
        id={id}
        type="search"
        className="find-input"
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !value) return;
          e.preventDefault();
          onChange("");
        }}
      />
      {value && (
        <button
          type="button"
          className="icon-btn find-clear"
          aria-label="Clear"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
