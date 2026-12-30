import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { hasVisibleText } from "../../../../convex/lib/mediaFields";
import { assertNever } from "../access";
import { dialogs, review as copy } from "../copy";
import { Dialog } from "../Dialog";
import { useToasts } from "../Toasts";
import { userFacingMessage } from "../userFacingMessage";
import { approvalOutcome, singleFlight, undoMsLeft, undoOutcome, type Refused, type Target } from "./logic";
import type { Notice, Undoable } from "./handoff";

// Every decision a screen makes: what is out, which dialog is open, the toast with Undo and what comes after.

const MAX_NOTE = 1000;

export type DialogKind = "changes" | "reject" | "own";
type Send = { status: "idle" } | { status: "sending" } | { status: "failed"; message: string };
type Flow = { at: "idle" } | { at: "approving" } | { at: "dialog"; kind: DialogKind; target: Target; next: Id<"posts"> | null; send: Send };

/** `notice` is for the screen to show, now or after it moves on. */
export type Decided = { decided: Id<"posts">[]; next: Id<"posts"> | null; notice: Notice | null; refused: Refused[] };

export function useDecisions({ offline, onDecided, onUndone }: { offline: boolean; onDecided: (result: Decided) => void; onUndone: (picked: Undoable["picked"]) => void }) {
  const approveMutation = useMutation(api.media.review.approve);
  const changesMutation = useMutation(api.media.review.requestChanges);
  const rejectMutation = useMutation(api.media.review.reject);
  const undoMutation = useMutation(api.media.review.undo);
  const { show, region } = useToasts();
  const [flow, setFlow] = useState<Flow>({ at: "idle" });
  const [once] = useState(singleFlight);
  // The post whose dialog is open, so an answer that arrives after it was closed is still told.
  const dialogFor = useRef<Id<"posts"> | null>(null);
  const handlers = useRef({ onDecided, onUndone });
  useEffect(() => { handlers.current = { onDecided, onUndone }; });
  // An answer that arrives after the screen is gone moves nobody: the decision is made, and the person is elsewhere.
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const undo = useCallback(async ({ reviewIds, picked }: Undoable) => {
    try {
      const { undone, problem } = undoOutcome(await undoMutation({ reviewIds }));
      if (undone.length > 0) handlers.current.onUndone(picked.filter(([id]) => undone.includes(id)));
      if (problem) show(problem, "error");
    } catch (error) {
      show(userFacingMessage(error, copy.undoFailed), "error");
    }
  }, [undoMutation, show]);

  const announce = useCallback((notice: Notice) => {
    const back = notice.undo;
    const left = back ? undoMsLeft(back.sentAt, Date.now()) : 0;
    show(notice.text, notice.tone, back && left > 0 ? { label: dialogs.undo, forMs: left, run: () => void undo(back) } : undefined);
  }, [show, undo]);

  const close = useCallback(() => { dialogFor.current = null; setFlow({ at: "idle" }); }, []);

  const approve = (targets: Target[], next: Id<"posts"> | null, bulk: boolean) => once(async () => {
    if (offline || targets.length === 0) return;
    setFlow({ at: "approving" });
    const sentAt = Date.now();
    try {
      const { reviewIds, approved, refused } = approvalOutcome(await approveMutation({ posts: targets.map(({ id, revision }) => ({ postId: id, expectedRevision: revision })) }), targets);
      const picked: Undoable["picked"] = approved.map(item => [item.id, item.revision]);
      let notice: Notice | null = null;
      if (approved.length > 0) notice = { text: bulk ? copy.approvedCount(approved.length) : copy.approved(approved[0].title), tone: "ok", undo: { reviewIds, sentAt, picked } };
      else if (!bulk && refused.length > 0) notice = { text: copy.notApproved(refused[0].why), tone: "error" };
      if (here.current) handlers.current.onDecided({ decided: approved.map(item => item.id), next, notice, refused: bulk ? refused : [] });
    } catch (error) {
      show(userFacingMessage(error, copy.sendFailed), "error");
    } finally {
      setFlow({ at: "idle" });
    }
  });

  const open = (kind: DialogKind, target: Target, next: Id<"posts"> | null) => {
    if (offline) return;
    dialogFor.current = target.id;
    setFlow({ at: "dialog", kind, target, next, send: { status: "idle" } });
  };

  /** Only a Coach may approve their own post. Asked without a reason the server approves nothing: it answers that it needs one, or that this is not allowed. */
  const approveOwn = (target: Target, next: Id<"posts"> | null) => once(async () => {
    if (offline) return;
    setFlow({ at: "approving" });
    try {
      const [result] = await approveMutation({ posts: [{ postId: target.id, expectedRevision: target.revision }] });
      if (!result.ok && result.reason === "reason_required") return open("own", target, next);
      if (!result.ok) show(result.reason === "own_post" ? copy.onlyCoach : copy.notApproved(copy.refusals[result.reason]), "error");
      setFlow({ at: "idle" });
    } catch (error) {
      setFlow({ at: "idle" });
      show(userFacingMessage(error, copy.sendFailed), "error");
    }
  });

  const submit = (kind: DialogKind, target: Target, next: Id<"posts"> | null, words: string) => once(async () => {
    if (offline) return;
    const fail = (message: string) => {
      if (dialogFor.current === target.id) setFlow({ at: "dialog", kind, target, next, send: { status: "failed", message } });
      else show(message, "error");
    };
    const written = hasVisibleText(words) ? words.trim() : undefined;
    if (written === undefined && kind !== "reject") return fail(kind === "own" ? copy.ownReasonMissing : copy.noteMissing);
    setFlow({ at: "dialog", kind, target, next, send: { status: "sending" } });
    const sentAt = Date.now();
    const post = { postId: target.id, expectedRevision: target.revision };
    try {
      let reviewId: Id<"postReviews">;
      let text: string;
      switch (kind) {
        case "changes": ({ reviewId } = await changesMutation({ ...post, note: written! })); text = copy.changesSent; break;
        case "reject": ({ reviewId } = await rejectMutation({ ...post, ...(written === undefined ? {} : { note: written }) })); text = copy.rejected(target.title); break;
        case "own": {
          const [result] = await approveMutation({ posts: [post], selfApprovalReason: written });
          if (!result.ok) return fail(result.reason === "own_post" ? copy.onlyCoach : copy.refusals[result.reason]);
          reviewId = result.reviewId;
          text = copy.approved(target.title);
          break;
        }
        default: return assertNever(kind);
      }
      close();
      if (here.current) handlers.current.onDecided({ decided: [target.id], next, notice: { text, tone: "ok", undo: { reviewIds: [reviewId], sentAt, picked: [[target.id, target.revision]] } }, refused: [] });
    } catch (error) {
      fail(userFacingMessage(error, copy.sendFailed));
    }
  });

  const dialog: ReactNode = flow.at === "dialog"
    ? <DecisionDialog key={`${flow.kind} ${flow.target.id}`} flow={flow} offline={offline} onClose={close} onSubmit={words => void submit(flow.kind, flow.target, flow.next, words)} />
    : null;

  return {
    /** A request is out, so the buttons wait. */
    busy: offline || flow.at === "approving" || (flow.at === "dialog" && flow.send.status === "sending"),
    approve, approveOwn, open, announce, show,
    /** The open dialog and the toasts, rendered once by the screen. */
    region: <>{dialog}{region}</>,
  };
}

