import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { id, kickoff, settled } from "../compose/testing";
import type { ServerPost } from "../compose/post";
import { STARTER_GRAPHICS } from "../graphics";
import { OfflineError, whileOnline } from "./connection";
import { countsFrom, eventGone, gapOf, guessEvent, inOneLine, listWords, valuesFor, type Details } from "./fill";
import { forPost } from "./forPost";
import { inSight, labelAt, placeLabels } from "./labels";
import { hasVisible, mayHide, mayMove, relocked, reshaped, unlockedToFill, type Work } from "./model";
import { createSession } from "./session";
import { tabAddress } from "./tabs";

// The rules around a graphic: which event it uses, the day it counts from, the post it is for, and what an Editor can always do.

const base = { opacity: 100, hidden: false, locked: false };
const text = (key: number, words: string, extra: Partial<GraphicLayer> = {}) => ({ ...base, id: key, name: "Score", kind: "text", text: words, weight: 700, upper: false, track: 0, anchor: "middle", size: 40, color: "white", x: 50, y: 50, ...extra }) as GraphicLayer;
const photo = (key: number, extra: Partial<GraphicLayer> = {}) => ({ ...base, id: key, name: "Background photo", kind: "photo", tint: "purple", tintAmount: 0, ...extra }) as GraphicLayer;
const layersOf = (starter: string) => STARTER_GRAPHICS.find(graphic => graphic.id === starter)!.layers;

/** Friday, January 1, 2027, noon Central. Kickoff is a week later, at 9:00 am. */
const NOW = Date.UTC(2027, 0, 1, 18), DAY = 86_400_000;
const nothing: Details = { event: null, sponsor: null, date: "2027-01-01", plannedAt: null };
const row = (name: string, startsAt: number) => ({ _id: id<"events">(name), name, startsAt, destination: "Arena", locationType: "inPerson" as const, allDay: false });
const here = () => false;

describe("a text in the layer list", () => {
  const values = valuesFor({ ...nothing, event: kickoff }, NOW), none = valuesFor(nothing, NOW);
  it("is read as it will be on the graphic", () => {
    expect(inOneLine("for supporting Team {{team.number}}", values)).toBe("for supporting Team 8044");
    expect(inOneLine("{{event.name}}", values)).toBe(kickoff.name);
  });
  it("names a field only while it has no value", () => { expect(inOneLine("{{event.name}} with Team {{team.number}}", none)).toBe("Event name with Team 8044"); });
  it("says in short that the event is not available", () => {
    const layer = text(1, "{{event.name}}"), details = { ...nothing, event: kickoff };
    expect(listWords(layer, gapOf(layer, values, details, here, true)!, values)).toBe("Event not available");
    expect(listWords(layer, gapOf(layer, none, nothing, here)!, none)).toBe("Missing: event name");
    expect(listWords(photo(2), gapOf(photo(2), none, nothing, here)!, none)).toBe("Add a photo");
  });
});

describe("changing the shape", () => {
  const big = (key: number, size: number, extra: Partial<GraphicLayer> = {}) => text(key, "DAY", { kind: "bigText", size, font: "display", outline: false, ...extra } as Partial<GraphicLayer>);
  const sizes = (work: Work) => work.layers.map(layer => ("size" in layer ? layer.size : null));
  it("to a shorter one makes the big words smaller with it, hidden and locked ones too, and nothing else", () => {
    const work: Work = { aspect: "9:16", layers: [big(1, 800), big(2, 333, { hidden: true }), big(3, 500, { locked: true }), text(4, "Kickoff", { size: 62 }), photo(5)] };
    const next = reshaped(work, "4:5");
    expect(next.aspect).toBe("4:5"); expect(sizes(next)).toEqual([563, 234, 352, 62, null]);
    expect(next.layers[3]).toBe(work.layers[3]); expect(sizes(reshaped(work, "1:1"))).toEqual([450, 187, 281, 62, null]);
  });
  it("to a taller one changes no layer, and to the same one changes nothing", () => {
    const work: Work = { aspect: "1:1", layers: [big(1, 330)] };
    expect(reshaped(work, "9:16")).toEqual({ aspect: "9:16", layers: work.layers }); expect(reshaped(work, "1:1")).toBe(work);
  });
  it("keeps the sizes inside what is allowed", () => { expect(sizes(reshaped({ aspect: "9:16", layers: [big(1, 120), big(2, 150), big(3, 1600)] }, "1:1"))).toEqual([120, 120, 900]); });
  it("is one step to undo", () => {
    const work: Work = { aspect: "9:16", layers: [big(1, 800)] }, session = createSession({ name: "T", team: null }, work);
    session.change(reshaped(work, "4:5"));
    expect(session.store.getState().past).toHaveLength(1);
    session.undo();
    expect(session.store.getState().work).toBe(work);
  });
});

