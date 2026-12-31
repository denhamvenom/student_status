import { useCallback, useMemo, useRef, useState } from "react";
import { useConvex, useQueries, type RequestForQueries } from "convex/react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { Member } from "../accessRefusal";
import { sentPostTitle } from "../copy";
import { Feedback } from "../Feedback";
import { usePageTitle } from "../pageTitle";
import { EmptyState } from "../components";
import { compose as copy } from "../compose/copy";
import { Editor, type Opened } from "../compose/Editor";
import { filesOf } from "../compose/files";
import { useComposeIncoming, type ComposeIncoming } from "../compose/incoming";
import { editingFor, emptyWords, looksLikeId, storedContent, templateWords, wordsOf, type CaptionTemplate, type ServerPost } from "../compose/post";
import { Preview } from "../compose/Preview";
import { createVideoAddresses } from "../compose/video";
import { centralWords } from "../myPosts";
import { StatusMark } from "../postStatus";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useNow } from "../useNow";

const linksToMine = ({ role }: Member) => role !== "editor";

const NotFound = () => <EmptyState title={copy.notFound} note={copy.notFoundNote} action={{ label: copy.myPosts, to: "/mine" }} />;

/** A post that can't be edited anymore: what it is, and what it looks like. */
function ClosedPost({ post, member }: { post: ServerPost; member: Member }) {
  const convex = useConvex();
  const now = useNow();
  const [videos] = useState(() => createVideoAddresses(assetId => convex.action(api.media.library.videoPreview, { assetId }), Date.now));
  const words = wordsOf(post);
  usePageTitle(sentPostTitle);
  const planned = post.plannedAt === null ? null : centralWords(post.plannedAt, now);
  return (
    <div className="np np-closed">
      <div className="np-form">
        <div className="np-top"><StatusMark status={post.status} decision={post.feedback?.decision} />{linksToMine(member) ? <Link className="np-link" to="/mine">{copy.myPosts}</Link> : null}</div>
        <p className="np-note">{post.status === "cancelled" && post.feedback?.decision === "rejected" ? copy.rejectedNote : copy.closedNote}</p>
        {post.feedback ? <Feedback feedback={post.feedback} className="np-note" /> : null}
        <dl className="rows">
          <div><dt>{copy.event}</dt><dd>{post.event?.name ?? copy.none}</dd></div>
          <div><dt>{copy.when.heading}</dt><dd>{planned ? `${planned.date}, ${planned.time}` : copy.noDate}</dd></div>
        </dl>
      </div>
      <Preview words={words} files={filesOf(post, copy.gone)} now={now} videos={videos} />
    </div>
  );
}

type Answer<T> = T | null | Error | undefined;
type OpenProps = { postId: Id<"posts"> | null; templateId: Id<"captionTemplates"> | null; member: Member; takeIncoming: () => ComposeIncoming | null; onAddress: (address: string) => void; onLoadAgain: () => void };

/** Opens one post, or a new one, and keeps it open: what the server says later never replaces what is on the screen. */
function Open({ postId, templateId, member, takeIncoming, onAddress, onLoadAgain }: OpenProps) {
  const [opened, setOpened] = useState<Opened | "none" | null>(null);
  // Not `useQuery`, which throws: a failure later on must not take the words off the screen.
  // The same object while the ids stay the same: a new one would ask again on every render.
  const queries = useMemo((): RequestForQueries => {
    if (postId) return { post: { query: api.media.posts.get, args: { postId } } };
    return templateId ? { template: { query: api.media.templates.get, args: { templateId } } } : {};
  }, [postId, templateId]);
  const { post, template } = useQueries(queries) as { post?: Answer<ServerPost>; template?: Answer<CaptionTemplate> };

  if (opened === null) {
    if (post instanceof Error) throw post;
    if (template instanceof Error) throw template;
    if (postId) {
      // A Reviewer can read other people's posts, but only the author changes one here.
      if (post === null || (post && !post.mine)) setOpened("none");
      else if (post) setOpened({ stored: { postId, revision: post.revision, status: post.status }, saved: storedContent(post), words: wordsOf(post), files: filesOf(post, copy.gone), note: null });
    } else if (!templateId) setOpened({ stored: null, saved: null, words: emptyWords(), files: [], note: null });
    else if (template !== undefined) {
      const usable = template && !template.archived ? template : null;
      setOpened({ stored: null, saved: null, words: { ...emptyWords(), ...(usable ? templateWords(usable) : {}) }, files: [], note: usable ? null : copy.templateGone });
    }
    return <RowsSkeleton />;
  }
  if (opened === "none") return <NotFound />;
  const live = post && !(post instanceof Error) ? post : null;
  if (opened.stored && editingFor(opened.stored.status) === "closed") return live ? <ClosedPost post={live} member={member} /> : <NotFound />;
  return <Editor opened={opened} live={live} takeIncoming={takeIncoming} linkToMine={linksToMine(member)} onAddress={onAddress} onLoadAgain={onLoadAgain} />;
}

function ComposeScreen() {
  const member = useOutletContext<Member>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const post = params.get("post"), template = params.get("tpl");
  const incoming = useComposeIncoming();
  const given = useRef(false);
  const takeIncoming = useCallback(() => {
    if (given.current) return null;
    given.current = true;
    return incoming;
  }, [incoming]);

  /** The address of the draft that was made on this screen. It is new, but the screen is the same one: any other new address opens a fresh one. */
  const [made, setMade] = useState<string | null>(null);
  const address = `${post ?? ""} ${template ?? ""}`;
  const [open, setOpen] = useState({ address, turn: 0 });
  if (open.address !== address) {
    const same = made !== null && template === null && made === `/compose?post=${post ?? ""}`;
    setOpen({ address, turn: same ? open.turn : open.turn + 1 });
    // Only its first address belongs to this screen. Coming back to it later opens the post again.
    setMade(null);
  }
  const onAddress = useCallback((next: string) => {
    setMade(next);
    void navigate(next, { replace: true });
  }, [navigate]);

  if (post !== null && !looksLikeId(post)) return <NotFound />;
  return (
    <Open
      key={open.turn} postId={post as Id<"posts"> | null} templateId={template !== null && looksLikeId(template) ? template as Id<"captionTemplates"> : null} member={member} takeIncoming={takeIncoming}
      onAddress={onAddress}
      onLoadAgain={() => { setOpen({ address, turn: open.turn + 1 }); }}
    />
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><ComposeScreen /></ScreenBoundary>;
}
