import { describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { asset, calls, kickoff, settled } from "../compose/testing";
import { fillGraphicText } from "../../../../convex/lib/mediaFill";
import { STARTER_GRAPHICS, type LayerBoxes } from "../graphics";
import { cardLayers, CARD_VALUES, emptyPlaces, fitProblem, fittingFirst, gapOf, missingOn, nextEvent, OFFERED_FIELDS, postingDay, usesPostingDate, valuesFor, type Details } from "./fill";
import { addLayer, changeLayer, dragBy, hasVisible, isPlaced, layerAt, mayChange, mayDesign, moveLayer, nudge, opened, pictureUses, withoutPicture, type Placed } from "./model";
import { createPainter } from "./painter";
import { createPictures, takePicture, type PictureWork } from "./pictures";
import { createSession } from "./session";
import { tabAfter } from "./tabs";

const base = { opacity: 100, hidden: false, locked: false };
const text = (id: number, words: string, extra: Partial<GraphicLayer> = {}) => ({ ...base, id, name: "Score", kind: "text", text: words, weight: 700, upper: false, track: 0, anchor: "middle", size: 40, color: "white", x: 50, y: 50, ...extra }) as Extract<GraphicLayer, { kind: "text" }>;
const photo = (id: number, assetId?: string, extra: Partial<GraphicLayer> = {}) => ({ ...base, id, name: "Background photo", kind: "photo", tint: "purple", tintAmount: 0, ...(assetId ? { assetId } : {}), ...extra }) as Extract<GraphicLayer, { kind: "photo" }>;
const cutout = (id: number, assetId?: string) => ({ ...base, id, name: "Cut-out photo", kind: "cutout", x: 50, y: 90, scale: 100, ...(assetId ? { assetId } : {}) }) as Extract<GraphicLayer, { kind: "cutout" }>;
const grain = (id: number): GraphicLayer => ({ ...base, id, name: "Film grain", kind: "texture", amount: 40 });
const work = (...layers: GraphicLayer[]) => ({ aspect: "4:5" as const, layers });
const ids = ({ layers }: { layers: readonly GraphicLayer[] }) => layers.map(layer => layer.id);

/** Friday, January 1, 2027, noon Central. */
const NOW = Date.UTC(2027, 0, 1, 18);
const nothing: Details = { event: null, sponsor: null, date: "2027-01-01", plannedAt: null };
const here = () => false;

describe("moving a layer", () => {
  it.each([
    ["follows the pointer, to a tenth of a percent", { x: 20, y: 20 }, [5.04, -3.27], { x: 25, y: 16.7 }],
    ["sits on the center when it is close", { x: 40, y: 20 }, [8.9, 0], { x: 50, y: 20 }],
    ["does not reach for the center from further away", { x: 40, y: 20 }, [8.7, 0], { x: 48.7, y: 20 }],
    ["stops at the far left and top", { x: 0, y: 0 }, [-90, -90], { x: -20, y: -20 }],
    ["stops at the far right and bottom", { x: 90, y: 90 }, [90, 90], { x: 120, y: 130 }],
  ])("%s", (_name, from, [across, down], to) => { expect(dragBy(text(1, "a", from), across, down)).toMatchObject(to); });

  it.each([["ArrowLeft", false, { x: 49.5, y: 50 }], ["ArrowRight", true, { x: 52, y: 50 }], ["ArrowUp", true, { x: 50, y: 48 }], ["ArrowDown", false, { x: 50, y: 50.5 }]])("moves with %s (large: %s)", (key, large, to) => {
    expect(nudge(text(1, "a"), key, large)).toMatchObject(to);
  });
  it("leaves other keys alone", () => { expect(nudge(text(1, "a"), "Enter", false)).toBeNull(); });
});

describe("the layers", () => {
  const three = work(photo(1), text(2, "a"), grain(3));
  it.each([
    ["up", 1, 1, [2, 1, 3]], ["down", 2, -1, [2, 1, 3]], ["no higher than the top", 3, 1, [1, 2, 3]], ["no lower than the bottom", 1, -1, [1, 2, 3]],
  ] as const)("go %s", (_name, id, by, order) => { expect(ids(moveLayer(three, id, by))).toEqual(order); });
  it.each([["above the chosen one", 1, [1, 4, 2, 3]], ["under the grain with none chosen", null, [1, 2, 4, 3]], ["under the grain when that is chosen", 3, [1, 2, 4, 3]]] as const)("are added %s", (_name, above, order) => {
    expect(ids(addLayer(three, "text", above).work)).toEqual(order);
  });
  it("finds the top one at a point, past those that are locked or hidden", () => {
    const boxes: LayerBoxes = new Map([1, 2, 3, 4].map(id => [id, { x: 0, y: 0, width: 100, height: 100 }]));
    const layers = [photo(1), text(2, "a"), text(3, "b", { hidden: true }), text(4, "c", { locked: true })];
    expect([layerAt(layers, boxes, 50, 50), layerAt(layers, boxes, 500, 50)]).toEqual([2, null]);
  });
  it("opens a picture used twice as the cut-out, which has all of it", () => {
    expect([...pictureUses([cutout(1, "a"), photo(2, "a"), photo(3, "b")])]).toEqual([["a", "cutout"], ["b", "photo"]]);
  });
});

describe("who may change what", () => {
  it("only Reviewers and Admins change how a graphic is made", () => { expect((["editor", "reviewer", "admin"] as const).map(mayDesign)).toEqual([false, true, true]); });
  it("a locked layer stays as it is, unless its picture is gone", () => {
    const locked = { locked: true };
    expect([mayChange(text(1, "a"), here), mayChange(text(1, "a", locked), here), mayChange(photo(1, "p", locked), here), mayChange(photo(1, "p", locked), () => true)]).toEqual([true, false, false, true]);
  });
  it("opens with nothing locked that has to be filled", () => {
    const layers = [photo(1, undefined, { locked: true }), text(2, "", { locked: true }), text(3, "{{student.name}}", { locked: true }), text(4, "{{event.name}}", { locked: true })];
    expect(opened("4:5", layers).layers.map(layer => layer.locked)).toEqual([false, false, false, true]);
  });
  it("lets go of the lock with the picture", () => {
    const left = withoutPicture(photo(1, "p", { locked: true }));
    expect(left.locked).toBe(false);
    expect(left).not.toHaveProperty("assetId");
  });
});

describe("undo", () => {
  const start = work(text(1, "a", { x: 20 }));
  const at = (x: number) => changeLayer(start, 1, layer => (isPlaced(layer) ? { ...layer, x } as Placed : layer));
  const open = () => createSession({ name: "T", team: null }, start);
  const xOf = (session: ReturnType<typeof open>) => (session.store.getState().work.layers[0] as Placed).x;

  it("takes back one whole drag at a time", () => {
    const session = open();
    session.change(at(21), "drag1"); session.change(at(30), "drag1"); session.settle();
    session.change(at(31), "drag2"); session.change(at(40), "drag2"); session.settle();
    const seen = [xOf(session)];
    for (let turn = 0; turn < 3; turn++) { session.undo(); seen.push(xOf(session)); }
    expect(seen).toEqual([40, 30, 20, 20]);
    expect(session.unsaved()).toBe(false);
  });
  it("starts a new step when the same slider is moved again", () => {
    const session = open();
    session.change(at(21), "size1"); session.settle(); session.change(at(22), "size1");
    session.undo();
    expect(xOf(session)).toBe(21);
  });
  it("has no step for a change that changed nothing", () => {
    const session = open();
    session.change(changeLayer(start, 1, layer => layer));
    expect(session.store.getState().past).toHaveLength(0);
  });
  it("keeps what was changed while saving as unsaved", () => {
    const session = open(), sent = at(30);
    session.change(sent); session.change(at(40)); session.saved({ name: "T", team: null }, sent, {});
    expect(session.unsaved()).toBe(true);
  });
});

describe("filling", () => {
  it.each([
    ["an empty photo", photo(1), nothing, "Add a photo"],
    ["an empty cut-out, which is optional", cutout(1), nothing, null],
    ["an empty text, by its layer's name", text(1, "  "), nothing, "Add the score"],
    ["a name in capitals", text(1, "", { name: "MVP" }), nothing, "Add the MVP"],
    ["event words without an event", text(1, "{{event.name}}"), nothing, "Choose event"],
    ["a sponsor's name without a sponsor", text(1, "{{sponsor.name}}"), nothing, "Choose sponsor"],
    ["words about a student", text(1, "{{student.name}}"), nothing, "Missing: student name"],
    ["a start time the event does not have", text(1, "{{event.time}}"), { ...nothing, event: { ...kickoff, allDay: true } }, "This event has no start time. Choose another event."],
    ["a filled text", text(1, "{{event.name}} 42"), { ...nothing, event: kickoff }, null],
    ["a chosen photo", photo(1, "p"), nothing, null],
    ["a shape, which has nothing to fill", grain(1), nothing, null],
  ] as const)("says what is missing for %s", (_name, layer, details, words) => {
    expect(gapOf(layer, valuesFor(details, NOW), details, here)?.words ?? null).toBe(words);
  });
  it("asks for another picture when one is gone", () => { expect(gapOf(photo(1, "p"), {}, nothing, () => true)).toMatchObject({ fix: "picture" }); });
  it("refuses a text that is too long", () => { expect(gapOf(text(1, "a".repeat(201)), {}, nothing, here)).toMatchObject({ fix: "rule" }); });
  it("offers no field about a student", () => { expect(OFFERED_FIELDS.some(field => field.startsWith("student."))).toBe(false); expect(OFFERED_FIELDS).toContain("event.days"); });

  it.each([
    ["the chosen day", "2027-01-06", "2027-01-06", "02"], ["today for a day that has passed", "2026-12-20", "2027-01-01", "07"], ["today while the box is empty", "", "2027-01-01", "07"], ["the day of the event", "2027-01-08", "2027-01-08", "00"],
  ])("counts the days from %s", (_name, date, day, days) => {
    expect(postingDay(date, NOW)).toBe(day);
    expect(valuesFor({ ...nothing, event: kickoff, date }, NOW)["event.days"]).toBe(days);
  });
  it("asks for the day only when a visible layer counts days", () => {
    expect([text(1, "{{event.days}}"), text(1, "{{event.when}}"), text(1, "{{event.days}}", { hidden: true }), text(1, "{{event.date}}")].map(layer => usesPostingDate([layer]))).toEqual([true, true, false, false]);
  });
  it("starts on the next event, and an all-day one counts on its day", () => {
    const event = (name: string, startsAt: number, allDay = false) => ({ name, startsAt, allDay });
    const begun = event("begun", NOW - 1), later = event("later", NOW + 2), next = event("next", NOW + 1), today = event("today", Date.UTC(2027, 0, 1, 6), true);
    expect(nextEvent([begun, later, next], NOW)?.name).toBe("next");
    expect(nextEvent([later, today], NOW)?.name).toBe("today");
    expect(nextEvent([begun], NOW)).toBeNull();
  });
  it("shows names, not gaps, on the cards of all starters", () => {
    for (const { layers } of STARTER_GRAPHICS) for (const layer of cardLayers(layers, true)) { expect(missingOn(layer, CARD_VALUES)).toBeNull(); expect("text" in layer ? layer.text : "x").not.toBe(""); }
  });
});

describe("a cut-out photo", () => {
  const values = valuesFor(nothing, NOW);
  it("still asks to be replaced when it is gone", () => { expect(gapOf(cutout(1, "a"), values, nothing, () => true)?.words).toBe("Replace the missing photo"); });
  it("shows its place while it is empty, like a text that is not filled, but not once it has a picture or is hidden", () => {
    const layers = [cutout(1), cutout(2, "a"), { ...cutout(3), hidden: true }, text(4, "", { name: "Score" }), text(5, "{{event.name}}"), text(6, "MATCH"), photo(7)];
    expect([...emptyPlaces(layers, values, here)]).toEqual([[1, "Cut-out photo"], [4, "Score"], [5, "Missing: event name"]]);
    expect([...emptyPlaces([cutout(2, "a")], values, () => true)]).toEqual([[2, "Cut-out photo"]]);
  });
  it("shows nothing while it is empty, so it can't be all there is", () => {
    expect([hasVisible([cutout(1), { ...photo(2), hidden: true }]), hasVisible([cutout(1, "a")]), hasVisible([cutout(1), text(2, "Hi")])]).toEqual([false, true, true]);
  });
});

describe("a card", () => {
  const wordsOf = (starter: string, ours: boolean) => cardLayers(STARTER_GRAPHICS.find(({ id }) => id === starter)!.layers, ours).flatMap(layer => ("text" in layer ? [fillGraphicText(layer.text, CARD_VALUES).text] : []));
  it("of a starter looks finished", () => {
    expect(wordsOf("result", true)).toEqual(["W", "vs Team 1234", "112–87", "Regional"]);
    expect(wordsOf("match-day", true)).toEqual(["MATCH", "DAY", "9:00 am", "Sat, Mar 6", "Regional"]);
    expect(wordsOf("countdown", true)).toEqual(["DAYS UNTIL", "09", "Regional", "Sat, Mar 6 · 9:00 am"]);
    expect(wordsOf("sponsor", true)).toEqual(["THANKS", "THANK YOU TO", "Sponsor name", "for supporting Team 8044"]);
  });
  it("of a team template names a text that is still empty", () => { expect(wordsOf("result", false)).toEqual(["W", "Opponent", "Score", "Regional"]); });
});

describe("the post it is for", () => {
  it.each([
    ["9:16", null, null], ["9:16", { type: "story", files: 1 }, null], ["4:5", { type: "story", files: 0 }, "This Story needs a 9:16 graphic. Change the graphic shape under Details."],
    ["1:1", { type: "post", files: 9 }, null], ["9:16", { type: "post", files: 0 }, "This Post needs a 4:5 or 1:1 graphic. Change the graphic shape under Details."], ["4:5", { type: "post", files: 10 }, "This Post already has 10 files. Remove one in New post."],
    ["4:5", { type: "reel", files: 0 }, "A Reel takes a video. Use this graphic in a Post or Story."],
  ] as const)("a %s graphic for %j", (aspect, into, words) => { expect(fitProblem(aspect, into)).toBe(words); });
  it("puts the graphics that fit first", () => {
    const order = (into: Parameters<typeof fittingFirst>[1]) => fittingFirst(STARTER_GRAPHICS, into).map(({ id }) => id);
    expect(order({ type: "story", files: 0 })).toEqual(["countdown", "result", "match-day", "sponsor"]);
    expect(order({ type: "post", files: 0 })).toEqual(["result", "match-day", "sponsor", "countdown"]);
  });
});

it("draws one at a time and always the newest last", async () => {
  const { call, made } = calls<[string], void>();
  const painter = createPainter(call);
  painter.ask("a"); painter.start(); painter.stop(); painter.start();
  painter.ask("b"); painter.ask("c");
  await settled();
  expect(made.map(({ args }) => args[0])).toEqual(["a"]);
  await made[0].resolve();
  expect(made.map(({ args }) => args[0])).toEqual(["a", "c"]);
});

it("goes around the tabs with the arrow keys", () => {
  const tabs = ["a", "b", "c"];
  expect([tabAfter("ArrowRight", tabs, "c"), tabAfter("ArrowLeft", tabs, "a"), tabAfter("Home", tabs, "c"), tabAfter("End", tabs, "a"), tabAfter("x", tabs, "a")]).toEqual(["a", "c", "a", "c", null]);
});

describe("pictures", () => {
  function setUp(state: "ready" | "gone" = "ready") {
    const opening = calls<Parameters<PictureWork["open"]>, ImageBitmap>();
    const work: PictureWork = {
      copy: vi.fn(async (driveFileId: string) => driveFileId as Id<"mediaAssets">),
      watch: vi.fn((assetId, onAsset) => { onAsset(state === "gone" ? null : asset(assetId)); return () => {}; }),
      load: vi.fn(async () => new Blob()), open: opening.call, explain: () => "failed",
    };
    const bitmap = () => ({ close: vi.fn() }) as unknown as ImageBitmap;
    return { work, pictures: createPictures(work), opening: opening.made, bitmap };
  }
  const uses = (...list: Array<[string, "photo" | "cutout"]>) => new Map(list);

  it("opens each once, and closes it once when no layer uses it", async () => {
    const { pictures, opening, bitmap } = setUp(), one = bitmap();
    pictures.want(uses(["a", "photo"])); pictures.start(); pictures.want(uses(["a", "photo"]));
    await settled();
    expect(opening).toHaveLength(1);
    await opening[0].resolve(one);
    expect(pictures.open.get("a")).toBe(one);
    pictures.want(uses()); pictures.stop();
    expect(one.close).toHaveBeenCalledTimes(1);
    expect(pictures.open.size).toBe(0);
  });
  it("starts again after a stop, and closes the picture that came too late", async () => {
    const { pictures, opening, bitmap } = setUp(), late = bitmap(), good = bitmap();
    pictures.want(uses(["a", "photo"])); pictures.start();
    await settled();
    pictures.stop(); pictures.start();
    await opening[0].resolve(late);
    expect(late.close).toHaveBeenCalledTimes(1);
    await opening[1].resolve(good);
    expect(pictures.open.get("a")).toBe(good);
  });
  it.each([["photo", "cutout", 2], ["cutout", "photo", 1]] as const)("one opened as a %s and then wanted as a %s is opened %i times", async (first, second, times) => {
    const { pictures, opening, bitmap } = setUp();
    pictures.start(); pictures.want(uses(["a", first]));
    await settled();
    await opening[0].resolve(bitmap());
    pictures.want(uses(["a", second]));
    await settled();
    expect(opening).toHaveLength(times);
  });
  it("says when one is gone", async () => {
    const { pictures } = setUp("gone");
    pictures.start(); pictures.want(uses(["a", "photo"]));
    await settled();
    expect(pictures.store.getState().views.get("a")?.status).toBe("gone");
  });
  it("takes only a PNG as a cut-out", async () => {
    const { work } = setUp(), { signal } = new AbortController(); // the made-up copy is a JPEG
    await expect(takePicture(work, "f", "photo", signal)).resolves.toBe("f");
    await expect(takePicture(work, "f", "cutout", signal)).rejects.toThrow("Choose a PNG with a transparent background.");
  });
});
