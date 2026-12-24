/** The largest file here is a font of 133 KB, so this is only reached when the connection has stopped. */
const LIMIT_MS = 20_000;

/** One of the app's own files, whole, or an error when it is not there or has not arrived in time. */
export async function download(path: string): Promise<ArrayBuffer> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), LIMIT_MS);
  try {
    const response = await fetch(path, { signal: stop.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}
