import { useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { Link, useNavigate } from "react-router";
import { useStore } from "zustand";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { hasVisibleText } from "../../../../convex/lib/mediaFields";
import type { PostType } from "../../../../convex/lib/mediaValidators";
import { dialogs } from "../copy";
import { Dialog } from "../Dialog";
import { StatusMark } from "../postStatus";
import { useToasts } from "../Toasts";
import { useNow } from "../useNow";
import { CaptionPart } from "./CaptionPart";
import { sendBlock, usesField, type Place } from "./checks";
import { ChooserRow, EventList, failedWords, SponsorList, TemplateList, useTemplateName, type ChooserId } from "./Choosers";
import { compose as copy } from "./copy";
import type { PostFile } from "./files";
import type { ComposeIncoming } from "./incoming";
import { LeaveGuard } from "./LeaveGuard";
import { MediaPart } from "./MediaPart";
import { templateWords, type CaptionTemplate, type PostStatus, type Words } from "./post";
import { Preview } from "./Preview";
import { SendBar } from "./SendBar";
import { openSentPost } from "./sentPost";
import { fileWork, postServer, watchOnline } from "./server";
import { createSession, type Session } from "./session";
import { TagsPart } from "./TagsPart";
import { createVideoAddresses } from "./video";
import { WherePart } from "./WherePart";

const TYPES: readonly PostType[] = ["post", "reel", "story"];

export type Opened = { stored: { postId: Id<"posts">; revision: number; status: PostStatus } | null; words: Words; files: PostFile[]; note: string | null };

type Props = {
  opened: Opened;
  /** The post as it is on the server now, while it is known. */
  live: { revision: number; status: PostStatus } | null;
  /** What another screen handed over. Called once: it gives it only the first time. */
  takeIncoming: () => ComposeIncoming | null;
  /** "My posts" for the roles that don't have it in their navigation. */
  linkToMine: boolean;
  onCreated: (postId: Id<"posts">) => void;
  onLoadAgain: () => void;
};

/** Goes to where something is put right: the control marked for it, else the first one there. */
function goTo(place: Place) {
  const target = document.getElementById(`np-${place}`);
  if (!target) return;
  const control = target.isContentEditable ? target : target.querySelector<HTMLElement>(".np-tile-fix button, [data-fix]") ?? target.querySelector<HTMLElement>("input, button") ?? target;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
}

function RemovePost({ returned, session }: { returned: boolean; session: Session }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="btn quiet-danger" onClick={() => setAsking(true)}>{returned ? copy.remove.post : copy.remove.draft}</button>
      {asking ? (
        <Dialog title={returned ? copy.remove.postTitle : copy.remove.draftTitle} onClose={() => setAsking(false)}>
          {({ close }) => (
            <>
              <p className="muted">{returned ? copy.remove.postNote : copy.remove.draftNote}</p>
              <div className="row">
                <button type="button" className="btn" data-autofocus onClick={close}>{copy.remove.keep}</button>
                <button type="button" className="btn quiet-danger" onClick={() => { close(); void session.remove(); }}>{returned ? copy.remove.post : copy.remove.draft}</button>
              </div>
            </>
          )}
        </Dialog>
      ) : null}
    </>
  );
}

