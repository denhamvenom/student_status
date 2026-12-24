import { runOnPage, startWorker } from "../../src/graphics/browserRunner";
import { createRunner, type Runner } from "../../src/graphics/client";
import type { Job, JpegOutput } from "../../src/graphics/jobs";
import { STARTER_GRAPHICS } from "../../src/graphics/starters";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { GraphicLayer } from "../../../../convex/lib/mediaValidators";
import { CHECKS, EARLY_REPORT_NAME, HUGE_CHECK, PATHS, pictureName, REPORT_NAME, type Check, type CheckPath, type Source } from "./names";
import { CARD_SIZES, makeSource, TooLargeToMake } from "./sources";

// Runs the real picture engine in this browser, on both of its paths, and sends the pictures and a short report back to the PC that serves the page.

const runners: Record<CheckPath, Runner> = {
  worker: createRunner({ startWorker, runOnPage }),
  page: createRunner({ startWorker: null, runOnPage }),
};

const PICTURE = "sample" as Id<"mediaAssets">;
const matchDay = STARTER_GRAPHICS[1];

function jobFor({ source, kind }: Check, blob: Blob): Job {
  if (kind === "feed") return { kind: "photo", photo: blob, target: "ig_feed" };
  if (kind === "story") return { kind: "photo", photo: blob, target: "ig_story" };
  // The PNG is the cut-out; the photos are the background.
  const holder = source === "png" ? "cutout" : "photo";
  const layers = matchDay.layers.map((layer): GraphicLayer => ((layer.kind === "photo" || layer.kind === "cutout") && layer.kind === holder ? { ...layer, assetId: PICTURE } : layer));
  const values = { "event.name": "Sample Regional", "event.time": "9:00 am", "event.date": "Thu, Oct 29" };
  return { kind: "graphic", graphic: { aspect: matchDay.aspect, layers, values }, pictures: new Map([[PICTURE, blob]]) };
}

/** The longest time the page could not answer: from the browser's own list of long tasks where it has one, and from the gaps between timers everywhere. */
async function watched<T>(work: () => Promise<T>): Promise<{ result: T; ms: number; longestTask: number | null; longestGap: number }> {
  const tasks: number[] = [];
  const supported = typeof PerformanceObserver === "function" && PerformanceObserver.supportedEntryTypes.includes("longtask");
  const observer = supported ? new PerformanceObserver(list => { tasks.push(...list.getEntries().map(entry => entry.duration)); }) : null;
  observer?.observe({ entryTypes: ["longtask"] });
  let longestGap = 0, before = performance.now();
  const timer = setInterval(() => { const now = performance.now(); longestGap = Math.max(longestGap, now - before); before = now; }, 4);
  const start = performance.now();
  try {
    const result = await work();
    const ms = performance.now() - start;
    await new Promise(resolve => { setTimeout(resolve, 60); }); // The list of long tasks arrives a moment later.
    return { result, ms: Math.round(ms), longestTask: supported ? Math.round(Math.max(0, ...tasks)) : null, longestGap: Math.round(longestGap) };
  } finally {
    clearInterval(timer);
    observer?.disconnect();
  }
}

async function send(name: string, body: BodyInit): Promise<void> {
  const response = await fetch(`/results/${name}`, { method: "POST", body });
  if (!response.ok) throw new Error(`The computer didn’t take the result (${response.status}). Is it still running the check?`);
}

async function pixels(bytes: Uint8Array<ArrayBuffer>): Promise<ImageData> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This browser can’t read pictures back.");
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  return data;
}

/** 0 when both paths gave the same bytes, else the largest difference of one color of one pixel (of 255). */
async function difference(a: JpegOutput, b: JpegOutput): Promise<{ sameBytes: boolean; largestPixelDifference: number }> {
  if (a.bytes.length === b.bytes.length && a.bytes.every((byte, i) => byte === b.bytes[i])) return { sameBytes: true, largestPixelDifference: 0 };
  const one = await pixels(a.bytes), two = await pixels(b.bytes);
  if (one.width !== two.width || one.height !== two.height) return { sameBytes: false, largestPixelDifference: 255 };
  let largest = 0;
  for (let i = 0; i < one.data.length; i++) largest = Math.max(largest, Math.abs(one.data[i] - two.data[i]));
  return { sameBytes: false, largestPixelDifference: largest };
}

