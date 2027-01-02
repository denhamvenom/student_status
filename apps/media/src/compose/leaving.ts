import type { Location } from "react-router";
import { isSigningOut } from "../session";
import { compose as copy } from "./copy";
import type { Session } from "./session";

// Leaving New post, and the address it has. A new draft gets its own address once it is made, which is not leaving. While the person is on the way to
// another screen that address is left alone: changing it then would bring them back. Plain functions: LeaveGuard.tsx joins them to the router.

type Place = Pick<Location, "pathname" | "search">;
const postIn = ({ search }: Place) => new URLSearchParams(search).get("post");

export type Leaving = ReturnType<typeof createLeaving>;

export function createLeaving(session: Pick<Session, "store" | "unsettled" | "editing" | "flush" | "waitingFiles" | "unsavedWords" | "abandon">) {
  /** Set the moment another screen is asked for, before the router or React says so. */
  let going = false;
  return {
    /** Whether going there has to wait: something would be lost. */
    asks(here: Place, there: Place): boolean {
      const { postId } = session.store.getState();
      going = there.pathname !== here.pathname || ![postIn(here), postId].includes(postIn(there));
      return going && !isSigningOut() && session.unsettled();
    },
    /** Whether closing the page has to be asked about, in the browser's own words. */
    holdsPage: () => !isSigningOut() && session.unsettled(),
    going: () => going,
    /** What the question says: the words that are not saved, the files that are not in the post yet, or both. */
    question(): { title: string; notes: string[] } {
      if (session.store.getState().sending) return { title: copy.leave.sendingTitle, notes: [copy.leave.sendingNote] };
      const usual = session.editing() === "sent" ? { title: copy.leave.sentTitle, notes: [copy.leave.sentNote] } : { title: copy.leave.title, notes: [copy.leave.note] };
      if (!session.waitingFiles()) return usual;
      return session.unsavedWords() ? { title: usual.title, notes: [...usual.notes, copy.leave.filesNote] } : { title: copy.leave.filesTitle, notes: [copy.leave.filesNote] };
    },
    /** The person chose to leave. */
    leave() { session.abandon(); },
    /** The person chose to stay. */
    stay() { going = false; },
    /** What to do while someone waits to leave. Null: wait, or ask. */
    step(): "go" | "save" | null {
      if (!session.unsettled()) return "go";
      return session.editing() !== "sent" && session.store.getState().save.status === "unsaved" ? "save" : null;
    },
    /** The address this post should have now, or null when it has it, or when it should be left alone. */
    address(here: Place): string | null {
      const { postId } = session.store.getState();
      return postId !== null && !going && postIn(here) !== postId ? `/compose?post=${postId}` : null;
    },
  };
}
