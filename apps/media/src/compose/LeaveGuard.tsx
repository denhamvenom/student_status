import { useEffect, useState } from "react";
import { useBlocker, useLocation } from "react-router";
import { useStore } from "zustand";
import { Dialog } from "../Dialog";
import { compose as copy } from "./copy";
import type { Leaving } from "./leaving";
import type { Session } from "./session";

// Going to another screen with something unsaved. A draft is saved first and then the person goes on, usually without noticing. When that takes long
// or fails, and for a sent post, which is only saved by sending it again, they are asked.

const ASK_AFTER_MS = 1500;

/** `onAddress` shows the address of a draft that was just made. */
export function LeaveGuard({ session, leaving, onAddress }: { session: Session; leaving: Leaving; onAddress: (address: string) => void }) {
  const state = useStore(session.store);
  const location = useLocation();
  const blocker = useBlocker(({ currentLocation, nextLocation }) => leaving.asks(currentLocation, nextLocation));
  const blocked = blocker.state === "blocked";
  const sent = session.editing() === "sent";
  const [slow, setSlow] = useState(false);
  const { status } = state.save;
  // A send that is on its way usually ends before anyone has to be asked.
  const asking = blocked && (slow || (!state.sending && sent) || status === "failed" || status === "offline" || status === "conflict");

  useEffect(() => {
    if (!blocked) return;
    const step = leaving.step();
    if (step === "go") blocker.proceed();
    else if (step === "save") void session.flush();
  }, [blocked, blocker, leaving, session, state]);

  // Also looked at again when the person chooses to stay.
  useEffect(() => {
    const address = blocked ? null : leaving.address(location);
    if (address) onAddress(address);
  }, [blocked, leaving, location, onAddress, state.postId]);

  useEffect(() => {
    if (!blocked) return;
    const timer = window.setTimeout(() => setSlow(true), ASK_AFTER_MS);
    return () => { window.clearTimeout(timer); setSlow(false); };
  }, [blocked]);

  // Closing the page can only be asked about in the browser's own words. Switching to another app on a phone may end the page without asking.
  useEffect(() => {
    const beforeLeaving = (event: BeforeUnloadEvent) => { if (leaving.holdsPage()) event.preventDefault(); };
    const hidden = () => { if (document.visibilityState === "hidden") void session.flush(); };
    window.addEventListener("beforeunload", beforeLeaving);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("beforeunload", beforeLeaving); document.removeEventListener("visibilitychange", hidden); };
  }, [leaving, session]);

  if (!asking) return null;
  const words = state.sending ? { title: copy.leave.sendingTitle, note: copy.leave.sendingNote } : sent ? { title: copy.leave.sentTitle, note: copy.leave.sentNote } : { title: copy.leave.title, note: copy.leave.note };
  const stay = () => { leaving.stay(); blocker.reset?.(); };
  return (
    <Dialog title={words.title} onClose={stay}>
      {() => (
        <>
          <p className="muted">{words.note}</p>
          <div className="row">
            <button type="button" className="btn" data-autofocus onClick={stay}>{copy.leave.stay}</button>
            <button type="button" className="btn quiet-danger" onClick={() => blocker.proceed?.()}>{copy.leave.leave}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}
