import type { GraphicField } from "../../../../convex/lib/mediaFields";
import type { GraphicAspect, GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { layerNames as names, starterTitles as titles, starterWords as words } from "./copy";

// The graphics everyone starts from. Photo and cut-out layers have no picture, and what only a person can know (score, opponent) starts empty.

export type StarterGraphic = { id: string; name: string; aspect: GraphicAspect; layers: readonly GraphicLayer[] };

type Kind = GraphicLayer["kind"];
/** What a layer may leave out here: it is shown at full strength, visible and unlocked, unless it says so. */
type Optional = "opacity" | "hidden" | "locked";
type Draft<K extends Kind = Kind> = K extends Kind ? Omit<Extract<GraphicLayer, { kind: K }>, "id" | Optional> & Partial<Pick<GraphicLayer, Optional>> : never;
const layers = (drafts: readonly Draft[]) => drafts.map((draft, index): GraphicLayer => ({ id: index + 1, opacity: 100, hidden: false, locked: false, ...draft }));

/** `fieldToken` in mediaFields.ts takes only the caption fields, without the days to go. */
const field = (key: GraphicField) => `{{${key}}}`;

export const STARTER_GRAPHICS: readonly StarterGraphic[] = [
  {
    id: "result", name: titles.result, aspect: "4:5",
    layers: layers([
      // Under the photo, so the purple letter can be read before there is one.
      { kind: "shape", name: names.lightBackdrop, shape: "bar", color: "white", x: 50, y: 50, width: 1080, height: 1920, scale: 100, locked: true },
      { kind: "photo", name: names.photo, tint: "white", tintAmount: 0 },
      { kind: "shape", name: names.goldSlash, shape: "slash", color: "gold", x: 81, y: 23, width: 150, height: 560, scale: 100, locked: true },
      { kind: "bigText", name: names.bigLetter, text: words.w, font: "display", outline: false, upper: false, size: 1120, color: "purple", x: 50, y: 45 },
      // Behind the cut-out, so the light words and logo below can be read with and without one.
      // Two strips that look like one: places are a share of the height, so on a Story the opponent line stands above the first one.
      { kind: "shape", name: names.darkStrip, shape: "bar", color: "gray", x: 50, y: 88, width: 1080, height: 470, scale: 100, locked: true },
      { kind: "shape", name: names.darkStrip, shape: "bar", color: "gray", x: 50, y: 75.5, width: 1080, height: 132, scale: 100, locked: true },
      { kind: "cutout", name: names.cutout, x: 50, y: 100, scale: 100 },
      { kind: "text", name: names.opponent, text: "", weight: 700, upper: true, track: 6, anchor: "middle", size: 28, color: "white", x: 50, y: 73.4 },
      { kind: "bigText", name: names.score, text: "", font: "display", outline: false, upper: false, size: 170, color: "gold", x: 50, y: 80.5 },
      { kind: "text", name: names.eventName, text: field("event.name"), weight: 700, upper: false, track: 1, anchor: "middle", size: 32, color: "white", x: 50, y: 87.5 },
      { kind: "logo", name: names.logo, version: "white", size: 120, x: 50, y: 94.6, locked: true },
      { kind: "texture", name: names.grain, amount: 45 },
    ]),
  },
  {
    id: "match-day", name: titles.matchDay, aspect: "4:5",
    layers: layers([
      { kind: "photo", name: names.photo, tint: "purple", tintAmount: 20 },
      // The dark strips keep the words readable on a bright photo. They let some of it through.
      { kind: "shape", name: names.darkStripTop, shape: "bar", color: "gray", x: 50, y: 27.5, width: 1080, height: 743, scale: 100, opacity: 65, locked: true },
      { kind: "bigText", name: names.outlineWord, text: words.match, font: "display", outline: true, upper: false, size: 330, color: "white", x: 50, y: 21, opacity: 85 },
      { kind: "bigText", name: names.bigWord, text: words.day, font: "display", outline: false, upper: false, size: 420, color: "gold", x: 50, y: 42 },
      { kind: "shape", name: names.goldStrip, shape: "bar", color: "gold", x: 50, y: 96.4, width: 1080, height: 98, scale: 100, locked: true },
      { kind: "cutout", name: names.cutout, x: 64, y: 93.2, scale: 72 },
      { kind: "shape", name: names.darkStrip, shape: "bar", color: "gray", x: 25, y: 77.5, width: 540, height: 170, scale: 100, opacity: 75, locked: true },
      { kind: "text", name: names.startTime, text: field("event.time"), weight: 900, upper: true, track: 0, anchor: "start", size: 84, color: "white", x: 6.5, y: 76 },
      { kind: "text", name: names.date, text: field("event.date"), weight: 700, upper: true, track: 3, anchor: "start", size: 28, color: "white", x: 6.5, y: 81.5 },
      { kind: "text", name: names.eventName, text: field("event.name"), weight: 900, upper: true, track: 4, anchor: "middle", size: 32, color: "gray", x: 50, y: 96.4 },
      { kind: "logo", name: names.logo, version: "white", size: 116, x: 89, y: 7, locked: true },
      { kind: "texture", name: names.grain, amount: 40 },
    ]),
  },
  {
    id: "countdown", name: titles.countdown, aspect: "9:16",
    layers: layers([
      { kind: "photo", name: names.photo, tint: "purple", tintAmount: 45 },
      // The dark strips keep the words readable on a bright photo. They let some of it through.
      { kind: "shape", name: names.darkStripTop, shape: "bar", color: "purple", x: 50, y: 25, width: 1080, height: 960, scale: 100, opacity: 65, locked: true },
      { kind: "shape", name: names.darkStrip, shape: "bar", color: "purple", x: 50, y: 88.75, width: 1080, height: 432, scale: 100, opacity: 80, locked: true },
      { kind: "shape", name: names.goldSlash, shape: "slash", color: "gold", x: 87.4, y: 6.4, width: 96, height: 246, scale: 100, locked: true },
      { kind: "text", name: names.label, text: words.daysUntil, weight: 900, upper: false, track: 14, anchor: "middle", size: 42, color: "white", x: 50, y: 12 },
      // Under the number, which it would hide on a shorter graphic.
      { kind: "cutout", name: names.cutout, x: 64, y: 77.5, scale: 56 },
      { kind: "bigText", name: names.daysToGo, text: field("event.days"), font: "display", outline: false, upper: false, size: 800, color: "gold", x: 50, y: 32 },
      { kind: "text", name: names.eventName, text: field("event.name"), weight: 900, upper: true, track: 0, anchor: "middle", size: 62, color: "white", x: 50, y: 81 },
      { kind: "text", name: names.dateAndTime, text: `${field("event.date")} · ${field("event.time")}`, weight: 500, upper: false, track: 0, anchor: "middle", size: 34, color: "white", x: 50, y: 84.6, opacity: 85 },
      { kind: "logo", name: names.logo, version: "white", size: 140, x: 50, y: 92.8, locked: true },
      { kind: "texture", name: names.grain, amount: 35 },
    ]),
  },
  {
    id: "sponsor", name: titles.sponsor, aspect: "1:1",
    layers: layers([
      { kind: "photo", name: names.photo, tint: "purple", tintAmount: 70 },
      { kind: "bigText", name: names.bigWord, text: words.thanks, font: "display", outline: false, upper: false, size: 330, color: "gold", x: 50, y: 31 },
      { kind: "text", name: names.label, text: words.thankYouTo, weight: 700, upper: false, track: 10, anchor: "middle", size: 28, color: "white", x: 50, y: 56 },
      { kind: "text", name: names.sponsorName, text: field("sponsor.name"), weight: 900, upper: true, track: 0, anchor: "middle", size: 64, color: "white", x: 50, y: 63 },
      { kind: "shape", name: names.goldBar, shape: "bar", color: "gold", x: 50, y: 69.5, width: 140, height: 8, scale: 100, locked: true },
      { kind: "text", name: names.thankYouLine, text: words.forSupporting(field("team.number")), weight: 500, upper: false, track: 0, anchor: "middle", size: 34, color: "white", x: 50, y: 76.5 },
      { kind: "logo", name: names.logo, version: "white", size: 130, x: 50, y: 88.5, locked: true },
      { kind: "texture", name: names.grain, amount: 30 },
    ]),
  },
];
