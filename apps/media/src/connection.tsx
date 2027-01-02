import { useEffect, useState } from "react";
import { useConvex, type ConvexReactClient } from "convex/react";
import { noConnection } from "./copy";

/** The live connection drops and returns by itself all the time. Only a longer gap is worth a word. */
const OFFLINE_AFTER_MS = 4000;

/** Calls back when the connection is lost or returns. Returns how to stop. */
export function watchOnline(convex: ConvexReactClient, onChange: (online: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (online: boolean) => { clearTimeout(timer); timer = undefined; onChange(online); };
  const look = () => {
    if (!navigator.onLine) settle(false);
    else if (convex.connectionState().isWebSocketConnected) settle(true);
    // One countdown for the whole gap: every new attempt to connect calls this again.
    else timer ??= setTimeout(() => settle(false), OFFLINE_AFTER_MS);
  };
  const stop = convex.subscribeToConnectionState(look);
  window.addEventListener("online", look);
  window.addEventListener("offline", look);
  look();
  return () => {
    stop();
    clearTimeout(timer);
    window.removeEventListener("online", look);
    window.removeEventListener("offline", look);
  };
}

export function useOnline(): boolean {
  const convex = useConvex();
  const [online, setOnline] = useState(true);
  useEffect(() => watchOnline(convex, setOnline), [convex]);
  return online;
}

/** Beside something that waits for the server: why, when that is the connection. */
export function NoConnection() {
  return <span className="np-quiet" role="status">{useOnline() ? "" : noConnection}</span>;
}
