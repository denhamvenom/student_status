/** The parts of a <dialog> the lifecycle uses, so it can be tested with a stand-in. */
export type DialogLike = {
  open: boolean;
  showModal: () => void;
  close: () => void;
  addEventListener: (type: "close", listener: () => void) => void;
  removeEventListener: (type: "close", listener: () => void) => void;
};

/**
 * Closes the dialog started by us (not by the person) whose `close` event has not arrived yet. The browser fires `close` as a later task,
 * so in development, where React mounts, cleans up and mounts again, the event from the cleanup arrives after the second mount has opened
 * the dialog and attached its listener. It must not be mistaken for the person closing the dialog.
 */
const silentCloses = new WeakMap<object, number>();

/**
 * Opens a modal <dialog> and calls `onClosed` when it is really closed: Escape, the close button, Cancel, Discard or a finished save, all of
 * which end in close(). The returned function undoes the open (for React's cleanup) and never calls `onClosed`.
 */
export function openDialog(dialog: DialogLike, onClosed: () => void): () => void {
  const listener = () => {
    const pending = silentCloses.get(dialog) ?? 0;
    if (pending > 0) { silentCloses.set(dialog, pending - 1); return; }
    onClosed();
  };
  dialog.addEventListener("close", listener);
  if (!dialog.open) dialog.showModal();
  return () => {
    dialog.removeEventListener("close", listener);
    if (!dialog.open) return;
    silentCloses.set(dialog, (silentCloses.get(dialog) ?? 0) + 1);
    dialog.close();
  };
}
