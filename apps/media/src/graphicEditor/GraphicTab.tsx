import { useMemo, useState } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useNavigate, useOutletContext, useSearchParams } from "react-router";
import { api } from "../../../../convex/_generated/api";
import type { Member } from "../accessRefusal";
import { EmptyState } from "../components";
import { editingFor, looksLikeId, wordsOf, type ServerPost } from "../compose/post";
import { STARTER_GRAPHICS } from "../graphics";
import { RowsSkeleton } from "../Skeleton";
import { useToasts } from "../Toasts";
import { graphics as copy } from "./copy";
import { Editor, type ForPost } from "./Editor";
import { opened, type Work } from "./model";
import { Picker } from "./Picker";
import type { Source } from "./session";

// Graphic templates: the cards, and the editor of the one that was picked. The address holds both the pick and the post it is for, so Back works.

export type TeamTemplate = FunctionReturnType<typeof api.media.graphicTemplates.list>[number];
type Answer<T> = T | Error | undefined;

/** The post is used only by its author, and only while it can be edited. Any other means a new post. */
function forPost(post: ServerPost | null | Error): ForPost | null {
  if (!post || post instanceof Error || !post.mine || editingFor(post.status) === "closed") return null;
  const { event, sponsor, date } = wordsOf(post);
  return { postId: post.id, type: post.type, files: post.items.length, event, sponsor, date };
}

type Found = { source: Source; work: Work };

function find(id: string, templates: Answer<TeamTemplate[]>): Found | null | undefined {
  const starter = STARTER_GRAPHICS.find(graphic => graphic.id === id);
  if (starter) return { source: { name: starter.name, team: null }, work: opened(starter.aspect, starter.layers) };
  if (!templates) return undefined;
  if (templates instanceof Error) throw templates;
  const row = templates.find(template => template._id === id);
  return row ? { source: { name: row.name, team: { templateId: row._id, versionId: row.versionId, revision: row.revision } }, work: opened(row.aspect, row.layers) } : null;
}

type OpenProps = { id: string; templates: Answer<TeamTemplate[]>; post: ForPost | null; all: string; show: ReturnType<typeof useToasts>["show"]; onMade: (id: string) => void };

/** Opens one graphic and keeps it open: a template that others change or archive meanwhile stays as it is on this screen. */
function Open({ id, templates, post, all, show, onMade }: OpenProps) {
  const { role } = useOutletContext<Member>();
  const [open, setOpen] = useState<Found | "none" | null>(null);
  if (open === null) {
    const found = find(id, templates);
    if (found !== undefined) setOpen(found ?? "none");
    return <RowsSkeleton />;
  }
  if (open === "none") return <EmptyState title={copy.gone} note={copy.goneNote} action={{ label: copy.all, to: all }} />;
  return <Editor {...open} role={role} post={post} all={all} show={show} onMade={onMade} />;
}

export function GraphicTab() {
  const { role } = useOutletContext<Member>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { show, region } = useToasts();
  const chosen = params.get("graphic"), postParam = params.get("post");
  const postId = postParam && looksLikeId(postParam) ? postParam : null;

  // Not `useQuery`, which throws: a failure later on must not take the graphic off the screen.
  const queries = useMemo((): RequestForQueries => ({
    templates: { query: api.media.graphicTemplates.list, args: {} },
    ...(postId ? { post: { query: api.media.posts.get, args: { postId } } } : {}),
  }), [postId]);
  const answers = useQueries(queries) as { templates: Answer<TeamTemplate[]>; post?: Answer<ServerPost | null> };

  const address = (graphic: string | null) => `/templates?${new URLSearchParams({ tab: "graphic", ...(postParam ? { post: postParam } : {}), ...(graphic ? { graphic } : {}) }).toString()}`;
  /** The template that was made on this screen. Its address is new, but the editor stays: any other new address opens a fresh one. */
  const [made, setMade] = useState<string | null>(null);
  const [open, setOpen] = useState({ graphic: chosen, turn: 0 });
  if (open.graphic !== chosen) setOpen({ graphic: chosen, turn: chosen !== null && chosen === made ? open.turn : open.turn + 1 });

  if (postId && answers.post === undefined) return <RowsSkeleton />;
  const post = forPost(answers.post ?? null);
  return (
    <>
      {chosen === null
        ? <Picker templates={answers.templates} post={post} role={role} addressOf={address} show={show} />
        : <Open key={open.turn} id={chosen} templates={answers.templates} post={post} all={address(null)} show={show} onMade={id => { setMade(id); void navigate(address(id), { replace: true }); }} />}
      {region}
    </>
  );
}
