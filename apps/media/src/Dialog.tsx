import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { dialogs } from "./copy";
import { openDialog } from "./dialogLifecycle";

/** What a dialog's content can do: close for good, ask to close (which checks for unsaved changes), and say whether there are any. */
export type DialogHandle = { close: () => void; attemptClose: () => void; setDirty: (dirty: boolean) => void };

/**
 * A modal on the browser's own <dialog>: Escape closes it, focus stays inside while it is open and returns to the control
 * that opened it. The screen mounts it when open and unmounts it from `onClose`. On phones the sheet variant rises from the bottom.
 * The first control marked data-autofocus gets focus.
 *
 * A sheet closes on a click outside it. A form does not (a stray tap must not lose what was typed), and when it has unsaved changes,
 * Escape, Cancel and the close button ask "Discard changes?" first.
 */
export function Dialog({ title, variant = "form", onClose, children }: { title: string; variant?: "form" | "sheet"; onClose: () => void; children: (handle: DialogHandle) => ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const asking = useRef<HTMLDialogElement>(null);
  const dirty = useRef(false);
  const [confirming, setConfirming] = useState(false);

  // The screen is told when the dialog is really closed, never when React tears it down and sets it up again (development StrictMode).
  const closed = useRef(onClose);
  useEffect(() => { closed.current = onClose; });
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const stop = openDialog(dialog, () => closed.current());
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return stop;
  }, []);

  useEffect(() => {
    const question = asking.current;
    if (confirming && question && !question.open) question.showModal();
  }, [confirming]);

  const close = () => ref.current?.close();
  const attemptClose = () => { if (dirty.current) setConfirming(true); else close(); };
  const handle: DialogHandle = { close, attemptClose, setDirty: value => { dirty.current = value; } };

  // The cancel event of the question inside bubbles up through React, so the handler checks that the event is its own dialog's.
  return (
    <dialog
      ref={ref} className={`modal ${variant}`} aria-label={title}
      onCancel={event => { if (event.target === event.currentTarget && dirty.current) { event.preventDefault(); setConfirming(true); } }}
      onClick={event => { if (variant === "sheet" && event.target === event.currentTarget) close(); }}
    >
      <div className="mb">
        <div className="row sb">
          <h2>{title}</h2>
          <button type="button" className="btn iconbtn" onClick={attemptClose} aria-label={dialogs.close} title={dialogs.close}><X aria-hidden="true" strokeWidth={1.75} /></button>
        </div>
        {children(handle)}
      </div>
      {confirming ? (
        <dialog ref={asking} className="modal ask" aria-label={dialogs.discardTitle} onClose={() => setConfirming(false)}>
          <div className="mb">
            <h2>{dialogs.discardTitle}</h2>
            <div className="row">
              <button type="button" className="btn" data-autofocus onClick={() => asking.current?.close()}>{dialogs.keepEditing}</button>
              <button type="button" className="btn quiet-danger" onClick={() => { dirty.current = false; asking.current?.close(); close(); }}>{dialogs.discard}</button>
            </div>
          </div>
        </dialog>
      ) : null}
    </dialog>
  );
}
