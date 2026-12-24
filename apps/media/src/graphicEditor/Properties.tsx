import { useRef } from "react";
import { LAYER_RANGES, MAX_LAYER_NAME } from "../../../../convex/lib/graphicLayers";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { ChipField, InsertField, type ChipFieldHandle } from "../ChipField";
import { compose } from "../compose/copy";
import type { LayerColor } from "../graphics";
import { graphics as copy } from "./copy";
import { OFFERED_FIELDS, type Gap } from "./fill";
import { LAYER_ICONS } from "./Layers";
import { isPicture, isPlaced, isText, mayChange, placeAt, sizeOf, withoutPicture, type PictureLayer, type TextLayer } from "./model";
import type { PictureView } from "./pictures";

type Change = (next: GraphicLayer, movement?: string) => void;

type SliderProps = { label: string; value: number; min: number; max: number; step?: number; percent?: boolean; onChange: (value: number) => void; onSettle: () => void };
function Slider({ label, value, min, max, step = 1, percent = false, onChange, onSettle }: SliderProps) {
  const shown = percent ? `${value}%` : String(value);
  return (
    <label className="gt-slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={shown} onChange={event => onChange(Number(event.target.value))} onPointerDown={onSettle} onPointerUp={onSettle} onKeyUp={onSettle} onBlur={onSettle} />
      <span className="gt-value" aria-hidden="true">{shown}</span>
    </label>
  );
}

function Choices<Value extends string | number>({ label, options, value, onPick }: { label: string; options: ReadonlyArray<readonly [Value, string]>; value: Value; onPick: (value: Value) => void }) {
  return (
    <div className="gt-group">
      <span className="lbl">{label}</span>
      <div className="seg" role="group" aria-label={label}>
        {options.map(([id, words]) => <button key={id} type="button" aria-pressed={id === value} onClick={() => onPick(id)}>{words}</button>)}
      </div>
    </div>
  );
}

const COLORS: readonly LayerColor[] = ["gold", "purple", "gray", "white", "black"];
function Colors({ label, value, onPick }: { label: string; value: LayerColor; onPick: (color: LayerColor) => void }) {
  return (
    <div className="gt-group">
      <span className="lbl">{label}</span>
      <div className="gt-colors" role="group" aria-label={label}>
        {COLORS.map(color => <button key={color} type="button" className={`gt-color gt-${color}`} aria-pressed={color === value} aria-label={copy.colors[color]} title={copy.colors[color]} onClick={() => onPick(color)} />)}
      </div>
    </div>
  );
}

function Words({ layer, onChange, onSettle }: { layer: TextLayer; onChange: Change; onSettle: () => void }) {
  const box = useRef<ChipFieldHandle>(null);
  return (
    <div className="gt-group" onBlur={onSettle}>
      <div className="fhead"><span id="gt-words-label" className="lbl">{copy.words}</span><InsertField target={layer.name} fields={OFFERED_FIELDS} onPick={field => { onSettle(); box.current?.insert(field); onSettle(); }} /></div>
      <ChipField key={layer.id} ref={box} graphic id="gt-words" labelId="gt-words-label" initial={layer.text} value={layer.text} placeholder={copy.wordsHint} onChange={text => onChange({ ...layer, text }, `words${layer.id}`)} />
    </div>
  );
}

function PictureOf({ layer, view, onReplace, onRemove, onHide, onTryAgain }: { layer: PictureLayer; view: PictureView | undefined; onReplace: () => void; onHide: () => void; onRemove: () => void; onTryAgain: (assetId: string) => void }) {
  const { assetId } = layer;
  if (!assetId) {
    return (
      <div className="row">
        <button type="button" className="btn gt-add" onClick={onReplace}>{layer.kind === "photo" ? copy.addPhoto : copy.addCutout}</button>
        <button type="button" className="np-link" onClick={onHide}>{layer.hidden ? copy.showThis : copy.hideThis}</button>
      </div>
    );
  }
  return (
    <div className="gt-group">
      <span className="lbl">{copy.photo}</span>
      {view?.status === "gone" || view?.status === "failed" ? <p className="form-error" role="alert">{view.message}</p> : <p className="gt-picture-name">{view?.name ?? copy.loadingPicture}</p>}
      <div className="row">
        {view?.status === "failed" ? <button type="button" className="btn sm" onClick={() => onTryAgain(assetId)}>{copy.tryAgain}</button> : null}
        <button type="button" className="btn sm" onClick={onReplace}>{copy.replace}</button>
        <button type="button" className="btn sm" onClick={onRemove}>{copy.removePicture}</button>
      </div>
    </div>
  );
}

