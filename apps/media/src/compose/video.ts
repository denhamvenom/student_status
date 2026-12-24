import { useEffect, useState } from "react";
import type { Id } from "../../../../convex/_generated/dataModel";

// The address of a video works for a quarter of an hour. One is asked for when a video is first shown, shared by everything that shows it, and
// asked for again when it no longer works because its time was up.

type AssetId = Id<"mediaAssets">;
type Address = { url: string; expiresAt: number };
export type VideoAddresses = ReturnType<typeof createVideoAddresses>;

/** Room for a clock that is a little off. */
const MARGIN_MS = 30_000;

export function createVideoAddresses(ask: (assetId: AssetId) => Promise<Address>, now: () => number) {
  const asked = new Map<AssetId, { answer: Promise<Address>; expiresAt: number }>();
  const expired = (assetId: AssetId) => { const known = asked.get(assetId); return !known || known.expiresAt - MARGIN_MS <= now(); };
  return {
    expired,
    async url(assetId: AssetId): Promise<string> {
      const known = asked.get(assetId);
      if (known && !expired(assetId)) return (await known.answer).url;
      const entry = { answer: ask(assetId), expiresAt: Infinity };
      asked.set(assetId, entry);
      try {
        const answer = await entry.answer;
        entry.expiresAt = answer.expiresAt;
        return answer.url;
      } catch (error) {
        if (asked.get(assetId) === entry) asked.delete(assetId);
        throw error;
      }
    },
  };
}

type Shown = { status: "loading" } | { status: "ready"; url: string } | { status: "failed" };

/** The address for one video on the screen. `onError` goes on the <video>: an address whose time was up is replaced, anything else is a failure. */
export function useVideo(videos: VideoAddresses, assetId: AssetId): Shown & { onError: () => void; tryAgain: () => void } {
  const [turn, setTurn] = useState(0);
  const [shown, setShown] = useState<Shown>({ status: "loading" });
  useEffect(() => {
    let stale = false;
    videos.url(assetId).then(url => { if (!stale) setShown({ status: "ready", url }); }, () => { if (!stale) setShown({ status: "failed" }); });
    return () => { stale = true; };
  }, [videos, assetId, turn]);
  const again = () => { setShown({ status: "loading" }); setTurn(value => value + 1); };
  return { ...shown, onError: () => { if (videos.expired(assetId)) again(); else setShown({ status: "failed" }); }, tryAgain: again };
}
