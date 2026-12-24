import { newCanvas } from "./canvas";
import { GraphicsError } from "./jobs";

// The team's fonts, loaded under names of their own, so a graphic never picks up a font of the same name from the computer or waits for the page's CSS.

const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

export type FontName = "inter" | "interDisplay" | "bigShoulders";
const FAMILY: Record<FontName, string> = { inter: "GraphicInter", interDisplay: "GraphicInterDisplay", bigShoulders: "GraphicBigShoulders" };
/** For a canvas `font`. Inter covers the letters Big Shoulders does not have. */
export const fontStack = (name: FontName) => (name === "inter" ? "" : `"${FAMILY[name]}",`) + `"${FAMILY.inter}",sans-serif`;
/**
 * How far the baseline sits below the middle of a line, as a share of the size: half of ascent minus descent, from the font files. Written down because
 * browsers do not agree on `textBaseline = "middle"`.
 */
export const MIDDLE: Record<FontName, number> = { inter: 0.3638, interDisplay: 0.3638, bigShoulders: 0.3855 };

/** Each file holds every weight in between. */
const THINNEST = 100, BOLDEST = 900;

type Face = { font: FontName; file: string; range: string };
const FACES: readonly Face[] = [
  { font: "inter", file: "inter-latin-wght-normal.woff2", range: LATIN },
  { font: "inter", file: "inter-latin-ext-wght-normal.woff2", range: LATIN_EXT },
  { font: "interDisplay", file: "inter-latin-standard-normal.woff2", range: LATIN },
  { font: "interDisplay", file: "inter-latin-ext-standard-normal.woff2", range: LATIN_EXT },
  { font: "bigShoulders", file: "big-shoulders-display-latin-wght-normal.woff2", range: LATIN },
];

function inRange(text: string, range: string): boolean {
  const spans = range.split(",").map(span => span.slice(2).split("-").map(hex => parseInt(hex, 16)));
  return [...text].some(char => { const code = char.codePointAt(0) ?? 0; return spans.some(([from, to = from]) => code >= from && code <= to); });
}

/** The font files a text needs. Inter comes along with the other two for the letters they lack. */
export const facesFor = (font: FontName, text: string) => FACES.filter(face => (face.font === font || face.font === "inter") && inRange(text, face.range));

const loading = new Map<string, Promise<void>>();

/** Loads what these texts need and makes sure it really draws, or throws `assets_failed`: never a system font without a word. */
export async function loadFonts(texts: readonly { font: FontName; text: string }[]): Promise<void> {
  const faces = new Set(texts.flatMap(({ font, text }) => facesFor(font, text)));
  await Promise.all([...faces].map(face => {
    const started = loading.get(face.file) ?? loadFace(face);
    loading.set(face.file, started);
    // A failed load is forgotten, so the next try asks again.
    return started.catch((error: unknown) => { loading.delete(face.file); throw new GraphicsError("assets_failed", face.file, { cause: error }); });
  }));
}

async function loadFace({ font, file, range }: Face): Promise<void> {
  const response = await fetch(`/assets/fonts/${file}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const face = new FontFace(FAMILY[font], await response.arrayBuffer(), { weight: `${THINNEST} ${BOLDEST}`, unicodeRange: range });
  await face.load();
  const scope = globalThis as unknown as { document?: { fonts: FontFaceSet }; fonts?: FontFaceSet };
  const fonts = scope.document?.fonts ?? scope.fonts;
  if (!fonts) throw new Error("no font set");
  fonts.add(face);
  if (!drawsWith(FAMILY[font], range === LATIN ? "Magic8044will" : "ŁőŽĀğ")) { fonts.delete(face); throw new Error("the font is not used by the canvas"); }
}

/** A loaded font gives the same width whatever stands behind it; one that is not used takes the width of each stand-in. */
function drawsWith(family: string, sample: string): boolean {
  const { context } = newCanvas(1, 1);
  const width = (stack: string) => { context.font = `${BOLDEST} 100px ${stack}`; return context.measureText(sample).width; };
  return Math.abs(width(`"${family}",monospace`) - width(`"${family}",serif`)) < 0.01 && Math.abs(width("monospace") - width("serif")) > 1;
}