/** What a field on this layer misses, and the ways to put it right. */
function GapNote({ gap, missing, locked, onChoose }: { gap: Gap; missing: string | null; locked: boolean; onChoose: Props["onChoose"] }) {
  /** Nothing was chosen yet, so the button says it all. */
  const open = gap.words === compose.missing.chooseEvent || gap.words === compose.missing.chooseSponsor;
  return (
    <div className="gt-gap">
      <p>{open ? missing : gap.words}</p>
      {gap.fix === "sponsor" ? <button type="button" className="btn sm" onClick={() => onChoose("sponsor")}>{compose.missing.chooseSponsor}</button> : null}
      {gap.fix === "date" ? <button type="button" className="btn sm" onClick={() => onChoose("date")}>{copy.changeDate}</button> : null}
      {gap.fix === "event" || gap.fix === "date" ? <button type="button" className="btn sm" onClick={() => onChoose("event")}>{open ? compose.missing.chooseEvent : copy.otherEvent}</button> : null}
      {!open && !locked ? <p>{copy.typeOver}</p> : null}
    </div>
  );
}

/** What only a Reviewer or an Admin changes: how the layer looks, not what is on it. */
function Design({ layer, onChange, onSettle }: { layer: GraphicLayer; onChange: Change; onSettle: () => void }) {
  switch (layer.kind) {
    case "photo":
      return (
        <>
          <Colors label={copy.tint} value={layer.tint} onPick={tint => onChange({ ...layer, tint })} />
          <Slider label={copy.tintAmount} {...LAYER_RANGES.tintAmount} percent value={layer.tintAmount} onChange={tintAmount => onChange({ ...layer, tintAmount }, `tint${layer.id}`)} onSettle={onSettle} />
        </>
      );
    case "shape":
      return (
        <>
          <Choices label={copy.shape} options={[["slash", copy.shapeKinds.slash], ["bar", copy.shapeKinds.bar]]} value={layer.shape} onPick={shape => onChange({ ...layer, shape })} />
          <Colors label={copy.color} value={layer.color} onPick={color => onChange({ ...layer, color })} />
        </>
      );
    case "bigText":
      return (
        <>
          <Choices label={copy.font} options={[["display", copy.fonts.display], ["inter", copy.fonts.inter]]} value={layer.font} onPick={font => onChange({ ...layer, font })} />
          <div className="gt-group">
            <span className="lbl">{copy.style}</span>
            <div className="fchips gt-toggles">
              <button type="button" className="fchip" aria-pressed={layer.outline} onClick={() => onChange({ ...layer, outline: !layer.outline })}>{copy.outline}</button>
              <button type="button" className="fchip" aria-pressed={layer.upper} onClick={() => onChange({ ...layer, upper: !layer.upper })}>{copy.capitals}</button>
            </div>
          </div>
          <Colors label={copy.color} value={layer.color} onPick={color => onChange({ ...layer, color })} />
        </>
      );
    case "text":
      return (
        <>
          <Choices label={copy.weight} options={[[500, copy.weights[500]], [700, copy.weights[700]], [900, copy.weights[900]]]} value={layer.weight} onPick={weight => onChange({ ...layer, weight })} />
          <Choices label={copy.align} options={[["start", copy.aligns.start], ["middle", copy.aligns.middle]]} value={layer.anchor} onPick={anchor => onChange({ ...layer, anchor })} />
          <div className="gt-group">
            <span className="lbl">{copy.style}</span>
            <div className="fchips gt-toggles"><button type="button" className="fchip" aria-pressed={layer.upper} onClick={() => onChange({ ...layer, upper: !layer.upper })}>{copy.capitals}</button></div>
          </div>
          <Slider label={copy.spacing} {...LAYER_RANGES.track} value={layer.track} onChange={track => onChange({ ...layer, track }, `track${layer.id}`)} onSettle={onSettle} />
          <Colors label={copy.color} value={layer.color} onPick={color => onChange({ ...layer, color })} />
        </>
      );
    case "logo": return <Choices label={copy.logo} options={[["white", copy.logos.white], ["black", copy.logos.black]]} value={layer.version} onPick={version => onChange({ ...layer, version })} />;
    case "cutout": return null;
    case "texture": return <Slider label={copy.strength} {...LAYER_RANGES.texture} percent value={layer.amount} onChange={amount => onChange({ ...layer, amount }, `amount${layer.id}`)} onSettle={onSettle} />;
    default: { const unreachable: never = layer; throw new Error(`Unknown layer: ${String(unreachable)}`); }
  }
}

