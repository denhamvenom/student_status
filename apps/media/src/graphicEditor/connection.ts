// Making a graphic needs the connection twice: to load its pictures, and to send it.

/** Calls back with whether there is a connection, now or soon, and after every change. Returns how to stop. */
export type WatchOnline = (onChange: (online: boolean) => void) => () => void;

export class OfflineError extends Error {}

/** Does the work and answers only while there is a connection. What comes after the answer, the upload, is never cut off from here. */
export async function whileOnline<Result>(watch: WatchOnline, signal: AbortSignal, work: (signal: AbortSignal) => Promise<Result>): Promise<Result> {
  const stop = new AbortController(), cancel = () => stop.abort();
  if (signal.aborted) cancel();
  signal.addEventListener("abort", cancel, { once: true });
  let unwatch = () => {};
  /** Rejects when the connection is lost, and answers when there is one if `once` is set. */
  const online = (once: boolean) => new Promise<void>((resolve, reject) => {
    unwatch = watch(now => { if (!now) reject(new OfflineError("offline")); else if (once) resolve(); });
  });
  try {
    const result = await Promise.race([work(stop.signal), online(false) as Promise<never>]);
    unwatch();
    // It may have been lost a moment ago, which is not known yet.
    await online(true);
    return result;
  } finally {
    unwatch();
    cancel();
    signal.removeEventListener("abort", cancel);
  }
}
