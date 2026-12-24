import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { CANVAS_HEIGHTS, CANVAS_WIDTH } from "../../../../convex/lib/graphicLayers";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { drawPreview, type Graphic, type LayerBoxes } from "../graphics";
import { graphics as copy } from "./copy";
import { dragBy, isPlaced, layerAt, nudge, type Placed } from "./model";
import { createPainter } from "./painter";

// The drawing, and choosing and moving layers on it. Only the chosen layer catches a finger, so the page still scrolls from anywhere else.

type Drawing = { graphic: Graphic; pictures: ReadonlyMap<string, ImageBitmap>; width: number };
/** What a press began with. `layer` is there when the press can move it. */
type Press = { x: number; y: number; at: { x: number; y: number }; layer: Placed | null; reselect: boolean; moved: boolean };

const DRAG_FROM = 3, TAP_WITHIN = 10;

type Props = {
  name: string;
  graphic: Graphic;
  pictures: ReadonlyMap<string, ImageBitmap>;
  /** Changes whenever a picture was opened or closed. */
  picturesNow: unknown;
  selected: GraphicLayer | null;
  /** Whether the chosen layer may be moved. */
  movable: boolean;
  /** Layers that draw nothing yet, with what they miss. */
  empty: ReadonlyMap<number, string>;
  onSelect: (id: number | null) => void;
  onMove: (layer: Placed, movement: string) => void;
  onSettle: () => void;
};

export function Artwork({ name, graphic, pictures, picturesNow, selected, movable, empty, onSelect, onMove, onSettle }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [boxes, setBoxes] = useState<LayerBoxes>(() => new Map());
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [said, setSaid] = useState("");
  const press = useRef<Press | null>(null);
  const presses = useRef(0);
  const [dragging, setDragging] = useState(false);

  const [painter] = useState(() => createPainter<Drawing>(async drawing => {
    const target = canvas.current;
    if (!target) return;
    try {
      if (target.width !== drawing.width) target.width = drawing.width;
      const drawn = await drawPreview(target, drawing.graphic, drawing.pictures);
      if (drawn) setBoxes(drawn);
      setFailed(false);
    } catch (error) {
      console.warn("The graphic could not be drawn.", error instanceof Error ? error.name : typeof error);
      setFailed(true);
    }
  }));
  useEffect(() => { painter.start(); return () => painter.stop(); }, [painter]);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.min(CANVAS_WIDTH, Math.round(entry.contentRect.width * (window.devicePixelRatio || 1)))));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (width > 0) painter.ask({ graphic, pictures, width }); }, [painter, graphic, pictures, picturesNow, width, attempt]);

  const height = CANVAS_HEIGHTS[graphic.aspect];
  const pointOf = (event: PointerEvent) => {
    const { left, top, width: wide, height: tall } = frame.current!.getBoundingClientRect();
    return { x: ((event.clientX - left) / wide) * CANVAS_WIDTH, y: ((event.clientY - top) / tall) * height };
  };

  function onPointerDown(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    const at = pointOf(event), onChosen = event.target instanceof Element && event.target.closest(".gt-chosen") !== null;
    let layer = onChosen && movable && selected && isPlaced(selected) ? selected : null;
    // A mouse can take any layer and move it at once. A finger chooses first, because it may be about to scroll.
    if (!onChosen && event.pointerType === "mouse") {
      const id = layerAt(graphic.layers, boxes, at.x, at.y), hit = graphic.layers.find(other => other.id === id);
      onSelect(id);
      layer = hit && isPlaced(hit) ? hit : null;
    }
    if (layer) frame.current?.setPointerCapture(event.pointerId);
    presses.current++;
    press.current = { x: event.clientX, y: event.clientY, at, layer, reselect: onChosen || event.pointerType !== "mouse", moved: false };
  }
  function onPointerMove(event: PointerEvent) {
    const now = press.current;
    if (!now?.layer || !frame.current) return;
    const x = event.clientX - now.x, y = event.clientY - now.y;
    if (!now.moved && Math.hypot(x, y) <= DRAG_FROM) return;
    now.moved = true;
    setDragging(true);
    const { width: wide, height: tall } = frame.current.getBoundingClientRect();
    onMove(dragBy(now.layer, (x / wide) * 100, (y / tall) * 100), `drag${presses.current}`);
  }
  function onPointerUp(event: PointerEvent) {
    const now = press.current;
    press.current = null;
    setDragging(false);
    if (!now) return;
    if (now.moved) onSettle();
    else if (now.reselect && Math.hypot(event.clientX - now.x, event.clientY - now.y) < TAP_WITHIN) onSelect(layerAt(graphic.layers, boxes, now.at.x, now.at.y));
  }
  /** The browser took the touch, to scroll. */
  function onPointerCancel() {
    if (press.current?.moved) onSettle();
    press.current = null;
    setDragging(false);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || !selected || !movable || !isPlaced(selected)) return;
    const next = nudge(selected, event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    onMove(next, `keys${selected.id}`);
    setSaid(copy.position(next.name, next.x, next.y));
  }

  const placeOf = (id: number) => {
    const box = boxes.get(id);
    return box && { left: `${(box.x / CANVAS_WIDTH) * 100}%`, top: `${(box.y / height) * 100}%`, width: `${(box.width / CANVAS_WIDTH) * 100}%`, height: `${(box.height / height) * 100}%` };
  };
  const chosenAt = selected && !selected.hidden ? placeOf(selected.id) : undefined;
  return (
    <>
      <div
        ref={frame} className="gt-art" role="group" tabIndex={0} aria-label={name} aria-describedby="gt-help" style={{ aspectRatio: `${CANVAS_WIDTH} / ${height}`, "--gt-ratio": CANVAS_WIDTH / height } as React.CSSProperties}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onKeyDown={onKeyDown} onKeyUp={onSettle}
      >
        <canvas ref={canvas} role="img" aria-label={name} />
        {[...empty].map(([id, words]) => { const at = placeOf(id); return at ? <span key={id} className="gt-empty" style={at} aria-hidden="true"><span>{words}</span></span> : null; })}
        {dragging && selected && isPlaced(selected) && selected.x === 50 ? <span className="gt-center" aria-hidden="true" /> : null}
        {chosenAt ? <span className={movable ? "gt-chosen gt-movable" : "gt-chosen"} style={chosenAt} aria-hidden="true" /> : null}
      </div>
      <p id="gt-help" className="sr">{copy.help}</p>
      <p className="sr" role="status">{said}</p>
      {failed ? <p className="gt-failed" role="alert"><span className="form-error">{copy.drawFailed}</span><button type="button" className="btn sm" onClick={() => setAttempt(count => count + 1)}>{copy.tryAgain}</button></p> : null}
    </>
  );
}
