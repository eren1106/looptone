import { SearchIcon } from "./Icons";

type Props = { id: string; label: string; value: string; onChange: (value: string) => void };

/** "Find in playlist" and "Find in library": filters what is already on screen. Escape clears. */
export function FindBox({ id, label, value, onChange }: Props) {
  return (
    <div className="find-box">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <SearchIcon size={18} />
      <input
        id={id}
        type="search"
        className="find-input"
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !value) return;
          e.preventDefault();
          onChange("");
        }}
      />
    </div>
  );
}
