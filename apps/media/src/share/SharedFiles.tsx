import { useEffect, useRef, useState } from "react";
import { Film, Image as ImageIcon, Trash2 } from "lucide-react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router";
import { uploadMessage } from "../../../../convex/lib/mediaUpload";
import { homePath } from "../access";
import type { Member } from "../accessRefusal";
import { EmptyState } from "../components";
import { openComposeFromPhone } from "../compose/incoming";
import { usePhoneUploadsAllowed } from "../compose/PhoneButtons";
import { NoConnection } from "../connection";
import { failures, shell } from "../copy";
import { Dialog } from "../Dialog";
import { sizeInWords } from "../mediaLibrary";
import { centralWords } from "../myPosts";
import { loadRoute } from "../routes";
import { RowsSkeleton } from "../Skeleton";
import { shownName, startsLikeVideo } from "../upload/phoneUploads";
import { shared as copy } from "./copy";
import { emptyInbox, removeFromInbox, takeInbox, type InboxFile } from "./inbox";
import type { LastShare, Reason } from "./inboxStore";
import { forget, useInbox } from "./useInbox";

// What another app shared to this phone, before any of it goes anywhere. Anyone can send a share, a website too, so the person sees what came and from
// where, and nothing is uploaded before they press Add.

const isVideo = ({ file }: InboxFile) => file.type.startsWith("video/");
const nameOf = (shared: InboxFile) => shownName(shared.file.name, isVideo(shared) ? "Video" : "Photo");

/** The address of a file in memory, for as long as it is shown. Anyone can send a file that only says it is a video, so its start is looked at first, as at Add. */
function useAddress(file: File, video: boolean): string | null {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null, gone = false;
    const show = () => { if (!gone) setAddress(made = URL.createObjectURL(file)); };
    if (video) startsLikeVideo(file).then(good => { if (good) show(); }, () => undefined); // it can't be read: the icon stays
    else show();
    return () => { gone = true; if (made !== null) URL.revokeObjectURL(made); };
  }, [file, video]);
  return address;
}

/** The box keeps its size, so nothing moves when the picture is there. */
function Thumb({ shared }: { shared: InboxFile }) {
  const video = isVideo(shared);
  const address = useAddress(shared.file, video);
  const [broken, setBroken] = useState(false);
  const Icon = video ? Film : ImageIcon;
  return (
    <span className="sh-thumb" aria-hidden="true">
      <Icon strokeWidth={1.5} />
      {address === null || broken ? null : video
        // Just after the start, because a phone shows nothing of a video that has not moved.
        ? <video src={`${address}#t=0.1`} muted playsInline preload="metadata" tabIndex={-1} onError={() => setBroken(true)} />
        : <img src={address} alt="" decoding="async" onError={() => setBroken(true)} />}
    </span>
  );
}

const REASONS: readonly Reason[] = ["heic", "kind", "empty", "large", "many", "full"];
const leftOutOf = (last: LastShare | null) => (last ? REASONS.reduce((sum, reason) => sum + last.leftOut[reason], 0) : 0);

/** What was left out of the last share. Android may have dropped more without a word, so it never says that all of it came. */
function LastShareWords({ last, below }: { last: LastShare; below: boolean }) {
  const leftOut = leftOutOf(last);
  if (last.arrived === 0) return <p className="sh-last">{copy.nothingCame}</p>;
  return (
    <div className="sh-last">
      <p>{leftOut === last.arrived ? copy.allLeftOut : copy.leftOut(leftOut)}</p>
      <ul>{REASONS.filter(reason => last.leftOut[reason] > 0).map(reason => <li key={reason}>{copy.reasons[reason](last.leftOut[reason], below)}</li>)}</ul>
    </div>
  );
}

