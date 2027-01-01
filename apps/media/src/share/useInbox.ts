import { useCallback, useEffect, useRef, useState } from "react";
import { onStopAll } from "../upload/liveUploads";
import { useNow } from "../useNow";
import { readInbox, type Inbox } from "./inbox";
import { expired } from "./inboxStore";

export type SeenInbox = { status: "reading" } | { status: "failed" } | ({ status: "shown" } & Inbox);

const READING: SeenInbox = { status: "reading" };
/** What was seen last, so the next screen that shows it starts with that and does not move when its own look ends. */
let latest: SeenInbox = READING;
const lists = new Set<() => void>();
onStopAll(() => { latest = READING; for (const empty of lists) empty(); }); // what someone who has left was shown is not for the next person

/** For the next screen: these files have been taken. */
export function forget(ids: readonly number[]): void {
  if (latest.status === "shown") latest = { ...latest, files: latest.files.filter(file => !ids.includes(file.id)) };
}

/** The shared files as they are now: read when the screen opens, each time the page is looked at again, and when an hour ends. Reading takes nothing. */
export function useInbox(): { seen: SeenInbox; read: () => Promise<void> } {
  const [seen, setSeen] = useState(() => latest);
  const turn = useRef(0);
  const now = useNow();

  const read = useCallback(async () => {
    const mine = ++turn.current;
    setSeen(before => (before.status === "failed" ? READING : before)); // storage that does not answer takes a while to fail again
    try {
      const { files, last } = await readInbox();
      if (mine !== turn.current) return;
      // A file that was there already stays the same object, so its picture is not made again.
      const before = latest.status === "shown" ? latest.files : [];
      latest = { status: "shown", last, files: files.map(file => before.find(old => old.id === file.id) ?? file) };
      setSeen(latest);
    } catch {
      if (mine !== turn.current) return;
      latest = READING;
      setSeen({ status: "failed" });
    }
  }, []);

  useEffect(() => {
    const turns = turn;
    const empty = () => { turns.current++; setSeen(READING); };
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