function DecisionDialog({ flow, offline, onClose, onSubmit }: { flow: Extract<Flow, { at: "dialog" }>; offline: boolean; onClose: () => void; onSubmit: (words: string) => void }) {
  const [words, setWords] = useState("");
  const { kind, target, send } = flow;
  const title = kind === "changes" ? copy.requestChanges : kind === "reject" ? copy.rejectTitle(target.title) : copy.ownTitle;
  const label = kind === "changes" ? copy.noteTo(target.authorName) : kind === "reject" ? copy.noteOptional : copy.ownReason;
  const action = kind === "changes" ? copy.sendTo(target.authorName) : kind === "reject" ? copy.reject : copy.approve;
  const waiting = offline || send.status === "sending";

  return (
    <Dialog title={title} onClose={onClose}>
      {({ attemptClose, setDirty }) => (
        <form className="tform" noValidate onSubmit={(event: FormEvent) => { event.preventDefault(); if (!waiting) onSubmit(words); }}>
          <div className="field">
            <label htmlFor="rv-words">{label}</label>
            <textarea
              id="rv-words" className="inp rv-words" data-autofocus maxLength={MAX_NOTE} placeholder={copy.notePlaceholder} value={words}
              aria-invalid={send.status === "failed" || undefined} aria-describedby={send.status === "failed" ? "rv-words-error" : undefined}
              onChange={event => { setWords(event.target.value); setDirty(event.target.value.trim() !== ""); }}
            />
          </div>
          {send.status === "failed" ? <p id="rv-words-error" className="form-error" role="alert">{send.message}</p> : null}
          {offline ? <p className="form-error" role="status">{copy.offline}</p> : null}
          <div className="row">
            <button type="submit" className={kind === "reject" ? "btn quiet-danger" : "btn rv-go"} aria-disabled={waiting}>{send.status === "sending" ? copy.sending : action}</button>
            <button type="button" className="btn" onClick={attemptClose}>{dialogs.cancel}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