export function Editor({ opened, live, takeIncoming, linkToMine, onCreated, onLoadAgain }: Props) {
  const convex = useConvex();
  const navigate = useNavigate();
  const now = useNow();
  const { show, region } = useToasts();
  const [chooser, setChooser] = useState<ChooserId | null>(null);
  const [askedSponsor, setAskedSponsor] = useState(false);
  const [videos] = useState(() => createVideoAddresses(assetId => convex.action(api.media.library.videoPreview, { assetId }), Date.now));

  const outside = useRef({ onCreated, show });
  useEffect(() => { outside.current = { onCreated, show }; });
  const [{ session, work }] = useState(() => {
    const files = fileWork(convex);
    return {
      work: files,
      session: createSession({
        ...opened, server: postServer(convex), work: files, online: true,
        onCreated: postId => outside.current.onCreated(postId), onDuplicate: name => outside.current.show(copy.duplicate(name)),
      }),
    };
  });
  const { words, files, save, postId, changed, sending } = useStore(session.store);
  const templateName = useTemplateName(words.captionTemplateId);

  useEffect(() => {
    session.start();
    const incoming = takeIncoming();
    const left = incoming ? session.receive(incoming) : 0;
    if (left > 0) outside.current.show(copy.didNotFit[session.store.getState().words.type](left));
    const stopWatching = watchOnline(convex, session.setOnline);
    return () => { stopWatching(); session.stop(); work.release(); };
  }, [convex, session, takeIncoming, work]);

  useEffect(() => { if (opened.note) outside.current.show(opened.note, "error"); }, [opened]);

  const liveRevision = live?.revision;
  useEffect(() => { if (liveRevision !== undefined) session.see(liveRevision); }, [session, liveRevision]);

  // Once, however often the effect runs: the post is gone from this screen either way.
  const left = useRef(false);
  useEffect(() => {
    if (left.current || (save.status !== "sent" && save.status !== "removed")) return;
    left.current = true;
    if (save.status === "sent" && postId) openSentPost(navigate, postId);
    else void navigate("/mine", { replace: true });
  }, [save.status, postId, navigate]);

  const status = live?.status ?? opened.stored?.status ?? "draft";
  const sent = session.editing() === "sent";
  const block = sent && !changed ? { place: null, words: copy.unchanged } : sendBlock(words, files, now);
  const undo = (run: () => void) => ({ label: dialogs.undo, run });

  function changeType(type: PostType) {
    if (type === words.type) return;
    const change = session.setType(type);
    if (change.removed > 0) show(copy.removed(change.removed), "ok", undo(change.undo));
  }

  function pickTemplate(template: CaptionTemplate | null) {
    setChooser(null);
    document.getElementById("np-template")?.focus();
    if (!template) { session.update({ captionTemplateId: null }); return; }
    const { caption, facebookCaption, captionTemplateId } = words;
    session.update(templateWords(template));
    if (hasVisibleText(caption) || hasVisibleText(facebookCaption ?? "")) show(copy.templateUsed(template.name), "ok", undo(() => session.update({ caption, facebookCaption, captionTemplateId })));
  }

  function choose(row: "event" | "sponsor") {
    if (row === "sponsor") setAskedSponsor(true);
    setChooser(row);
    // The row may only just have appeared.
    window.requestAnimationFrame(() => { const button = document.getElementById(`np-${row}`); button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: "center" }); });
  }
  const chosen = (row: ChooserId, run: () => void) => { run(); setChooser(null); document.getElementById(`np-${row}`)?.focus(); };
  const row = (id: ChooserId) => ({ row: id, open: chooser === id, onOpen: (open: boolean) => setChooser(open ? id : null), failed: failedWords[id] });
  const showSponsor = askedSponsor || words.sponsor !== null || usesField(words, "sponsor.name");
  const facebookText = words.type !== "story" && words.facebook;

  return (
    <div className="np">
      <div className="np-form">
        <div className="np-form-in" inert={sending || save.status === "removing"}>
          {status !== "draft" || linkToMine ? (
            <div className="np-top">
              {status !== "draft" ? <StatusMark status={status} /> : <span />}
              {linkToMine ? <Link className="np-link" to="/mine">{copy.myPosts}</Link> : null}
            </div>
          ) : null}
          {sent ? <p className="np-note">{copy.sentNote}</p> : status === "changes" ? <p className="np-note">{copy.changesNote}</p> : null}

          <div className="seg np-types" role="group" aria-label={copy.type}>
            {TYPES.map(type => <button key={type} type="button" aria-pressed={words.type === type} onClick={() => changeType(type)}>{copy.types[type]}</button>)}
          </div>

          <CaptionPart words={words} now={now} session={session} onChoose={choose} />
          {facebookText ? (
            <button type="button" className="np-link np-own" onClick={() => session.update({ facebookCaption: words.facebookCaption === null ? words.caption : null })}>
              {words.facebookCaption === null ? copy.addFacebookText : copy.removeFacebookText}
            </button>
          ) : null}

          <div className="np-rows">
            <ChooserRow {...row("event")} label={copy.event} value={words.event?.name ?? copy.none}>
              <EventList chosen={words.event} onPick={event => chosen("event", () => session.update({ event }))} />
            </ChooserRow>
            {words.type !== "story" ? (
              <ChooserRow {...row("template")} label={copy.template} value={templateName}>
                <TemplateList chosen={words.captionTemplateId} onPick={pickTemplate} />
              </ChooserRow>
            ) : null}
            {showSponsor ? (
              <ChooserRow {...row("sponsor")} label={copy.sponsor} value={words.sponsor?.name ?? copy.none}>
                <SponsorList chosen={words.sponsor} onPick={sponsor => chosen("sponsor", () => session.update({ sponsor }))} />
              </ChooserRow>
            ) : null}
          </div>
          {showSponsor || words.type === "story" ? null : <button type="button" className="np-link np-own" onClick={() => choose("sponsor")}>{copy.addSponsor}</button>}

          <MediaPart files={files} type={words.type} session={session} videos={videos} say={show} />
          <TagsPart words={words} files={files} session={session} say={show} />
          <WherePart words={words} session={session} />
          {postId && !sent ? <div className="np-remove"><RemovePost returned={status === "changes"} session={session} /></div> : null}
        </div>
        <SendBar
          save={save} sent={sent} block={block} sending={sending} onSend={() => { void session.send(); }} onFix={() => { if (block?.place) goTo(block.place); }}
          onTryAgain={() => { void session.flush(); }} onLoadAgain={onLoadAgain}
        />
      </div>
      <Preview words={words} files={files} now={now} videos={videos} />
      <LeaveGuard session={session} />
      {region}
    </div>
  );
}
