import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useConvexConnectionState } from "convex/react";
import { chicagoDateString } from "../../../../shared/chicago-time";
import { keyCommand, takesTyping, useShortcutSetting, type KeyCommand } from "./keys";
import { takeNotice, type Notice } from "./handoff";

// The preview pane needs this much room beside the list.
const PANE = "(min-width:1200px)";
const watchPane = (changed: () => void) => {
  const query = window.matchMedia(PANE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};
export const usePane = () => useSyncExternalStore(watchPane, () => window.matchMedia(PANE).matches);

/**
 * The time the lists are asked about. It holds still while the Central day does, as a new value starts a list again from its first page, and moves
 * when the day changes, so a screen left open overnight does not keep yesterday's day flags.
 */
export function useLoadedAt(now: number): number {
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  if (chicagoDateString(now) !== chicagoDateString(loadedAt)) setLoadedAt(now);
  return loadedAt;
}

/** True once a connection that had been made is gone. Requests made then would wait and go out later, so none are made. */
export function useOffline(): boolean {
  const connection = useConvexConnectionState();
  return connection.hasEverConnected && !connection.isWebSocketConnected;
}

export function useShortcuts(run: (command: KeyCommand) => void) {
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = keyCommand(event, { typing: takesTyping(document.activeElement as HTMLInputElement | null), dialogOpen: document.querySelector("dialog[open]") !== null, off: !useShortcutSetting.getState().on });
      if (!command) return;
      event.preventDefault();
      latest.current(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Shows the notice Review post left behind. It waits one turn, so development's second mount does not take it and lose its timer. */
export function useLeftNotice(show: (notice: Notice) => void) {
  const [first] = useState(() => show);
  useEffect(() => {
    const turn = window.setTimeout(() => {
      const notice = takeNotice();
      if (notice) first(notice);
    }, 0);
    return () => window.clearTimeout(turn);
  }, [first]);
}
