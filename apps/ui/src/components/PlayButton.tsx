import { PauseIcon, PlayIcon } from "./Icons";

type Props = { label: string; onClick: () => void; playing?: boolean; disabled?: boolean };

/** The pink play button: the one main action on a card or a page. */
export function PlayButton({ label, onClick, playing = false, disabled = false }: Props) {
  return (
    <button
      type="button"
      className="pink-play"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {playing ? <PauseIcon size={24} /> : <PlayIcon size={24} />}
    </button>
  );
}
