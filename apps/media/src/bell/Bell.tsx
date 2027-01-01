import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useMutation, usePaginatedQuery, useQueries, type RequestForQueries } from "convex/react";
import { Bell as BellIcon } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { bell as copy } from "../copy";
import { Dialog } from "../Dialog";
import { agoInWords } from "../mediaLibrary";
import { useOffline } from "../review/hooks";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { PHONE, useMedia } from "../useMedia";
import { useNow } from "../useNow";
import { badgeText, listState, noticePath, noticeWords, type Notice } from "./logic";

const PAGE_SIZE = 20;

type Unread = { count: number; more: boolean };
type Marking = "idle" | "sending" | "failed";

/** The notices, newest first. `heading` is for the popover; the phone sheet has its own title. */
function Notices({ unread, heading, onChoose }: { unread: Unread; heading: boolean; onChoose: () => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.media.notifications.mine, {}, { initialNumItems: PAGE_SIZE });
  const markRead = useMutation(api.media.notifications.markRead);
  const now = useNow();
  const offline = useOffline();
  const [marking, setMarking] = useState<Marking>("idle");
  const state = listState(results.length, status);

  useEffect(() => { if (state === "fetch") loadMore(PAGE_SIZE); }, [state, loadMore]);

  const anyUnread = unread.count > 0 || results.some(notice => !notice.read);
  const markAll = () => {
    if (marking === "sending") return;
    setMarking("sending");
    markRead({ ids: null }).then(() => setMarking("idle"), () => setMarking("failed"));
  };
  const choose = (notice: Notice) => {
    // The screen opens whether or not this arrives; a notice that stays unread is the sign that it did not.
    if (!notice.read) markRead({ ids: [notice.id] }).catch((error: unknown) => console.warn("A notification could not be marked read.", error instanceof Error ? error.name : typeof error));
    onChoose();
  };

  return (
    <>
      {heading || anyUnread ? (
        <div className="bell-top">
          {heading ? <strong>{copy.title}</strong> : <span />}
          {anyUnread ? <button type="button" className="btn sm" aria-disabled={marking === "sending"} onClick={markAll}>{copy.markAll}</button> : null}
        </div>
      ) : null}
      {marking === "failed" ? <p className="form-error" role="alert">{copy.markFailed}</p> : null}
      {offline ? <p className="bell-note" role="status">{copy.offline}</p> : null}
      {state === "loading" || state === "fetch" ? <RowsSkeleton rows={3} /> : null}
      {state === "empty" ? <p className="bell-none">{copy.none}</p> : null}
      {state === "list" ? (
        <ul className="bell-list">
          {results.map(notice => (
            <li key={notice.id}>
              <Link className={notice.read ? "bell-item" : "bell-item unread"} to={noticePath(notice)} onClick={() => choose(notice)}>
                <span>{noticeWords(notice)}</span>
                <small>{agoInWords(notice.createdAt, now)}{notice.read ? null : <span className="bell-new">{copy.unread}</span>}</small>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {state === "list" && status !== "Exhausted" ? (
        <div className="more"><button type="button" className="btn sm" aria-disabled={status !== "CanLoadMore"} onClick={() => { if (status === "CanLoadMore") loadMore(PAGE_SIZE); }}>{copy.showMore}</button></div>
      ) : null}
    </>
  );
}

/** The bell in the top bar: a popover on a wide screen, a sheet on a phone. Both update by themselves. */
export function Bell() {
  // Not `useQuery`, which throws: a count that cannot be read must not take the whole app down with it.
  const queries = useMemo((): RequestForQueries => ({ unread: { query: api.media.notifications.unreadCount, args: {} } }), []);
  const answer = useQueries(queries).unread as Unread | Error | undefined;
  const unread = answer === undefined || answer instanceof Error ? { count: 0, more: false } : answer;
  useEffect(() => { if (answer instanceof Error) console.warn("The unread count could not be read.", answer.name); }, [answer]);

  const [open, setOpen] = useState(false);
  const phone = useMedia(PHONE);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDialogElement>(null);
  /** Closes and puts the focus back on the bell. */
  const close = useCallback(() => { setOpen(false); button.current?.focus(); }, []);

  useEffect(() => {
    if (!open || phone) return;
    popover.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    const onPress = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPress);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onPress); };
  }, [open, phone, close]);

  const badge = badgeText(unread);
  const name = copy.name(unread.count, unread.more);
  const panel = (onChoose: () => void, heading: boolean) => <ScreenBoundary message={copy.loadFailed}><Notices unread={unread} heading={heading} onChoose={onChoose} /></ScreenBoundary>;

  return (
    <div className="bell-wrap" ref={root}>
      <button ref={button} type="button" className="btn iconbtn bell" aria-label={name} title={name} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <BellIcon aria-hidden="true" strokeWidth={1.75} />
        {badge ? <span className="bell-badge" aria-hidden="true">{badge}</span> : null}
      </button>
      {open && phone ? (
        <Dialog title={copy.title} variant="sheet" onClose={close}>{handle => panel(handle.close, false)}</Dialog>
      ) : null}
      {open && !phone ? (
        // A <dialog> that does not block the page. Being one keeps the single-key shortcuts of Review off while it is open.
        <dialog
          open ref={popover} className="bell-pop" tabIndex={-1} aria-label={copy.title}
          onBlur={event => { if (event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) setOpen(false); }}
        >
          {panel(close, true)}
        </dialog>
      ) : null}
    </div>
  );
}