function RemoveAllQuestion({ onRemove, onClose }: { onRemove: () => void; onClose: () => void }) {
  return (
    <Dialog title={copy.question.title} onClose={onClose}>
      {({ close }) => (
        <>
          <p className="muted">{copy.question.note}</p>
          <div className="row">
            <button type="button" className="btn" data-autofocus onClick={close}>{copy.question.keep}</button>
            <button type="button" className="btn quiet-danger" onClick={() => { close(); onRemove(); }}>{copy.removeAll}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** One group for each share, the newest first: what was just shared, and what is said about it, is at the top. */
function groupsOf(files: readonly InboxFile[]): InboxFile[][] {
  const groups = new Map<number, InboxFile[]>();
  for (const file of files) groups.set(file.arrivedAt, [...(groups.get(file.arrivedAt) ?? []), file]);
  return [...groups.values()].reverse();
}

export function SharedFiles() {
  const member = useOutletContext<Member>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const failedHere = params.get("share") === "failed";
  const [shareFailed] = useState(failedHere);
  // Said once: the address would say it again after a reload, or on Back.
  useEffect(() => { if (failedHere) void navigate("/compose/shared", { replace: true }); }, [failedHere, navigate]);
  const { seen, read } = useInbox();
  const allowed = usePhoneUploadsAllowed();
  const [busy, setBusy] = useState<"no" | "adding" | "removing">("no");
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  /** The file whose Remove gets the focus once the one that had it is gone, or "link" when none is left: the one way on from there. */
  const refocus = useRef<number | "link" | null>(null);

  useEffect(() => {
    const to = refocus.current;
    if (to === null) return;
    refocus.current = null;
    (screen.current?.querySelector<HTMLElement>(`[data-remove="${to}"]`) ?? screen.current?.querySelector("a"))?.focus();
  }, [seen]);

  /** One thing at a time: a second press finds the first still at it. */
  async function act(what: "adding" | "removing", run: () => Promise<void>, failed: string) {
    if (busy !== "no") return;
    setBusy(what);
    setProblem(null);
    try {
      await run();
    } catch {
      setProblem(failed);
    } finally {
      setBusy("no");
    }
  }

  const add = (shown: readonly number[]) => act("adding", async () => {
    await loadRoute("compose"); // before anything is taken: without that screen the files would be nowhere
    const taken = await takeInbox(shown);
    forget(shown);
    // Nothing is left when the hour ended meanwhile, or another window was first.
    if (taken.length === 0) await read();
    else openComposeFromPhone(navigate, taken);
  }, copy.addFailed);

  const remove = (file: InboxFile, next: InboxFile | undefined) => act("removing", async () => {
    await removeFromInbox(file.id);
    refocus.current = next?.id ?? "link";
    setSaid(copy.removed(nameOf(file)));
    await read();
  }, copy.removeFailed);

  const removeAll = () => act("removing", async () => {
    await emptyInbox();
    refocus.current = "link";
    setSaid(copy.removedAll);
    await read();
  }, copy.removeFailed);

  if (seen.status === "reading") return <RowsSkeleton rows={3} />;
  if (seen.status === "failed") {
    return (
      <div className="empty">
        <p role="alert">{shareFailed ? copy.shareFailed : copy.readFailed}</p>
        <button type="button" className="btn" onClick={() => { void read(); }}>{failures.tryAgain}</button>
      </div>
    );
  }

  const { files, last } = seen;
  const nothing = files.length === 0;
  const groups = groupsOf(files);
  const order = groups.flat();
  const told = !shareFailed && last && (last.arrived === 0 || leftOutOf(last) > 0) ? last : null;
  // Someone whose uploads are off is not told to add what was left out. That they are off is said instead, whether files are listed or only left out.
  const off = allowed === false;
  const words = told && !off ? <LastShareWords last={told} below={!nothing} /> : null;
  const offSaid = off && (!nothing || leftOutOf(told) > 0);
  const wordsAlone = words !== null && groups[0]?.[0].arrivedAt !== last?.arrivedAt;
  const headingOf = (arrivedAt: number, count: number) => copy.sharedAt(centralWords(arrivedAt, arrivedAt).time, count);
  return (
    <div ref={screen} className="sh">
      {/* On the page in every state, so what it says is heard. */}
      <p className="sr" role="status">{said}</p>
      {nothing && !shareFailed && !words && !offSaid ? <EmptyState title={copy.emptyTitle} note={copy.emptyNote} action={{ label: shell.newPost, to: "/compose" }} /> : (
        <>
          <div className="row sb">
            <h2>{copy.heading}</h2>
            {files.length > 1 ? <button type="button" className="btn quiet-danger" aria-disabled={busy !== "no"} onClick={() => { if (busy === "no") setAsking(true); }}>{copy.removeAll}</button> : null}
          </div>
          {nothing ? null : <p className="sh-note">{copy.stays}</p>}
          {offSaid ? <p className="np-note">{uploadMessage("phone_upload_off")}</p> : null}
          {shareFailed ? <p className="form-error" role="alert">{copy.shareFailed}</p> : null}
          {wordsAlone && last ? <section><h3 className="lbl">{headingOf(last.arrivedAt, 0)}</h3>{words}</section> : null}
          {groups.map((group, place) => {
            const { arrivedAt, signedOut } = group[0];
            return (
              <section key={arrivedAt} aria-labelledby={`sh-${arrivedAt}`}>
                <h3 id={`sh-${arrivedAt}`} className="lbl">{headingOf(arrivedAt, group.length)}</h3>
                {place === 0 && !wordsAlone ? words : null}
                {signedOut ? <p className="sh-check">{copy.signedOut(group.length)}</p> : null}
                <ul className="sh-files">
                  {group.map(file => {
                    const at = order.indexOf(file), name = nameOf(file);
                    return (
                      <li key={file.id}>
                        <Thumb shared={file} />
                        <span className="sh-name"><span>{name}</span><small>{sizeInWords(file.file.size)}</small></span>
                        <button type="button" className="btn" data-remove={file.id} aria-label={copy.removeNamed(name)} aria-disabled={busy !== "no"} onClick={() => { void remove(file, order[at + 1] ?? order[at - 1]); }}><Trash2 aria-hidden="true" strokeWidth={1.75} />{copy.remove}</button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          {shareFailed || last?.arrived === 0 || allowed === false ? null : <p className="sh-note">{copy.missing}</p>}
          <div className="sh-bar">
            {problem ? <p className="form-error" role="alert">{problem}</p> : null}
            {!nothing && allowed === undefined ? <NoConnection /> : null}
            <div className="sh-actions">
              <Link className="btn" to={homePath(member.role)}>{nothing ? copy.close : copy.notNow}</Link>
              {nothing || allowed === false ? null : (
                <button type="button" className="btn primary" aria-disabled={busy !== "no" || allowed === undefined} onClick={() => { if (allowed) void add(order.map(({ id }) => id)); }}>
                  {allowed === undefined ? copy.checking : busy === "adding" ? copy.adding : copy.add}
                </button>
              )}
            </div>
          </div>
        </>
      )}
      {asking ? <RemoveAllQuestion onRemove={() => { void removeAll(); }} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}
