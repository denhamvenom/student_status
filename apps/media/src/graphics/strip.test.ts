// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkCanvasJpeg } from "../../../../convex/lib/mediaSpec";
import { stripMetadata } from "./strip";

const segment = (marker: number, payload: readonly number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const SOI = [0xff, 0xd8], EOI = [0xff, 0xd9];
const JFIF = segment(0xe0, [...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const EXIF = segment(0xe1, text("Exif\0\0MM")), PHOTOSHOP = segment(0xed, text("Photoshop 3.0\0"));
const FRAME = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
// A stuffed FF, a restart marker, and bytes that look like an Exif marker only when the FF 00 pair is read wrongly.
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 0xff, 0x00, 0xe1, 2, 0xff, 0xd0, 3];
const COMMENT = segment(0xfe, text("hi"));

describe("taking metadata out of the encoder's JPEG", () => {
  it.each([
    ["Safari's order", [SOI, JFIF, EXIF, PHOTOSHOP, FRAME, SCAN, EOI], [SOI, JFIF, FRAME, SCAN, EOI]],
    ["more than one, and between two scans", [SOI, EXIF, JFIF, EXIF, FRAME, SCAN, EXIF, SCAN, PHOTOSHOP, EOI], [SOI, JFIF, FRAME, SCAN, SCAN, EOI]],
    ["nothing to take out", [SOI, JFIF, FRAME, SCAN, EOI], [SOI, JFIF, FRAME, SCAN, EOI]],
    ["other extras stay, for the check to refuse", [SOI, JFIF, COMMENT, FRAME, SCAN, EOI, [7, 7]], [SOI, JFIF, COMMENT, FRAME, SCAN, EOI, [7, 7]]],
  ])("%s", (_name, before, after) => {
    expect(stripMetadata(Uint8Array.from(before.flat()))).toEqual(Uint8Array.from(after.flat()));
  });

  it.each([
    ["nothing", []],
    ["not a JPEG", text("\x89PNG\r\n")],
    ["cut inside the Exif", [...SOI, ...JFIF, ...EXIF.slice(0, 7)]],
    ["cut inside the picture", [...SOI, ...JFIF, ...FRAME, ...SCAN]],
    ["a length that runs past the end", [...SOI, 0xff, 0xe1, 0xff, 0xff, 1]],
    ["bytes between segments", [...SOI, ...JFIF, 0, ...FRAME, ...SCAN, ...EOI]],
  ])("refuses %s", (_name, bytes) => {
    expect(stripMetadata(Uint8Array.from(bytes))).toBeNull();
  });
});

/**
 * What real encoders wrote for the made-up pictures of scripts/picture-check. To add a browser: run the check there, copy its `*-raw.jpg` files into
 * fixtures/ with the browser's name in front, and add a line each.
 */
const FIXTURES = [
  ["chrome-worker-exif-feed.jpg", 600, 750],
  ["chrome-page-exif-feed.jpg", 600, 750],
  ["chrome-worker-png-story.jpg", 393, 699],
  ["chrome-page-png-story.jpg", 393, 699],
  ["chrome-worker-large-feed.jpg", 1440, 1800],
  ["firefox-worker-exif-feed.jpg", 600, 750],
  ["firefox-page-exif-feed.jpg", 600, 750],
  ["firefox-worker-png-story.jpg", 393, 699],
  ["firefox-page-png-story.jpg", 393, 699],
  ["firefox-worker-large-feed.jpg", 1440, 1800],
  ["iphone-worker-exif-feed.jpg", 600, 750],
  ["iphone-page-exif-feed.jpg", 600, 750],
  ["iphone-worker-png-story.jpg", 393, 699],
  ["iphone-page-png-story.jpg", 393, 699],
  ["iphone-worker-large-feed.jpg", 1440, 1800],
] as const;

const read = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

it.each(FIXTURES)("%s passes the server's own check after the strip", (name, width, height) => {
  const raw = read(name);
  const stripped = stripMetadata(raw);
  expect(stripped && checkCanvasJpeg(stripped)).toEqual({ ok: true, width, height });
});

// Why the strip is needed: what Safari writes is refused as it is.
it.each(FIXTURES.filter(([name]) => name.startsWith("iphone-")))("%s is refused before the strip", name => {
  expect(checkCanvasJpeg(read(name))).toEqual({ ok: false, code: "metadata_found" });
});
