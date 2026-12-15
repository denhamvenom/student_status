import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { dialogs } from "./copy";

/**
 * A modal on the browser's own <dialog>: Escape closes it, focus stays inside while it is open and returns to the control
 * that opened it. The screen mounts it when open and unmounts it from `onClose`. On phones the sheet variant rises from the bottom.
 * The first control marked data-autofocus gets focus.
 */
export function Dialog({ title, variant = "form", onClose, children }: { title: string; variant?: "form" | "sheet"; onClose: () => void; children: (close: () => void) => ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className={`modal ${variant}`} aria-label={title} onClose={onClose} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="mb">
        <div className="row sb">
          <h2>{title}</h2>
          <button type="button" className="btn iconbtn" onClick={close} aria-label={dialogs.close} title={dialogs.close}><X aria-hidden="true" strokeWidth={1.75} /></button>
        </div>
        {children(close)}
      </div>
    </dialog>
  );
}
