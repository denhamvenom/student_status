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
import { layerNames } from "../graphics/copy";
import { graphics as copy } from "./copy";
import { isPicture, isText } from "./model";

// What the fields on a graphic become, and what still has to be filled before it can be used. The words of a field are the server's own code.

export type Details = { event: PostEvent | null; sponsor: PostSponsor | null; /** "2027-01-02", Central, as the date box holds it. */ date: string; /** The time the post is planned for, while there is one. It counts only on its own day. */ plannedAt: number | null };

/** The words about a student are typed, never looked up, so they are not offered on a graphic. */
export const OFFERED_FIELDS = GRAPHIC_FIELDS.filter(field => !field.startsWith("student."));

/** The day the graphic is made for. A post can't go out in the past, so a passed or unfinished date is today. */
export function postingDay(date: string, now: number): string {
  const today = chicagoDateString(now);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date > today ? date : today;
}

export function valuesFor({ event, sponsor, date, plannedAt }: Details, now: number): FieldValues {
  const day = postingDay(date, now);
  return fieldValues({ event, sponsorName: sponsor?.name ?? null, plannedAt: plannedAt !== null && chicagoDateString(plannedAt) === day ? plannedAt : chicagoMidnight(day), now });
}

const usedFields = (layers: readonly GraphicLayer[]) =>
  layers.filter(layer => !layer.hidden).filter(isText).flatMap(layer => splitGraphicText(layer.text).flatMap(piece => (piece.kind === "field" ? [piece.field] : [])));
/** Only these two count days, so only they are wrong on another day. */
const COUNTING: readonly GraphicField[] = ["event.days", "event.when"];
export const usesPostingDate = (layers: readonly GraphicLayer[]) => usedFields(layers).some(field => COUNTING.includes(field));
/** The day a finished graphic is right for, or null when it is right on any day. */
export const countsFrom = (layers: readonly GraphicLayer[], date: string, now: number) => (usesPostingDate(layers) ? postingDay(date, now) : null);

/** The next event that has not begun. An all-day one counts all through its first day. */
export function nextEvent<Event extends Pick<PostEvent, "startsAt" | "allDay">>(events: readonly Event[], now: number): Event | null {
  const coming = events.filter(event => event.startsAt > now || (event.allDay && chicagoDateString(event.startsAt) === chicagoDateString(now)));
  return coming.sort((a, b) => a.startsAt - b.startsAt).at(0) ?? null;
}

type EventRow = Omit<PostEvent, "eventId"> & { _id: PostEvent["eventId"] };
const LOOKS_AHEAD: readonly GraphicField[] = ["event.date", "event.time", ...COUNTING];
/**
 * The event a graphic starts with, or undefined when none is guessed. A graphic that shows when an event is, is most likely about the next one;
 * one that only names it, as a result does, is about an event that is over. A choice, also of no event, is never guessed over.
 */
export function guessEvent(layers: readonly GraphicLayer[], picked: Partial<Details>, events: readonly EventRow[], now: number): PostEvent | null | undefined {
  if (picked.event !== undefined || !usedFields(layers).some(field => LOOKS_AHEAD.includes(field))) return undefined;
  const next = nextEvent(events, now);
  return next && { eventId: next._id, name: next.name, startsAt: next.startsAt, destination: next.destination, locationType: next.locationType, allDay: next.allDay };
}

/** The list has every event from 60 days back on. An older one can't be looked up in it. */
const LISTED_MS = 59 * 86_400_000;
/** Whether an event was canceled or taken away after it was chosen. */
export const eventGone = (event: PostEvent, events: readonly EventRow[] | undefined, now: number) =>
  events !== undefined && event.startsAt > now - LISTED_MS && !events.some(({ _id }) => _id === event.eventId);

/** Why a layer is not ready, and how it is put right. `rule` is a text that is there but can't be used. `short` is for the layer list, where the words are too long. */
export type Gap = { short?: string; fix: "picture" | "words" | "event" | "date" | "sponsor" | "rule"; words: string };

/** The details an event itself can lack. A day count is missing when the event has begun by the posting date, so there is nothing left to count. */
const EVENT_GAPS: Partial<Record<GraphicField, Gap>> = {
  "event.days": { fix: "date", words: copy.eventGaps.late }, "event.when": { fix: "date", words: copy.eventGaps.late },
  "event.time": { fix: "event", words: copy.eventGaps.noTime }, "event.location": { fix: "event", words: copy.eventGaps.noLocation },
};

