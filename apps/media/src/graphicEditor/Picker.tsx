import { useEffect, useRef, useState, type RefObject } from "react";
import { useConvex, useMutation } from "convex/react";
import { Archive, ArrowLeft } from "lucide-react";
import { Link } from "react-router";
import { useStore } from "zustand";
import { api } from "../../../../convex/_generated/api";
import { CANVAS_HEIGHTS, CANVAS_WIDTH } from "../../../../convex/lib/graphicLayers";
import type { GraphicAspect, GraphicLayer } from "../../../../convex/lib/mediaValidators";
import type { StaffRole } from "../access";
import { dialogs, loading } from "../copy";
import { messageFor } from "../errors";
import { drawPreview, STARTER_GRAPHICS } from "../graphics";
import type { useToasts } from "../Toasts";
import { graphics as copy } from "./copy";
import type { ForPost } from "./forPost";
import { CARD_VALUES, cardLayers, fittingFirst } from "./fill";
import type { TeamTemplate } from "./GraphicTab";
import { mayDesign, pictureUses } from "./model";
import { createPictures } from "./pictures";
import { pictureWork } from "./server";

/** True from the first time the element comes near the screen. */
function useSeen(element: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!element.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setSeen(true); observer.disconnect(); } }, { rootMargin: "120px" });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element]);
  return seen;
}

/** The tallest a drawing gets on a card, in CSS pixels. */
const CARD_HEIGHT = 140;
const NO_PICTURES: ReadonlyMap<string, ImageBitmap> = new Map();

/** The real drawing, small. Its pictures are opened for the drawing only: the canvas keeps what was drawn. */
function CardDrawing({ aspect, layers, starter }: { aspect: GraphicAspect; layers: readonly GraphicLayer[]; starter: boolean }) {
  const convex = useConvex();
  const canvas = useRef<HTMLCanvasElement>(null);
  const seen = useSeen(canvas);
  /** Drawn with its pictures. Letting go of them must not draw the card again without them. */
  const finished = useRef(false);
  const [pictures] = useState(() => createPictures(pictureWork(convex)));
  const { views } = useStore(pictures.store);
  const uses = pictureUses(layers.filter(layer => !layer.hidden));
  const settled = uses.size > 0 && [...uses.keys()].every(id => (views.get(id)?.status ?? "loading") !== "loading");

  useEffect(() => { pictures.start(); return () => pictures.stop(); }, [pictures]);
  useEffect(() => {
    if (!seen || !canvas.current || finished.current) return;
    const target = canvas.current;
    let stale = false;
    const draw = async () => {
      const graphic = { aspect, layers: cardLayers(layers, starter), values: CARD_VALUES };
      try {
        await drawPreview(target, graphic, settled ? pictures.open : NO_PICTURES);
        if (stale) return;
        finished.current = settled;
        pictures.want(settled ? new Map() : pictureUses(layers.filter(layer => !layer.hidden)));
      } catch (error) { console.warn("A graphic card could not be drawn.", error instanceof Error ? error.name : typeof error); }
    };
    // After the screen has been shown, and each card on its own, so many cards never hold up a tap.
    const timer = window.setTimeout(() => { void draw(); }, 0);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [seen, pictures, aspect, layers, starter, settled]);

  const width = CARD_HEIGHT * CANVAS_WIDTH / CANVAS_HEIGHTS[aspect] * Math.min(window.devicePixelRatio || 1, 2);
  return <canvas ref={canvas} aria-hidden="true" width={Math.round(width)} height={Math.round(width * CANVAS_HEIGHTS[aspect] / CANVAS_WIDTH)} />;
}

function Card({ to, name, aspect, layers, starter = false, onArchive }: { to: string; name: string; aspect: GraphicAspect; layers: readonly GraphicLayer[]; starter?: boolean; onArchive?: () => void }) {
  return (
    <li className="gt-card">
      <Link className="gt-card-pick" to={to}>
        <span className="gt-thumb"><CardDrawing aspect={aspect} layers={layers} starter={starter} /></span>
        <span className="gt-card-words"><strong>{name}</strong><small>{copy.shapes[aspect]}</small></span>
      </Link>
      {onArchive ? <button type="button" className="gt-card-archive" aria-label={copy.archiveNamed(name)} title={copy.archiveNamed(name)} onClick={onArchive}><Archive aria-hidden="true" strokeWidth={1.75} /></button> : null}
    </li>
  );
}

type Props = { templates: TeamTemplate[] | Error | undefined; post: ForPost | null; role: StaffRole; addressOf: (graphic: string) => string; show: ReturnType<typeof useToasts>["show"] };

export function Picker({ templates, post, role, addressOf, show }: Props) {
  const archive = useMutation(api.media.graphicTemplates.archive);
  const restore = useMutation(api.media.graphicTemplates.restore);

  async function undo(templateId: TeamTemplate["_id"], expectedRevision: number) {
    // No message when it works: the card is back, which is the confirmation.
    try { await restore({ templateId, expectedRevision }); } catch (error) { show(messageFor(error, copy.restoreFailed), "error"); }
  }
  async function remove({ _id: templateId, name, revision }: TeamTemplate) {
    try {
      const now = await archive({ templateId, expectedRevision: revision });
      show(copy.archived(name), "ok", { label: dialogs.undo, run: () => { void undo(templateId, now); } });
    } catch (error) { show(messageFor(error, copy.archiveFailed), "error"); }
  }

  let team;
  if (templates === undefined) team = <p className="np-quiet" role="status">{loading}</p>;
  else if (templates instanceof Error) team = <p className="form-error" role="alert">{copy.loadFailed}</p>;
  else if (templates.length > 0) {
    team = (
      <ul className="gt-cards" aria-labelledby="gt-team">
        {fittingFirst(templates, post).map(row => <Card key={row.versionId} to={addressOf(row._id)} name={row.name} aspect={row.aspect} layers={row.layers} onArchive={mayDesign(role) ? () => { void remove(row); } : undefined} />)}
      </ul>
    );
  }
  return (
    <div className="gt-picker">
      {post ? <Link className="np-link gt-back" to={`/compose?post=${post.postId}`}><ArrowLeft aria-hidden="true" strokeWidth={1.75} />{copy.backToPost}</Link> : null}
      <h2 id="gt-starters" className="np-head">{copy.starters}</h2>
      <ul className="gt-cards" aria-labelledby="gt-starters">
        {fittingFirst(STARTER_GRAPHICS, post).map(({ id, name, aspect, layers }) => <Card key={id} to={addressOf(id)} name={name} aspect={aspect} layers={layers} starter />)}
      </ul>
      {team ? <><h2 id="gt-team" className="np-head">{copy.team}</h2>{team}</> : null}
    </div>
  );
}
