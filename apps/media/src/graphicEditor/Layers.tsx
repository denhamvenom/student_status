import { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Eye, EyeOff, Image as ImageIcon, Lock, LockOpen, Plus, ScanFace, Shield, Slash, Sparkles, Trash2, Type, type LucideIcon } from "lucide-react";
import { MAX_LAYERS } from "../../../../convex/lib/graphicLayers";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import type { FieldValues } from "../../../../convex/lib/mediaFill";
import { graphics as copy, type AddedKind } from "./copy";
import { inOneLine } from "./fill";
import { mayHide } from "./model";

export const LAYER_ICONS: Record<GraphicLayer["kind"], LucideIcon> = { photo: ImageIcon, cutout: ScanFace, bigText: Type, text: Type, shape: Slash, logo: Shield, texture: Sparkles };
const ADDED: readonly AddedKind[] = ["bigText", "text", "shape", "cutout", "logo"];

/** What is on a layer, in a few words. */
function contentOf(layer: GraphicLayer, values: FieldValues, pictureName: (assetId: string) => string | null): string {
  switch (layer.kind) {
    case "photo": case "cutout": return layer.assetId ? pictureName(layer.assetId) ?? copy.photo : copy.noPhoto;
    case "bigText": case "text": return inOneLine(layer.text, values).trim() || copy.noWords;
    case "shape": return `${copy.colors[layer.color]} ${copy.shapeKinds[layer.shape].toLowerCase()}`;
    case "logo": return copy.logos[layer.version];
    case "texture": return `${layer.amount}%`;
    default: { const unreachable: never = layer; throw new Error(`Unknown layer: ${String(unreachable)}`); }
  }
}

function AddLayer({ full, onAdd }: { full: boolean; onAdd: (kind: AddedKind) => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => { if (menu.current) menu.current.open = false; };
  useEffect(() => {
    const away = (event: Event) => { if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false; };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);
  return (
    <details ref={menu} className="insfield" onKeyDown={event => { if (event.key === "Escape" && menu.current?.open) { close(); menu.current.querySelector("summary")?.focus(); event.stopPropagation(); } }}>
      <summary className="btn sm" aria-label={copy.addLayer}><Plus aria-hidden="true" strokeWidth={1.75} />{copy.add}</summary>
      <div className="ins-menu card" role="group" aria-label={copy.addLayer}>
        {full ? <p className="np-quiet">{copy.tooMany(MAX_LAYERS)}</p> : ADDED.map(kind => {
          const Icon = LAYER_ICONS[kind];
          return <button key={kind} type="button" onClick={() => { close(); onAdd(kind); }}><Icon aria-hidden="true" strokeWidth={1.75} />{copy.kinds[kind]}</button>;
        })}
      </div>
    </details>
  );
}

type Props = {
  layers: readonly GraphicLayer[];
  selected: GraphicLayer | null;
  designs: boolean;
  /** What each visible layer still misses, by id. */
  missing: ReadonlyMap<number, string>;
  /** The visible layers when the graphic was opened. */
  shownAtFirst: ReadonlySet<number>;
  /** What the fields become. */
  values: FieldValues;
  pictureName: (assetId: string) => string | null;
  onSelect: (id: number) => void;
  onHide: (layer: GraphicLayer) => void;
  onLock: (layer: GraphicLayer) => void;
  onAdd: (kind: AddedKind) => void;
  onMove: (layer: GraphicLayer, by: 1 | -1) => void;
  onRemove: (layer: GraphicLayer) => void;
};

/** The layers, the top one first. */
export function Layers({ layers, selected, designs, missing, shownAtFirst, values, pictureName, onSelect, onHide, onLock, onAdd, onMove, onRemove }: Props) {
  const list = useRef<HTMLOListElement>(null);
  const place = selected ? layers.indexOf(selected) : -1;
  return (
    <>
      <div className="gt-head"><h3>{copy.panels.layers}</h3>{designs ? <AddLayer full={layers.length >= MAX_LAYERS} onAdd={onAdd} /> : null}</div>
      <ol ref={list} className="gt-layers" tabIndex={-1} aria-label={copy.panels.layers}>
        {[...layers].reverse().map(layer => {
          const Icon = LAYER_ICONS[layer.kind], gap = missing.get(layer.id);
          return (
            <li key={layer.id} className={`gt-layer${layer.id === selected?.id ? " gt-on" : ""}${layer.hidden ? " gt-off" : ""}`}>
              <button type="button" className="gt-layer-main" aria-pressed={layer.id === selected?.id} onClick={() => onSelect(layer.id)}>
                <span className="gt-icon"><Icon aria-hidden="true" strokeWidth={1.75} /></span>
                <span className="gt-layer-words"><strong>{layer.name}</strong><small className={gap ? "gt-missing" : undefined}>{layer.hidden ? copy.hidden : gap ?? contentOf(layer, values, pictureName)}</small></span>
              </button>
              {!mayHide(layer, gap !== undefined, shownAtFirst.has(layer.id)) ? null : (
                <button type="button" className="gt-tool" aria-label={layer.hidden ? copy.show(layer.name) : copy.hide(layer.name)} title={layer.hidden ? copy.show(layer.name) : copy.hide(layer.name)} onClick={() => onHide(layer)}>
                  {layer.hidden ? <EyeOff aria-hidden="true" strokeWidth={1.75} /> : <Eye aria-hidden="true" strokeWidth={1.75} />}
                </button>
              )}
              {designs
                ? <button type="button" className="gt-tool" aria-pressed={layer.locked} aria-label={copy.lock(layer.name)} title={copy.lock(layer.name)} onClick={() => onLock(layer)}>{layer.locked ? <Lock aria-hidden="true" strokeWidth={1.75} /> : <LockOpen aria-hidden="true" strokeWidth={1.75} />}</button>
                : layer.locked ? <span className="gt-tool" role="img" aria-label={copy.lockedByTemplate} title={copy.lockedByTemplate}><Lock aria-hidden="true" strokeWidth={1.75} /></span> : null}
            </li>
          );
        })}
      </ol>
      {designs && selected ? (
        <div className="gt-layer-tools" role="group" aria-label={selected.name}>
          <button type="button" className="btn sm iconbtn" aria-label={copy.moveUp} title={copy.moveUp} aria-disabled={place === layers.length - 1} onClick={() => onMove(selected, 1)}><ChevronUp aria-hidden="true" strokeWidth={1.75} /></button>
          <button type="button" className="btn sm iconbtn" aria-label={copy.moveDown} title={copy.moveDown} aria-disabled={place === 0} onClick={() => onMove(selected, -1)}><ChevronDown aria-hidden="true" strokeWidth={1.75} /></button>
          {selected.locked ? null : <button type="button" className="btn sm quiet-danger" onClick={() => { onRemove(selected); list.current?.focus({ preventScroll: true }); }}><Trash2 aria-hidden="true" strokeWidth={1.75} />{copy.remove}</button>}
        </div>
      ) : null}
    </>
  );
}
