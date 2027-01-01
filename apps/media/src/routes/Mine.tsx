import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { usePaginatedQuery } from "convex/react";
import { CircleDashed, Film, Image as ImageIcon } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { useSentPost } from "../compose/sentPost";
import { EmptyState } from "../components";
import { empty, myPosts as copy, shell } from "../copy";
import { Feedback } from "../Feedback";
import { metaLine, type MyPost } from "../myPosts";
import { StatusMark } from "../postStatus";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useToasts } from "../Toasts";
import { useNow } from "../useNow";

const PAGE_SIZE = 20;
const MARK_MS = 4000;
const TYPE_ICONS = { post: ImageIcon, reel: Film, story: CircleDashed } as const;
/** What still waits for its author. Everything else has been submitted. */
const TO_DO: readonly MyPost["status"][] = ["draft", "changes"];
const GROUPS = [{ name: copy.toDo, toDo: true }, { name: copy.submitted, toDo: false }] as const;

function PostRow({ post, now, marked, gold, onSeen }: { post: MyPost; now: number; marked: boolean; /** Whether its "Fix this" is the screen's one gold action. */ gold: boolean; onSeen: () => void }) {
  const row = useRef<HTMLLIElement>(null);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const { picture } = post;
  const Icon = TYPE_ICONS[post.type];

  useEffect(() => {
    if (!marked) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.current?.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    const timer = window.setTimeout(onSeen, MARK_MS);
    return () => window.clearTimeout(timer);
  }, [marked, onSeen]);

  return (
    <li ref={row} className={marked ? "mine-row mine-new" : "mine-row"}>
      <Link to={`/compose?post=${post.id}`}>
        <span className="mine-pic">
          {picture && picture.url !== brokenUrl
            ? <img src={picture.url} alt="" width={picture.width} height={picture.height} loading="lazy" decoding="async" onError={() => setBrokenUrl(picture.url)} />
            : <Icon aria-hidden="true" strokeWidth={1.5} />}
        </span>
        <span className="mine-main">
          <strong>{post.title}</strong>
          <span className="mine-meta">{metaLine(post, now)}</span>
          {post.feedback ? <Feedback feedback={post.feedback} className="fb-row" /> : null}
          {/* Part of the row's own link, drawn as a button: one thing to tap, and one stop for the keyboard. */}
          {post.status === "changes" ? <span className={gold ? "btn primary mine-fix" : "btn mine-fix"}>{copy.fixThis}</span> : null}
        </span>
        <StatusMark status={post.status} decision={post.feedback?.decision} />
      </Link>
    </li>
  );
}

function MineScreen() {
  const { results, status, loadMore } = usePaginatedQuery(api.media.posts.listMine, {}, { initialNumItems: PAGE_SIZE });
  const now = useNow();
  const { show, region } = useToasts();
  const sent = useSentPost();
  const [seen, setSeen] = useState<string | null>(null);
  const announced = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const askedForMore = useRef(false);
  const onSeen = useCallback(() => setSeen(sent), [sent]);

  useEffect(() => {
    if (!sent || announced.current === sent) return;
    announced.current = sent;
    show(copy.sent);
  }, [sent, show]);

  useEffect(() => {
    if (status === "LoadingMore" || !askedForMore.current) return;
    askedForMore.current = false;
    // With the last page the button is gone, and keyboard focus with it: the list takes it, without scrolling.
    if (status === "Exhausted" && document.activeElement === document.body) list.current?.focus({ preventScroll: true });
  }, [status]);

  // One gold action on the screen: the first "Fix this". While it shows, index.css makes New post quiet and hides its phone button.
  const firstToFix = results.find(post => post.status === "changes")?.id;
  let body;
  if (status === "LoadingFirstPage") body = <RowsSkeleton />;
  else if (results.length === 0 && status === "Exhausted") body = <EmptyState title={empty.mine} action={{ label: shell.newPost, to: "/compose" }} />;
  else {
    body = (
      <>
        <div ref={list} tabIndex={-1} className="mine-groups" role="group" aria-label={copy.listLabel}>
          {GROUPS.map(group => {
            const rows = results.filter(post => TO_DO.includes(post.status) === group.toDo);
            if (rows.length === 0) return null;
            return (
              <section key={group.name} className="mine-group">
                <h2>{group.name}</h2>
                <ul className="mine-list">
                  {rows.map(post => <PostRow key={post.id} post={post} now={now} marked={post.id === sent && sent !== seen} gold={post.id === firstToFix} onSeen={onSeen} />)}
                </ul>
              </section>
            );
          })}
        </div>
        {status === "CanLoadMore" || status === "LoadingMore" ? (
          <div className="more"><button type="button" className="btn" aria-disabled={status === "LoadingMore"} onClick={() => { if (status === "CanLoadMore") { askedForMore.current = true; loadMore(PAGE_SIZE); } }}>{copy.showMore}</button></div>
        ) : null}
      </>
    );
  }

  return (
    <>
      {body}
      {region}
    </>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><MineScreen /></ScreenBoundary>;
}