type Props = {
  layer: GraphicLayer | null;
  designs: boolean;
  gap: Gap | null;
  /** The fields without a value: "Missing: event name". */
  missing: string | null;
  views: ReadonlyMap<string, PictureView>;
  onChange: Change;
  onSettle: () => void;
  onReplace: () => void;
  onHide: () => void;
  onTryAgain: (assetId: string) => void;
  onChoose: (row: "event" | "sponsor" | "date") => void;
};

/** Everything about the chosen layer that this person may change. */
export function Properties({ layer, designs, gap, missing, views, onChange, onSettle, onReplace, onHide, onTryAgain, onChoose }: Props) {
  if (!layer) return <p className="gt-none">{copy.chooseLayer}</p>;
  const Icon = LAYER_ICONS[layer.kind];
  const view = isPicture(layer) && layer.assetId ? views.get(layer.assetId) : undefined;
  const picture = isPicture(layer) ? <PictureOf layer={layer} view={view} onReplace={onReplace} onRemove={() => onChange(withoutPicture(layer))} onHide={onHide} onTryAgain={onTryAgain} /> : null;
  const size = sizeOf(layer);
  return (
    <>
      <div className="gt-head"><span className="gt-icon"><Icon aria-hidden="true" strokeWidth={1.75} /></span><h3>{layer.name}</h3></div>
      {layer.locked ? <p className="np-quiet">{designs ? copy.lockedNote : copy.lockedByTemplate}</p> : null}
      {gap && gap.fix !== "rule" && gap.fix !== "picture" && (missing !== null || gap.fix === "event") ? <GapNote gap={gap} missing={missing} locked={layer.locked} onChoose={onChoose} /> : null}
      {gap?.fix === "rule" ? <p className="form-error" role="alert">{gap.words}</p> : null}
      {layer.locked ? (mayChange(layer, assetId => views.get(assetId)?.status === "gone") ? picture : null) : (
        <>
          {isText(layer) ? <Words layer={layer} onChange={onChange} onSettle={onSettle} /> : picture}
          <div className="gt-group">
            {size ? <Slider label={copy.size} min={size.min} max={size.max} percent={size.percent} value={size.value} onChange={value => onChange(size.set(value), `size${layer.id}`)} onSettle={onSettle} /> : null}
            {isPlaced(layer) ? (
              <>
                <Slider label={copy.across} {...LAYER_RANGES.x} step={0.1} value={layer.x} onChange={x => onChange(placeAt(layer, x, layer.y), `across${layer.id}`)} onSettle={onSettle} />
                <Slider label={copy.down} {...LAYER_RANGES.y} step={0.1} value={layer.y} onChange={y => onChange(placeAt(layer, layer.x, y), `down${layer.id}`)} onSettle={onSettle} />
              </>
            ) : null}
            <Slider label={copy.opacity} {...LAYER_RANGES.opacity} percent value={layer.opacity} onChange={opacity => onChange({ ...layer, opacity }, `opacity${layer.id}`)} onSettle={onSettle} />
          </div>
          {designs ? <Design layer={layer} onChange={onChange} onSettle={onSettle} /> : null}
        </>
      )}
      {designs ? (
        <div className="field">
          <label htmlFor="gt-name">{copy.layerName}</label>
          <input id="gt-name" className="inp" value={layer.name} maxLength={MAX_LAYER_NAME} autoComplete="off" onChange={event => onChange({ ...layer, name: event.target.value }, `name${layer.id}`)} onBlur={onSettle} />
        </div>
      ) : null}
    </>
  );
}
