import { layersProblem } from "../../../../convex/lib/graphicLayers";
import { fieldValues, fillGraphicText, type FieldValues } from "../../../../convex/lib/mediaFill";
import { GRAPHIC_FIELDS, hasVisibleText, splitGraphicText, type GraphicField } from "../../../../convex/lib/mediaFields";
import { missingText } from "../../../../convex/lib/mediaPost";
import type { GraphicAspect, GraphicLayer, PostType } from "../../../../convex/lib/mediaValidators";
import { chicagoDateString, chicagoMidnight } from "../../../../shared/chicago-time";
import { compose } from "../compose/copy";
import { maxFiles, type PostEvent, type PostSponsor } from "../compose/post";
import { fieldNames } from "../copy";
import { missingFields } from "../graphics";
import { graphics as copy } from "./copy";
import { isPicture, isText } from "./model";

// What the fields on a graphic become, and what still has to be filled before it can be used. The words of a field are the server's own code.

export type Details = { event: PostEvent | null; sponsor: PostSponsor | null; /** "2027-01-02", Central, as the date box holds it. */ date: string };

/** The words about a student are typed, never looked up, so they are not offered on a graphic. */
export const OFFERED_FIELDS = GRAPHIC_FIELDS.filter(field => !field.startsWith("student."));

/** The day the graphic is made for. A post can't go out in the past, so a passed or unfinished date is today. */
export function postingDay(date: string, now: number): string {
  const today = chicagoDateString(now);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date > today ? date : today;
}

export const valuesFor = ({ event, sponsor, date }: Details, now: number): FieldValues =>
  fieldValues({ event, sponsorName: sponsor?.name ?? null, plannedAt: chicagoMidnight(postingDay(date, now)), now });

const usedFields = (layers: readonly GraphicLayer[]) =>
  layers.filter(layer => !layer.hidden).filter(isText).flatMap(layer => splitGraphicText(layer.text).flatMap(piece => (piece.kind === "field" ? [piece.field] : [])));
export const usesEvent = (layers: readonly GraphicLayer[]) => usedFields(layers).some(field => field.startsWith("event."));
/** Only these two count days, so only they are wrong on another day. */
export const usesPostingDate = (layers: readonly GraphicLayer[]) => usedFields(layers).some(field => field === "event.days" || field === "event.when");

/** The next event that has not begun. An all-day one counts all through its first day. */
export function nextEvent<Event extends Pick<PostEvent, "startsAt" | "allDay">>(events: readonly Event[], now: number): Event | null {
  const coming = events.filter(event => event.startsAt > now || (event.allDay && chicagoDateString(event.startsAt) === chicagoDateString(now)));
  return coming.sort((a, b) => a.startsAt - b.startsAt).at(0) ?? null;
}

/** Why a layer is not ready, in a few words, and how it is put right. `rule` is a text that is there but can't be used. */
export type Gap = { fix: "picture" | "words" | "event" | "sponsor" | "rule"; words: string };

export function gapOf(layer: GraphicLayer, values: FieldValues, { event, sponsor }: Details, gone: (assetId: string) => boolean): Gap | null {
  if (isPicture(layer)) {
    if (!layer.assetId) return { fix: "picture", words: layer.kind === "photo" ? copy.addPhoto : copy.addCutout };
    return gone(layer.assetId) ? { fix: "picture", words: copy.replaceGone } : null;
  }
  if (!isText(layer)) return null;
  if (!hasVisibleText(layer.text)) return { fix: "words", words: copy.addWords(layer.name) };
  const problem = layersProblem([layer]);
  if (problem) return { fix: "rule", words: problem };
  const [field] = missingFields([{ ...layer, hidden: false }], values);
  if (!field) return null;
  if (field === "sponsor.name" && !sponsor) return { fix: "sponsor", words: compose.missing.chooseSponsor };
  if (field.startsWith("event.") && !event) return { fix: "event", words: compose.missing.chooseEvent };
  // The event has no such detail (an all-day event has no start time), or it has begun: another event, or typed words.
  return { fix: field.startsWith("event.") ? "event" : "words", words: missingText([field]) };
}

/** The fields without a value, as a layer says it: "Missing: event name". */
export const missingOn = (layer: GraphicLayer, values: FieldValues): string | null => {
  const missing = missingFields([{ ...layer, hidden: false }], values);
  return missing.length > 0 ? missingText(missing) : null;
};

/** Whether a layer that misses something draws nothing at all, so the screen shows where it is. A photo's place is the whole graphic. */
export const drawsNothing = (layer: GraphicLayer, values: FieldValues) => (isText(layer) ? !hasVisibleText(fillGraphicText(layer.text, values).text) : layer.kind === "cutout");

/** The post the graphic goes back to. */
export type Into = { type: PostType; files: number };

/** New post would cut a graphic of the wrong shape, and has no room for one in a Reel or a full Post. */
export function fitProblem(aspect: GraphicAspect, into: Into | null): string | null {
  switch (into?.type) {
    case undefined: return null;
    case "reel": return copy.fit.reel;
    case "story": return aspect === "9:16" ? null : copy.fit.story;
    case "post": return aspect === "9:16" ? copy.fit.post : into!.files >= maxFiles("post") ? copy.fit.full(maxFiles("post")) : null;
  }
}

/** The graphics that fit the post first; the rest keep their order. */
export const fittingFirst = <Graphic extends { aspect: GraphicAspect }>(graphics: readonly Graphic[], into: Into | null): Graphic[] => {
  const fits = ({ aspect }: Graphic) => (aspect === "9:16") === (into?.type === "story");
  return into ? [...graphics.filter(fits), ...graphics.filter(graphic => !fits(graphic))] : [...graphics];
};

/** For the drawing on a card: a field shows its name and an empty text its layer's name, so a card never looks broken. */
export function cardLayers(layers: readonly GraphicLayer[]): GraphicLayer[] {
  return layers.map(layer => (isText(layer) && !hasVisibleText(layer.text) ? { ...layer, text: layer.name } : layer));
}
export const CARD_VALUES: FieldValues = { ...fieldNames, ...fieldValues({ event: null, sponsorName: null, plannedAt: null, now: 0 }) };

/** A text in one line for the layer list, with its fields by name. */
export const inOneLine = (text: string) => splitGraphicText(text).map(piece => (piece.kind === "field" ? fieldNames[piece.field satisfies GraphicField] : piece.text)).join("");
