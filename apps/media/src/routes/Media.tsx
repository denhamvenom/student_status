import { useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router";
import { useMutation, useQuery } from "convex/react";
import { ExternalLink } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { MAX_POST_ITEMS } from "../../../../convex/lib/mediaPost";
import type { Member } from "../accessRefusal";
import { openCompose, openComposeFromPhone } from "../compose/incoming";
import { AddFromPhone } from "../compose/PhoneButtons";
import { mediaLibrary as copy } from "../copy";
import type { DriveChoice } from "../library/choosing";
import { LibraryBrowser } from "../library/LibraryBrowser";
import { agoInWords, type LibraryStatus } from "../mediaLibrary";
import { ScreenBoundary } from "../ScreenBoundary";
import { useNow } from "../useNow";
import { userFacingMessage } from "../userFacingMessage";

const DRIVE_URL = "https://drive.google.com/drive/shared-drives";

function DriveLine({ updatedAt }: { updatedAt: number | undefined }) {
  const now = useNow();
  return <p className="muted lib-when">{updatedAt === undefined ? copy.drive : `${copy.drive} · ${agoInWords(updatedAt, now)}`}</p>;
}

type Check = { status: "idle" } | { status: "asking" } | { status: "refused"; message: string; updatedAt: number | undefined };

/** The line about the Drive folder, the way to it, and for an Admin the way to read it again now. What is already chosen goes along with photos from the phone. */
function TopLine({ status, admin, chosen }: { status: LibraryStatus | undefined; admin: boolean; chosen: DriveChoice[] }) {
  const refresh = useMutation(api.media.library.refreshIndex);
  const navigate = useNavigate();
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const updatedAt = status?.state === "ready" ? status.updatedAt : undefined;
  const offered = admin && status !== undefined && status.state !== "off";
  const busy = check.status === "asking" || (status !== undefined && status.state !== "off" && status.updating);

  async function checkNow() {
    if (busy) return;
    setCheck({ status: "asking" });
    try {
      await refresh({});
      setCheck({ status: "idle" });
    } catch (error) {
      setCheck({ status: "refused", message: userFacingMessage(error, copy.checkFailed), updatedAt });
    }
  }

  return (
    <div className="lib-top">
      <div className="row sb">
        <DriveLine updatedAt={updatedAt} />
        <div className="row">
          {offered ? <button type="button" className="btn" aria-disabled={busy} aria-describedby={busy ? "lib-busy" : undefined} onClick={() => { void checkNow(); }}>{copy.checkNow}</button> : null}
          <a className="btn" href={DRIVE_URL} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" strokeWidth={1.75} />{copy.openDrive}<span className="sr">{copy.newTab}</span></a>
          <AddFromPhone multiple says="newPost" onFiles={files => openComposeFromPhone(navigate, files, chosen)} />
        </div>
      </div>
      {offered ? <p id="lib-busy" className="lib-reason" role="status">{busy ? copy.updating : ""}</p> : null}
      {/* A refusal is about the library as it was: once it has been updated since, the sentence is dropped. */}
      {check.status === "refused" && check.updatedAt === updatedAt ? <p className="form-error lib-refused" role="alert">{check.message}</p> : null}
    </div>
  );
}

function LibraryScreen() {
  const member = useOutletContext<Member>();
  const admin = member.role === "admin";
  const navigate = useNavigate();
  const status = useQuery(api.media.library.indexStatus, {});
  // Held here, so it outlasts every search and folder.
  const [chosen, setChosen] = useState<DriveChoice[]>([]);
  const screen = useRef<HTMLDivElement>(null);
  const count = chosen.length > 0 ? copy.selected(chosen.length) : "";

  // The bar goes away with the choice, and keyboard focus would go with it.
  function clear() {
    setChosen([]);
    screen.current?.focus({ preventScroll: true });
  }

  return (
    <div ref={screen} tabIndex={-1} className="lib-screen">
      <TopLine status={status} admin={admin} chosen={chosen} />
      <LibraryBrowser admin={admin} accept="both" max={MAX_POST_ITEMS} chosen={chosen} onChange={setChosen} />
      <p className="sr" role="status">{count}</p>
      {chosen.length > 0 ? (
        <div className="selbar" role="group" aria-label={copy.selectionLabel}>
          <span>{count}</span>
          <div className="row">
            <button type="button" className="btn" onClick={clear}>{copy.clear}</button>
            <button type="button" className="btn primary" onClick={() => openCompose(navigate, { driveFiles: chosen })}>{copy.useInPost}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><LibraryScreen /></ScreenBoundary>;
}