/** Whether the card is the right way up and not mirrored. Same fractions as in sources.ts: the card's center stays at the center in every crop. */
async function isUpright(output: JpegOutput, source: Source): Promise<boolean> {
  const { data, width, height } = await pixels(output.bytes);
  // The card's own shape, to find a place on it after the crop.
  const shape = CARD_SIZES[source].width / CARD_SIZES[source].height;
  const cardWidth = Math.max(width, height * shape), cardHeight = cardWidth / shape;
  const at = (x: number, y: number) => {
    const column = Math.round((width - cardWidth) / 2 + cardWidth * x), row = Math.round((height - cardHeight) / 2 + cardHeight * y);
    const i = (row * width + column) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const [top, bottom, left] = [at(0.5, 0.275), at(0.5, 0.725), at(0.36, 0.5)];
  return top[2] > 150 && top[0] < 100 && bottom[1] > 120 && bottom[2] < 130 && left[0] > 150 && left[2] < 100;
}

/** Longer than this and a person feels the page stop. */
const LONGEST_BLOCK_MS = 200;
const IN_A_ROW = 10;
const PLACE: Record<CheckPath, string> = { worker: "in the background", page: "on the page" };
const NAMES: Record<Source, string> = { exif: "small photo", large: "12-megapixel photo", png: "see-through picture", huge: "48-megapixel photo" };
const SHAPES: Record<Check["kind"], string> = { feed: "as a post", story: "as a story", graphic: "on a graphic" };
const nameOf = ({ source, kind }: Check) => `The ${NAMES[source]} ${SHAPES[kind]}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} seconds`;

type Notes = { problems: string[]; notes: string[]; results: unknown[] };

/** One picture on both paths. Everything that is not as it should be becomes a problem in plain words. */
async function checkPicture(check: Check, blob: Blob, { problems, results }: Notes, say: (text: string) => void): Promise<void> {
  const outputs: JpegOutput[] = [];
  for (const path of PATHS) {
    const name = `${nameOf(check)}, made ${PLACE[path]}`;
    say(`${name}…`);
    try {
      const { result, ...times } = await watched(() => runners[path](jobFor(check, blob)));
      if (result.kind !== "jpeg") throw new Error("wrong kind of answer");
      await send(pictureName(path, check, "raw"), result.encoded);
      await send(pictureName(path, check, "final"), result.bytes);
      const upright = check.kind === "graphic" ? null : await isUpright(result, check.source);
      if (upright === false) problems.push(`${name}: it is turned the wrong way.`);
      if (result.ranOn !== path) problems.push(`${name}: this browser couldn’t make it there and made it ${PLACE[result.ranOn]} instead.`);
      // On the page a pause is expected. It is in the report.
      if (path === "worker" && times.longestGap > LONGEST_BLOCK_MS) problems.push(`${name}: the page stopped for ${seconds(times.longestGap)} meanwhile.`);
      outputs.push(result);
      results.push({ path, ...check, ranOn: result.ranOn, width: result.width, height: result.height, rawBytes: result.encoded.length, finalBytes: result.bytes.length, upright, ...times });
    } catch (error) {
      problems.push(`${name}: it couldn’t be made (${String(error)}).`);
      results.push({ path, ...check, error: String(error) });
    }
  }
  if (outputs.length < 2) return;
  const compared = await difference(outputs[0], outputs[1]);
  if (!compared.sameBytes) problems.push(`${nameOf(check)}: the two ways of making it gave different pictures (up to ${compared.largestPixelDifference} of 255).`);
  results.push({ compare: `${check.source} ${check.kind}`, ...compared });
}

/** Asked for all at once, as a post with ten photos does. The engine makes them one after another. */
async function checkManyInARow(blob: Blob, { problems, results }: Notes, say: (text: string) => void): Promise<void> {
  let made = 0;
  const name = `${IN_A_ROW} photos in a row`;
  say(`${name}…`);
  try {
    const { result, ...times } = await watched(() => Promise.all(Array.from({ length: IN_A_ROW }, async () => {
      const output = await runners.worker({ kind: "photo", photo: blob, target: "ig_feed" });
      say(`${name}: ${++made} of ${IN_A_ROW} made…`);
      return output;
    })));
    const pictures = result.flatMap(output => (output.kind === "jpeg" ? [output] : []));
    const same = pictures.length === IN_A_ROW && (await Promise.all(pictures.map(picture => difference(pictures[0], picture)))).every(compared => compared.sameBytes);
    if (!same) problems.push(`${name}: they should all be the same, and are not.`);
    if (times.longestGap > LONGEST_BLOCK_MS) problems.push(`${name}: the page stopped for ${seconds(times.longestGap)} meanwhile.`);
    results.push({ inARow: IN_A_ROW, same, ranOn: [...new Set(result.map(output => output.ranOn))].join(), ...times });
  } catch (error) {
    problems.push(`${name}: only ${made} could be made (${String(error)}).`);
    results.push({ inARow: IN_A_ROW, made, error: String(error) });
  }
}

async function check(say: (text: string) => void): Promise<Notes> {
  const notes: Notes = { problems: [], notes: [], results: [] };
  const started = performance.now();
  const report = (name: string) => send(name, JSON.stringify({ userAgent: navigator.userAgent, seconds: Math.round((performance.now() - started) / 1000), ...notes }, null, 1));
  const total = CHECKS.length + 2;
  let part = 0;
  const next = () => { const at = ++part; return (text: string) => say(`Part ${at} of ${total}\n${text}`); };

  const sources = new Map<Source, Blob>();
  for (const one of CHECKS) {
    const blob = sources.get(one.source) ?? await makeSource(one.source);
    sources.set(one.source, blob);
    await checkPicture(one, blob, notes, next());
  }
  const large = sources.get("large");
  if (large) await checkManyInARow(large, notes, next());
  await report(EARLY_REPORT_NAME);

  const sayHuge = next();
  sayHuge("Getting a 48-megapixel photo ready…");
  try {
    await checkPicture(HUGE_CHECK, await makeSource(HUGE_CHECK.source), notes, sayHuge);
  } catch (error) {
    if (!(error instanceof TooLargeToMake)) throw error;
    notes.notes.push("The 48-megapixel photo was skipped: this browser can’t make one to test with.");
  }
  await report(REPORT_NAME);
  return notes;
}

const button = document.querySelector<HTMLButtonElement>("#start");
const status = document.querySelector<HTMLParagraphElement>("#status");
if (!button || !status) throw new Error("The check page is missing its button.");

async function start(button: HTMLButtonElement, status: HTMLElement): Promise<void> {
  button.disabled = true;
  const say = (text: string) => { status.textContent = `${text}\nKeep this page open.`; };
  say("Getting ready…");
  try {
    const { problems, notes } = await check(say);
    const result = problems.length === 0
      ? "All done. Everything worked.\nYou can close this page."
      : `The check finished and found ${problems.length === 1 ? "one problem" : `${problems.length} problems`}. The details are on the computer.\nYou can close this page.`;
    status.textContent = [result, ...problems, ...notes].join("\n\n");
  } catch (error) {
    status.textContent = `The check stopped: ${error instanceof Error ? error.message : String(error)}\nMake sure this phone is on the same Wi-Fi as the computer, then press the button again. If it stops again, take a screenshot of this page.`;
    button.textContent = "Try again";
    button.disabled = false;
  }
}

button.addEventListener("click", () => { void start(button, status); });
// For runs without a person: open the page with #auto.
if (location.hash === "#auto") void start(button, status);