describe("the event a graphic starts with", () => {
  const events = [row("next", NOW + DAY), row("later", NOW + 2 * DAY)];
  it("is not guessed for a result, which only names its event", () => {
    expect(guessEvent(layersOf("result"), {}, events, NOW)).toBeUndefined();
    expect(gapOf(text(1, "{{event.name}}"), valuesFor(nothing, NOW), nothing, here)?.words).toBe("Choose event");
  });
  it.each(["match-day", "countdown"])("is the next one for %s, which shows its day", starter => { expect(guessEvent(layersOf(starter), {}, events, NOW)?.name).toBe("next"); });
  it("is not guessed for a hidden layer", () => { expect(guessEvent([text(1, "{{event.date}}", { hidden: true })], {}, events, NOW)).toBeUndefined(); });
  it("stays after that event has begun, and when a new one comes first, and is no change of the person's", () => {
    const session = createSession({ name: "T", team: null }, { aspect: "4:5", layers: layersOf("match-day") });
    session.guess(guessEvent(layersOf("match-day"), {}, events, NOW)!);
    const { picked } = session.store.getState();
    expect(guessEvent(layersOf("match-day"), picked, [row("new", NOW + 1), ...events], NOW + DAY + 1)).toBeUndefined();
    session.guess(null);
    expect(session.store.getState().picked.event?.name).toBe("next");
    expect(session.unsaved()).toBe(false);
  });
  it("counts as a change once the person chooses", () => {
    const session = createSession({ name: "T", team: null }, { aspect: "4:5", layers: [] });
    session.pick({ date: "2027-01-05" });
    expect(session.unsaved()).toBe(true);
    const { work, picked } = session.store.getState();
    session.saved({ name: "T", team: null }, work, picked);
    expect(session.unsaved()).toBe(false);
  });
  it("is named on the layer when it was canceled meanwhile", () => {
    const details = { ...nothing, event: kickoff }, layer = text(1, "{{event.name}}");
    expect(gapOf(layer, valuesFor(details, NOW), details, here, true)).toMatchObject({ fix: "event", words: "This event isn’t available anymore. Choose another event." });
    expect(gapOf(text(1, "No field"), {}, details, here, true)).toBeNull();
  });
  it("is gone only when the list that should have it does not", () => {
    const mine = { ...kickoff, eventId: id<"events">("next"), startsAt: NOW + DAY };
    expect([eventGone(mine, events, NOW), eventGone(mine, events.slice(1), NOW), eventGone(mine, undefined, NOW), eventGone({ ...mine, startsAt: NOW - 70 * DAY }, [], NOW)]).toEqual([false, true, false, false]);
  });
});

describe("why an event leaves a gap", () => {
  const LATE = "This event has started by the posting date. Choose another event or an earlier date.";
  it.each([
    ["a posting date after the event", "{{event.days}}", { ...nothing, event: kickoff, date: "2027-01-09" }, "date", LATE],
    ["a planned time after its start", "{{event.when}}", { ...nothing, event: kickoff, date: "2027-01-08", plannedAt: Date.UTC(2027, 0, 8, 20) }, "date", LATE],
    ["an all-day event", "{{event.time}}", { ...nothing, event: { ...kickoff, allDay: true } }, "event", "This event has no start time. Choose another event."],
    ["no location", "{{event.location}}", { ...nothing, event: { ...kickoff, destination: "" } }, "event", "This event has no location. Choose another event."],
  ] as const)("says so for %s", (_name, words, details, fix, sentence) => { expect(gapOf(text(1, words), valuesFor(details, NOW), details, here)).toMatchObject({ fix, words: sentence }); });
});

