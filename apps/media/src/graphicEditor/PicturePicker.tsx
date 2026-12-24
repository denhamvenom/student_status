import { useEffect, useRef, useState } from "react";
import type { Id } from "../../../../convex/_generated/dataModel";
import { compose } from "../compose/copy";
import { dialogs } from "../copy";
import { Dialog } from "../Dialog";
import type { PictureUse } from "../graphics";
import type { DriveChoice } from "../library/choosing";
import { LibraryBrowser } from "../library/LibraryBrowser";
import { ScreenBoundary } from "../ScreenBoundary";
import { graphics as copy } from "./copy";
import { takePicture, wordsFor, type PictureWork } from "./pictures";

/** Chooses one picture from the team library for a layer. It closes when the picture is ready to use. */
export function PicturePicker({ use, work, onTaken, onHide, onClose }: { use: PictureUse; work: PictureWork; onTaken: (assetId: Id<"mediaAssets">) => void; onHide: () => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<DriveChoice[]>([]);
  const [state, setState] = useState<{ status: "idle" } | { status: "adding" } | { status: "failed"; message: string }>({ status: "idle" });
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const adding = state.status === "adding";

  async function take(close: () => void) {
    const file = chosen.at(0);
    if (!file || adding) return;
    const stop = running.current = new AbortController();
    setState({ status: "adding" });
    try {
      const assetId = await takePicture(work, file.driveFileId, use, stop.signal);
      if (stop.signal.aborted) return;
      onTaken(assetId);
      close();
    } catch (error) {
      if (!stop.signal.aborted) setState({ status: "failed", message: wordsFor(work, error, "copy") });
    }
  }

  return (
    <Dialog title={use === "photo" ? copy.pickPhoto : copy.pickCutout} onClose={onClose}>
      {({ close }) => (
        <div className="np-pick">
          {use === "cutout" ? <p className="muted gt-pick-note">{copy.pngOnly} {copy.noCutout} <button type="button" className="np-link" onClick={() => { onHide(); close(); }}>{copy.hideInstead}</button></p> : null}
          <div inert={adding}>
            <ScreenBoundary message={compose.libraryFailed}>
              <LibraryBrowser admin={false} accept={use === "photo" ? "photos" : "cutouts"} max={1} chosen={chosen} onChange={files => { setChosen(files); setState({ status: "idle" }); }} onBlocked={use === "cutout" ? () => setState({ status: "failed", message: copy.pngOnly }) : undefined} />
            </ScreenBoundary>
          </div>
          <div className="np-pick-bar">
            {state.status === "failed" ? <p className="form-error gt-pick-error" role="alert">{state.message}</p> : null}
            <button type="button" className="btn" onClick={close}>{dialogs.cancel}</button>
            <button type="button" className="btn primary" aria-disabled={adding || chosen.length === 0} onClick={() => { void take(close); }}>{adding ? copy.adding : copy.usePicture}</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
