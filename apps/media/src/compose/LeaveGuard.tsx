import { useEffect, useState } from "react";
import { useBlocker } from "react-router";
import { useStore } from "zustand";
import { Dialog } from "../Dialog";
import { compose as copy } from "./copy";
import type { Session } from "./session";

// Going to another screen with something unsaved. A draft is saved first and then the person goes on, usually without noticing. When that takes long
// or fails, and for a sent post, which is only saved by sending it again, they are asked.

const ASK_AFTER_MS = 1500;

export function LeaveGuard({ session }: { session: Session }) {
  const state = useStore(session.store);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    // The address of this same post is not another screen: it appears when the draft is made.
    const stays = nextLocation.pathname === currentLocation.pathname && [new URLSearchParams(currentLocation.search).get("post"), session.store.getState().postId].includes(new URLSearchParams(nextLocation.search).get("post"));
    return !stays && session.unsettled();
  });
  const blocked = blocker.state === "blocked";
  const sent = session.editing() === "sent";
  const [slow, setSlow] = useState(false);
  const { status } = state.save;
  const asking = blocked && (sent || slow || status === "failed" || status === "offline" || status === "conflict");

  useEffect(() => {
    if (!blocked) return;
    if (!session.unsettled()) blocker.proceed();
    else if (!sent && status === "unsaved") void session.flush();
  }, [blocked, blocker, sent, session, state, status]);

  useEffect(() => {
    if (!blocked) return;
    const timer = window.setTimeout(() => setSlow(true), ASK_AFTER_MS);
    return () => { window.clearTimeout(timer); setSlow(false); };
  }, [blocked]);

  // Closing the page can only be asked about in the browser's own words. Switching to another app on a phone may end the page without asking.
  useEffect(() => {
    const beforeLeaving = (event: BeforeUnloadEvent) => { if (session.unsettled()) event.preventDefault(); };
    const hidden = () => { if (document.visibilityState === "hidden") void session.flush(); };
    window.addEventListener("beforeunload", beforeLeaving);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("beforeunload", beforeLeaving); document.removeEventListener("visibilitychange", hidden); };
  }, [session]);

  if (!asking) return null;
  return (
    <Dialog title={copy.leave.title} onClose={() => blocker.reset?.()}>
      {() => (
        <>
          <p className="muted">{sent ? copy.leave.sentNote : copy.leave.note}</p>
          <div className="row">
            <button type="button" className="btn" data-autofocus onClick={() => blocker.reset?.()}>{copy.leave.stay}</button>
            <button type="button" className="btn quiet-danger" onClick={() => blocker.proceed?.()}>{copy.leave.leave}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}