/** `away`: the chosen event is not available anymore. */
export function gapOf(layer: GraphicLayer, values: FieldValues, { event, sponsor }: Details, gone: (assetId: string) => boolean, away = false): Gap | null {
  if (isPicture(layer)) {
    // A cut-out is optional: without a picture it is left out of the graphic.
    if (!layer.assetId) return layer.kind === "photo" ? { fix: "picture", words: copy.addPhoto } : null;
    return gone(layer.assetId) ? { fix: "picture", words: copy.replaceGone } : null;
  }
  if (!isText(layer)) return null;
  if (!hasVisibleText(layer.text)) return { fix: "words", words: copy.addWords(layer.name) };
  const problem = layersProblem([layer]);
  if (problem) return { fix: "rule", words: problem };
  if (event && away && usedFields([{ ...layer, hidden: false }]).some(used => used.startsWith("event."))) return { fix: "event", words: copy.eventGaps.gone, short: copy.eventGoneShort };
  const [field] = missingFields([{ ...layer, hidden: false }], values);
  if (!field) return null;
  if (field === "sponsor.name" && !sponsor) return { fix: "sponsor", words: compose.missing.chooseSponsor };
  if (!field.startsWith("event.")) return { fix: "words", words: missingText([field]) };
  return event ? EVENT_GAPS[field] ?? { fix: "event", words: missingText([field]) } : { fix: "event", words: compose.missing.chooseEvent };
}

/** The fields without a value, as a layer says it: "Missing: event name". */
export const missingOn = (layer: GraphicLayer, values: FieldValues): string | null => {
  const missing = missingFields([{ ...layer, hidden: false }], values);
  return missing.length > 0 ? missingText(missing) : null;
};

/** What the layer list says about a layer that is not ready. */
export const listWords = (layer: GraphicLayer, gap: Gap, values: FieldValues) => gap.short ?? missingOn(layer, values) ?? gap.words;

/** Whether a layer that misses something draws nothing at all, so the screen shows where it is. A photo's place is the whole graphic. */
export const drawsNothing = (layer: GraphicLayer, values: FieldValues) => (isText(layer) ? !hasVisibleText(fillGraphicText(layer.text, values).text) : layer.kind === "cutout");

/** The visible layers that draw nothing yet, with the words on their label: what is not ready, and a cut-out without its picture. */
export const emptyPlaces = (layers: readonly GraphicLayer[], values: FieldValues, gone: (assetId: string) => boolean): Map<number, string> =>
  new Map(layers.filter(layer => !layer.hidden && drawsNothing(layer, values) && !(layer.kind === "cutout" && layer.assetId && !gone(layer.assetId))).map(layer => [layer.id, missingOn(layer, values) ?? layer.name]));

/** The post the graphic goes back to. */
export type Into = { type: PostType; files: number };

/** New post would cut a graphic of the wrong shape, and has no room for one in a Reel or a full Post. */
export function fitProblem(aspect: GraphicAspect, into: Into | null): string | null {
  switch (into?.type) {
    case undefined: return null;
    case "reel": return copy.fit.reel;
    case "story": return aspect === "9:16" ? null : copy.fit.story;
    case "post": return into!.files >= maxFiles("post") ? copy.fit.full(maxFiles("post")) : aspect === "9:16" ? copy.fit.post : null;
  }
}

const SHAPES: readonly GraphicAspect[] = ["4:5", "1:1", "9:16"];
/** Whether no shape would do, so the post itself has to change first. */
export const fixedInPost = (into: Into | null) => SHAPES.every(aspect => fitProblem(aspect, into) !== null);

/** The graphics that fit the post first; the rest keep their order. */
export const fittingFirst = <Graphic extends { aspect: GraphicAspect }>(graphics: readonly Graphic[], into: Into | null): Graphic[] => {
  const fits = ({ aspect }: Graphic) => (aspect === "9:16") === (into?.type === "story");
  return into ? [...graphics.filter(fits), ...graphics.filter(graphic => !fits(graphic))] : [...graphics];
};

const { samples } = copy;
/** What a person types on the starters. */
const TYPED: Partial<Record<string, string>> = { [layerNames.score]: samples.score, [layerNames.opponent]: samples.opponent };
/** For the drawing on a card. An empty text shows a sample on a starter and else its layer's name, so a card never looks broken. */
export function cardLayers(layers: readonly GraphicLayer[], starter: boolean): GraphicLayer[] {
  return layers.map(layer => (isText(layer) && !hasVisibleText(layer.text) ? { ...layer, text: (starter ? TYPED[layer.name] : undefined) ?? layer.name } : layer));
}
/** The fields on a card: samples, and a name where there is no sample. */
export const CARD_VALUES: FieldValues = {
  ...fieldNames, ...fieldValues({ event: null, sponsorName: null, plannedAt: null, now: 0 }),
  "event.name": samples.event, "event.date": samples.date, "event.time": samples.time, "event.days": samples.days, "event.when": samples.when,
};

/** A text for the layer list, as it will be on the graphic. A field without a value shows its name. */
export const inOneLine = (text: string, values: FieldValues) => fillGraphicText(text, { ...fieldNames, ...values }).text;
