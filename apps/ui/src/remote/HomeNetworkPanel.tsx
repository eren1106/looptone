import type { HomeNetwork } from "@looptone/core";
import { useEffect, useRef, useState } from "react";
import { getHomeNetwork, putHomeNetwork } from "../api";
import { CloseIcon } from "../components/Icons";
import "./remote.css";

/** While the panel is open the code can change (it works once) and phones come and go. */
const REFRESH_MS = 3000;

const spaced = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

type Props = { open: boolean; onClose: () => void };

/** Turn on access from the home network, and pair a phone: its address and a one-time code. */
export function HomeNetworkPanel({ open, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<HomeNetwork | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const load = () =>
      getHomeNetwork().then(
        (next) => {
          if (!live) return;
          setState(next);
          setFailed(false);
        },
        () => live && setFailed(true),
      );
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [open]);

  const toggle = () => {
    if (!state || saving) return;
    setSaving(true);
    putHomeNetwork(!state.on)
      .then(setState, () => setFailed(true))
      .finally(() => setSaving(false));
  };

  const [url, ...others] = state?.urls ?? [];

  return (
    <dialog
      ref={dialog}
      className="dialog sound-panel home-panel"
      aria-labelledby="home-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="sound-head">
        <h2 id="home-title" className="dialog-title">
          Home network
        </h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>

      <button
        type="button"
        className="autoplay-toggle sound-toggle"
        aria-pressed={state?.on ?? false}
        disabled={!state || saving}
        onClick={toggle}
      >
        <span className="track-text">
          <span className="sound-label">Control Looptone from your phone</span>
          <span className="hint">
            Phones on your Wi-Fi can play, pause and add songs. Off, Looptone stays on this computer
            only.
          </span>
        </span>
        <span className="switch" />
      </button>

      {failed && <p className="home-note">Couldn't reach the Looptone server.</p>}

      {state?.on &&
        (url ? (
          <>
            <ol className="home-steps">
              <li>
                <span className="home-step-label">On your phone, open</span>
                <span className="home-big home-url">{url.replace("http://", "")}</span>
              </li>
              <li>
                <span className="home-step-label">Enter this code</span>
                <span className="home-big home-code">{state.code && spaced(state.code)}</span>
                <span className="hint">Each code pairs one phone, once. Then a new one shows.</span>
              </li>
            </ol>
            <p className="hint">
              Not loading? Check that the phone is on the same Wi-Fi, and that this computer's
              firewall lets Looptone in on private networks.
              {others.length > 0 &&
                ` Or try ${others.map((u) => u.replace("http://", "")).join(" or ")}.`}
            </p>
            <p className="home-devices">
              {state.devices.length > 0
                ? `Connected now: ${state.devices.join(", ")}`
                : "No phones connected yet."}
            </p>
            <p className="hint">Turning this off unpairs every phone.</p>
          </>
        ) : (
          <p className="home-note">
            This computer isn't on a network. Connect it to Wi-Fi to use Looptone from your phone.
          </p>
        ))}
    </dialog>
  );
}