describe("the day it counts from", () => {
  /** 2:00 pm on the day of the event, after its start at 9:00 am. */
  const plannedAt = Date.UTC(2027, 0, 8, 20);
  it("is the post's planned time while the day is the post's own", () => {
    const days = (date: string) => valuesFor({ ...nothing, event: kickoff, date, plannedAt }, NOW)["event.days"];
    expect([days("2027-01-08"), days("2027-01-07")]).toEqual([undefined, "01"]);
  });
  it("is kept only when a visible layer counts days", () => {
    expect([text(1, "{{event.days}}"), text(1, "{{event.when}}"), text(1, "{{event.days}}", { hidden: true }), text(1, "{{event.date}}")].map(layer => countsFrom([layer], "2027-01-05", NOW))).toEqual(["2027-01-05", "2027-01-05", null, null]);
  });
  it("is the Central day late in the evening", () => { expect(countsFrom([text(1, "{{event.days}}")], "", Date.UTC(2027, 0, 2, 5, 30))).toBe("2027-01-01"); });
});

describe("the post it is for", () => {
  const post = (extra: object = {}) => ({
    id: "p", mine: true, status: "draft", type: "post", caption: "", facebookCaption: null, tags: [], platforms: ["instagram"], items: [], captionTemplateId: null, plannedAt: Date.UTC(2027, 0, 9, 4, 30),
    event: { ...kickoff, available: true }, sponsor: { orgId: "o", name: "Hardware store", available: true }, ...extra,
  }) as unknown as ServerPost;
  it("brings its event, its sponsor, and its Central day and time", () => {
    expect(forPost(post())).toMatchObject({ event: { name: "Kickoff" }, sponsor: { name: "Hardware store" }, date: "2027-01-08", plannedAt: Date.UTC(2027, 0, 9, 4, 30), files: 0 });
  });
  it("does not bring an event or a sponsor that is not available anymore", () => {
    expect(forPost(post({ event: { ...kickoff, available: false }, sponsor: { orgId: "o", name: "Hardware store", available: false } }))).toMatchObject({ event: null, sponsor: null });
  });
  it.each([["someone else's", { mine: false }], ["one that can't be edited anymore", { status: "published" }]])("is not %s", (_name, extra) => { expect(forPost(post(extra))).toBeNull(); });
  it("stays in the address when the tab changes, without the graphic", () => {
    const at = new URLSearchParams({ tab: "graphic", post: "p1", graphic: "result" });
    expect([tabAddress("caption", at).toString(), tabAddress("graphic", new URLSearchParams({ post: "p1" })).toString(), tabAddress("caption", new URLSearchParams("tab=graphic")).toString()]).toEqual(["post=p1", "tab=graphic&post=p1", ""]);
  });
});

describe("a layer the template locked", () => {
  const locked = { locked: true };
  it("can be hidden, and shown again, while something is missing on it", () => {
    const layer = text(1, "{{event.name}}", locked), hidden = { ...layer, hidden: true };
    expect([mayHide(layer, true, true), mayHide(layer, false, true), mayHide(hidden, false, true), mayHide(hidden, false, false), mayHide(text(1, "a"), false, true)]).toEqual([true, false, true, false, true]);
  });
  it("gets its lock back in the saved template only while it is still empty", () => {
    const start = [photo(1, locked), text(2, "", locked), text(3, "a")];
    const unlocked = unlockedToFill(start);
    expect([...unlocked]).toEqual([1, 2]);
    const now = [photo(1), text(2, "Now filled"), text(3, "a")];
    expect(relocked(now, unlocked).map(layer => layer.locked)).toEqual([true, false, false]);
  });
});

it("only a layer that can be dragged stops the page from scrolling", () => {
  expect([photo(1), text(2, "a"), text(3, "a", { locked: true }), null].map(mayMove)).toEqual([false, true, false, false]);
});
it("needs a layer to show", () => { expect([hasVisible([photo(1, { hidden: true })]), hasVisible([photo(1)])]).toEqual([false, true]); });

