import { useEffect, useRef, useState } from "react";
import { Film, Image as ImageIcon, Trash2 } from "lucide-react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router";
import { uploadMessage } from "../../../../convex/lib/mediaUpload";
import { homePath } from "../access";
import type { Member } from "../accessRefusal";
import { EmptyState } from "../components";
import { openComposeFromPhone } from "../compose/incoming";
import { usePhoneUploadsAllowed } from "../compose/PhoneButtons";
import { failures, shell } from "../copy";
import { Dialog } from "../Dialog";
import { sizeInWords } from "../mediaLibrary";
import { centralWords } from "../myPosts";
import { RowsSkeleton } from "../Skeleton";
import { shownName } from "../upload/phoneUploads";
import { shared as copy } from "./copy";
import { removeFromInbox, takeInbox, type InboxFile } from "./inbox";
import type { LastShare, Reason } from "./inboxStore";
import { useInbox } from "./useInbox";

// What another app shared to this phone, before any of it goes anywhere. Anyone can send a share, a website too, so the person sees what came and from
// where, and nothing is uploaded before they press Add.

const isVideo = ({ file }: InboxFile) => file.type.startsWith("video/");
const nameOf = (shared: InboxFile) => shownName(shared.file.name, isVideo(shared) ? "Video" : "Photo");

/** The address of a file in memory, for as long as it is shown. */
function useAddress(file: File): string | null {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setAddress(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return address;
}

/** The box keeps its size, so nothing moves when the picture is there. */
function Thumb({ shared }: { shared: InboxFile }) {
  const address = useAddress(shared.file);
  const [broken, setBroken] = useState(false);
  const video = isVideo(shared);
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

/** What came with the last share, and what was left out of it. Android may have dropped more without a word, so it never says that all of it came. */
function LastShareWords({ last }: { last: LastShare }) {
  const leftOut = leftOutOf(last);
  if (last.arrived === 0) return null;
  return (
    <div className="sh-last">
      <p>{copy.arrived(last.arrived)}{leftOut > 0 ? ` ${copy.leftOut(leftOut)}` : ""}</p>
      {leftOut > 0 ? <ul>{REASONS.filter(reason => last.leftOut[reason] > 0).map(reason => <li key={reason}>{copy.reasons[reason](last.leftOut[reason])}</li>)}</ul> : null}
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

/** One group for each share, in the order they came. */
function groupsOf(files: readonly InboxFile[]): InboxFile[][] {
  const groups = new Map<number, InboxFile[]>();
  for (const file of files) groups.set(file.arrivedAt, [...(groups.get(file.arrivedAt) ?? []), file]);
  return [...groups.values()];
}

export function SharedFiles() {
  const member = useOutletContext<Member>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const shareFailed = params.get("share") === "failed";
  const { seen, read } = useInbox();
  const allowed = usePhoneUploadsAllowed();
  const [busy, setBusy] = useState<"no" | "adding" | "removing">("no");
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  /** The file whose Remove gets the focus once the one that had it is gone, or "screen" when none is left. */
  const refocus = useRef<number | "screen" | null>(null);

  useEffect(() => {
    const to = refocus.current;
    if (to === null) return;
    refocus.current = null;
    (screen.current?.querySelector<HTMLElement>(`[data-remove="${to}"]`) ?? screen.current)?.focus();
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

  const add = () => act("adding", async () => {
    const taken = await takeInbox();
    // Nothing is left when the hour ended meanwhile, or another window was first.
    if (taken.length === 0) await read();
    else openComposeFromPhone(navigate, taken);
  }, copy.addFailed);

  const remove = (file: InboxFile, next: InboxFile | undefined) => act("removing", async () => {
    await removeFromInbox(file.id);
    refocus.current = next?.id ?? "screen";
    setSaid(copy.removed(nameOf(file)));
    await read();
  }, copy.removeFailed);

  const removeAll = () => act("removing", async () => {
    await takeInbox();
    refocus.current = "screen";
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
  if (nothing && !shareFailed && leftOutOf(last) === 0) {
    return <div ref={screen} className="sh" tabIndex={-1}><EmptyState title={copy.emptyTitle} note={copy.emptyNote} action={{ label: shell.newPost, to: "/compose" }} /></div>;
  }
  return (
    <div ref={screen} className="sh" tabIndex={-1}>
      <div className="row sb">
        <h2>{copy.heading}</h2>
        {nothing ? null : <button type="button" className="btn quiet-danger" aria-disabled={busy !== "no"} onClick={() => { if (busy === "no") setAsking(true); }}>{copy.removeAll}</button>}
      </div>
      {shareFailed ? <p className="form-error" role="alert">{copy.shareFailed}</p> : last ? <LastShareWords last={last} /> : null}
      {groupsOf(files).map(group => {
        const { arrivedAt, signedOut } = group[0];
        return (
          <section key={arrivedAt} aria-labelledby={`sh-${arrivedAt}`}>
            <h3 id={`sh-${arrivedAt}`} className="lbl">{copy.sharedAt(centralWords(arrivedAt, arrivedAt).time)}</h3>
            {signedOut ? <p className="sh-check">{copy.signedOut}</p> : null}
            <ul className="sh-files">
              {group.map(file => {
                const at = files.indexOf(file), name = nameOf(file);
                return (
                  <li key={file.id}>
                    <Thumb shared={file} />
                    <span className="sh-name"><span>{name}</span><small>{sizeInWords(file.file.size)}</small></span>
                    <button type="button" className="btn" data-remove={file.id} aria-label={copy.removeNamed(name)} aria-disabled={busy !== "no"} onClick={() => { void remove(file, files[at + 1] ?? files[at - 1]); }}><Trash2 aria-hidden="true" strokeWidth={1.75} />{copy.remove}</button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <p className="sh-note">{copy.missing}{nothing ? "" : ` ${copy.stays}`}</p>
      <p className="sr" role="status">{said}</p>
      {allowed === false && !nothing ? <p className="np-note">{uploadMessage("phone_upload_off")}</p> : null}
      <div className="sh-bar">
        {problem ? <p className="form-error" role="alert">{problem}</p> : null}
        <div className="sh-actions">
          <Link className="btn" to={homePath(member.role)}>{nothing ? copy.close : copy.notNow}</Link>
          {nothing || allowed === false ? null : (
            <button type="button" className={allowed ? "btn primary" : "btn primary np-unseen"} aria-disabled={busy !== "no"} onClick={() => { void add(); }}>{busy === "adding" ? copy.adding : copy.add}</button>
          )}
        </div>
      </div>
      {asking ? <RemoveAllQuestion onRemove={() => { void removeAll(); }} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}
