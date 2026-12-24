import { useEffect, useMemo } from "react";
import { useBlocker, type BlockerFunction } from "react-router";
import { compose } from "../compose/copy";
import { Dialog } from "../Dialog";
import { isSigningOut } from "../session";
import { graphics as copy } from "./copy";
import type { Session } from "./session";

/** When the person has to be asked: before another address, and before the page closes. Never while signing out. */
export function leavingGraphic(session: Pick<Session, "unsaved">): { blocks: BlockerFunction; holdsPage: () => boolean } {
  const holdsPage = () => !isSigningOut() && session.unsaved();
  return { holdsPage, blocks: ({ currentLocation, nextLocation }) => holdsPage() && currentLocation.pathname + currentLocation.search !== nextLocation.pathname + nextLocation.search };
}

/** Going anywhere else, or to another graphic, with changes: nothing here is stored, so the person is asked once. */
export function LeaveQuestion({ session }: { session: Session }) {
  const { blocks, holdsPage } = useMemo(() => leavingGraphic(session), [session]);
  const blocker = useBlocker(blocks);
  useEffect(() => {
    const beforeLeaving = (event: BeforeUnloadEvent) => { if (holdsPage()) event.preventDefault(); };
    window.addEventListener("beforeunload", beforeLeaving);
    return () => window.removeEventListener("beforeunload", beforeLeaving);
  }, [holdsPage]);
  if (blocker.state !== "blocked") return null;
  return (
    <Dialog title={compose.leave.title} onClose={() => blocker.reset()}>
      {() => (
        <>
          <p className="muted">{copy.leaveNote}</p>
          <div className="row">
            <button type="button" className="btn" data-autofocus onClick={() => blocker.reset()}>{compose.leave.stay}</button>
            <button type="button" className="btn quiet-danger" onClick={() => blocker.proceed()}>{compose.leave.leave}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}
