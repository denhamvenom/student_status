import type { ToastTone } from "../Toasts";
import { compose as copy } from "./copy";
import type { PostFile } from "./files";
import type { ComposeIncoming } from "./incoming";
import type { Session } from "./session";

type Say = (message: string, tone?: ToastTone) => void;

/** Takes chosen files into the post and says what did not go in. Gives the first that did. */
export function takeIn(session: Pick<Session, "store">, add: () => number, say: Say): PostFile | undefined {
  const before = new Set(session.store.getState().files.map(file => file.key));
  const left = add();
  const { files, words } = session.store.getState();
  const first = files.find(file => !before.has(file.key));
  if (left > 0) {
    if (first) say(copy.didNotFit[words.type](left));
    else say(copy.noneFit[words.type], "error");
  }
  return first;
}

/** What another screen handed over. The button that was pressed stayed on that screen, so the focus goes to the media here, and the media comes into view, at once: the screen has only just opened. */
export function takeHandedOver(session: Pick<Session, "store" | "receive">, incoming: ComposeIncoming, say: Say): void {
  takeIn(session, () => session.receive(incoming), say);
  const media = document.querySelector('[id="np-media"]');
  media?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  media?.scrollIntoView({ block: "start" });
}
