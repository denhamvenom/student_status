import { useCallback, useEffect, useRef, useState } from "react";
import { onStopAll } from "../upload/liveUploads";
import { useNow } from "../useNow";
import { readInbox, type Inbox } from "./inbox";
import { expired } from "./inboxStore";

export type SeenInbox = { status: "reading" } | { status: "failed" } | ({ status: "shown" } & Inbox);

const lists = new Set<() => void>();
onStopAll(() => { for (const empty of lists) empty(); }); // what someone who has left was shown is not for the next person

/** The shared files as they are now: read when the screen opens, each time the page is looked at again, and when an hour ends. Reading takes nothing. */
export function useInbox(): { seen: SeenInbox; read: () => Promise<void> } {
  const [seen, setSeen] = useState<SeenInbox>({ status: "reading" });
  const turn = useRef(0);
  const now = useNow();

  const read = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const { files, last } = await readInbox();
      if (mine !== turn.current) return;
      // A file that was there already stays the same object, so its picture is not made again.
      setSeen(before => ({ status: "shown", last, files: files.map(file => (before.status === "shown" && before.files.find(old => old.id === file.id)) || file) }));
    } catch {
      if (mine === turn.current) setSeen({ status: "failed" });
    }
  }, []);

  useEffect(() => {
    const turns = turn;
    const empty = () => { turns.current++; setSeen({ status: "reading" }); };
    const look = () => { if (document.visibilityState !== "hidden") void read(); };
    lists.add(empty);
    document.addEventListener("visibilitychange", look);
    void read();
    return () => {
      turns.current++;
      lists.delete(empty);
      document.removeEventListener("visibilitychange", look);
    };
  }, [read]);

  // `now` moves on in steps, so a file can have arrived after it.
  const over = ({ arrivedAt }: { arrivedAt: number }) => expired(arrivedAt, Math.max(now, arrivedAt));
  const ended = seen.status === "shown" && (seen.files.some(over) || (seen.last !== null && over(seen.last)));
  useEffect(() => { if (ended) void read(); }, [ended, read]);

  return { seen, read };
}
