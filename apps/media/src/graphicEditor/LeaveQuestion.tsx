import { useEffect } from "react";
import { useBlocker } from "react-router";
import { compose } from "../compose/copy";
import { Dialog } from "../Dialog";
import type { Session } from "./session";

/** Going anywhere else, or to another graphic, with changes: nothing here is stored, so the person is asked once. */
export function LeaveQuestion({ session }: { session: Session }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => session.unsaved() && currentLocation.pathname + currentLocation.search !== nextLocation.pathname + nextLocation.search);
  useEffect(() => {
    const beforeLeaving = (event: BeforeUnloadEvent) => { if (session.unsaved()) event.preventDefault(); };
    window.addEventListener("beforeunload", beforeLeaving);
    return () => window.removeEventListener("beforeunload", beforeLeaving);
  }, [session]);
  if (blocker.state !== "blocked") return null;
  return (
    <Dialog title={compose.leave.title} onClose={() => blocker.reset()}>
      {() => (
        <>
          <p className="muted">{compose.leave.note}</p>
          <div className="row">
            <button type="button" className="btn" data-autofocus onClick={() => blocker.reset()}>{compose.leave.stay}</button>
            <button type="button" className="btn quiet-danger" onClick={() => blocker.proceed()}>{compose.leave.leave}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}