describe("the connection while a graphic is prepared", () => {
  let tell: (online: boolean) => void = () => {}, watching = 0;
  /** Tells of a lost connection after four seconds, as the app's own watch does. */
  const watch = (start: boolean) => (onChange: (online: boolean) => void) => { watching++; tell = onChange; if (start) onChange(true); return () => { watching--; }; };
  beforeEach(() => { watching = 0; });
  afterEach(() => { vi.restoreAllMocks(); });

  it("ends the wait when it stays lost, and stops what was loading", async () => {
    let inner: AbortSignal | null = null;
    const made = whileOnline(watch(true), new AbortController().signal, signal => { inner = signal; return new Promise<never>(() => {}); });
    const caught = made.catch((error: unknown) => error);
    tell(false);
    expect(await caught).toBeInstanceOf(OfflineError);
    expect([inner!.aborted, watching]).toEqual([true, 0]);
  });
  it("does not go on to the upload without one", async () => {
    let last = true;
    const made = whileOnline(onChange => watch(last)(onChange), new AbortController().signal, async () => { last = false; return "drawn"; });
    const caught = made.catch((error: unknown) => error);
    await settled();
    tell(false);
    expect(await caught).toBeInstanceOf(OfflineError);
  });
  it("lets go of the connection once the drawing is there, so nothing cuts off the upload", async () => {
    await expect(whileOnline(watch(true), new AbortController().signal, async () => "drawn")).resolves.toBe("drawn");
    expect(watching).toBe(0);
  });
  it("passes on another failure as it is", async () => { await expect(whileOnline(watch(true), new AbortController().signal, async () => { throw new Error("bad photo"); })).rejects.toThrow("bad photo"); });
});

describe("the labels of empty layers", () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const overlaps = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const words = box(200, 550, 700, 250);
  it("keep clear of the words of the graphic and of each other, on the drawing", () => {
    const labels = placeLabels([{ box: box(300, 500, 500, 700), words: "Cut-out photo" }, { box: box(400, 540, 60, 40), words: "Missing: sponsor name" }], [words], 1080, 1350, 360);
    for (const label of labels) {
      expect(label && overlaps(label, words)).toBe(false);
      expect(label && label.x >= 0 && label.y >= 0 && label.x + label.width <= 1080 && label.y + label.height <= 1350).toBe(true);
    }
    expect(overlaps(labels[0]!, labels[1]!)).toBe(false);
  });
  it("may lie on a solid strip that hides the words behind it", () => {
    const letter = box(100, 40, 880, 1130), strip = box(0, 953, 1080, 397);
    expect(inSight(letter, [strip])).toEqual(box(100, 40, 880, 913));
    expect(inSight(letter, [box(0, 0, 1080, 200)])).toEqual(box(100, 200, 880, 970));
    // A strip that is narrower than the words, or in their middle, hides too little to count on.
    expect(inSight(letter, [box(300, 953, 200, 397), box(0, 400, 1080, 100)])).toEqual(letter);
    expect(inSight(letter, [box(0, 0, 1080, 1350)])).toBeNull();
  });
  it("of small layers get their own place before the label of a large one", () => {
    const cutout = box(130, 260, 820, 1090), score = box(330, 1000, 420, 170);
    const [large, small] = placeLabels([{ box: cutout, words: "Cut-out photo" }, { box: score, words: "Score" }], [box(0, 0, 1080, 953)], 1080, 1350, 360);
    expect(small!.y + small!.height / 2).toBeCloseTo(1085); expect(small!.x + small!.width / 2).toBeCloseTo(540);
    expect(large).not.toBeNull(); expect(large!.y + large!.height <= small!.y || large!.y >= small!.y + small!.height || large!.x + large!.width <= small!.x || large!.x >= small!.x + small!.width).toBe(true);
  });
  it("choose their layer when they are tapped, also outside its box", () => {
    const marks = [{ id: 7 }, { id: 8 }, { id: 9 }], places = [box(100, 100, 200, 50), null, box(400, 100, 200, 50)];
    expect(labelAt(marks, places, 150, 120)).toBe(7); expect(labelAt(marks, places, 590, 149)).toBe(9); expect(labelAt(marks, places, 350, 120)).toBeNull();
  });
  it("are left out where there is no room", () => { expect(placeLabels([{ box: box(300, 500, 500, 700), words: "Cut-out photo" }], [box(0, 0, 1080, 1350)], 1080, 1350, 360)).toEqual([null]); });
});
