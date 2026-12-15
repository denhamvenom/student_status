import { useState } from "react";
import { update as copy } from "../copy";
import { applyUpdate, useUpdateState } from "./register";

/** Offers a waiting new version. The old version keeps running until the person taps Update, so nothing reloads under them. */
export function UpdatePrompt() {
  const state = useUpdateState();
  const [hidden, setHidden] = useState(false);
  const applying = state.status === "applying";
  // The status region is always on the page, so a screen reader announces the bar when it appears inside it.
  return (
    <div role="status">
      {state.status === "none" || hidden ? null : (
        <div className="update-bar">
          <p>{copy.message}</p>
          <div className="actions">
            <button type="button" className="btn" aria-disabled={applying} onClick={() => { if (!applying) applyUpdate(); }}>{applying ? copy.applying : copy.button}</button>
            <button type="button" className="link" onClick={() => setHidden(true)}>{copy.later}</button>
          </div>
        </div>
      )}
    </div>
  );
}
