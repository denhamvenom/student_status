import { describe, expect, it } from "vitest";
import { countMentions } from "./mediaFields";
import { FLAGS_OFF, postTitle, sendCheck, type SendInput, type SendItem, type SendProblemCode } from "./mediaPost";

// The rules are the M6 contract ("Checks at send") and PLAN.md 4.
const photo: SendItem = { kind: "image", state: "ready", bytes: 10, durationMs: null, pictureTarget: "ig_feed" };
const video: SendItem = { kind: "video", state: "ready", bytes: 10, durationMs: 30_000, pictureTarget: null };
const base: SendInput = { type: "post", platforms: ["instagram", "facebook"], caption: "Go Venom", facebookCaption: null, items: [photo], plannedAt: null, now: 1_000_000, values: { "event.name": "Kickoff" }, flags: FLAGS_OFF };
const codes = (extra: Partial<SendInput>) => sendCheck({ ...base, ...extra }).problems.map(problem => problem.code);
const story = { type: "story", platforms: ["instagram"], caption: "" } as const;
const storyPhoto = { ...photo, pictureTarget: "ig_story" } as const;

describe("what may be sent", () => {
  it.each<[string, Partial<SendInput>, SendProblemCode[]]>([
    ["a post with one photo", {}, []],
    ["a post with ten photos and videos", { platforms: ["instagram"], items: [...Array<SendItem>(9).fill(photo), video] }, []],
    ["a post with eleven", { platforms: ["instagram"], items: Array<SendItem>(11).fill(photo) }, ["item_count"]],
    ["a post with nothing", { items: [] }, ["item_count"]],
    ["no platform", { platforms: [] }, ["no_platform"]],
    ["a Reel with one video", { type: "reel", items: [video] }, []],
    ["a Reel with a photo", { type: "reel" }, ["item_count"]],
    ["a Reel with two videos", { type: "reel", items: [video, video] }, ["item_count"]],
    ["a Reel without a caption", { type: "reel", items: [video], caption: " \n" }, ["no_caption"]],
    ["a Story with one photo", { ...story, items: [storyPhoto] }, []],
    ["a Story with two", { ...story, items: [storyPhoto, video] }, ["item_count"]],
    ["a Story on Facebook", { ...story, platforms: ["instagram", "facebook"], items: [storyPhoto] }, ["story_facebook"]],
    ["a Story that keeps a caption no Post could have", { ...story, caption: `{{event.nam}} {{sponsor.name}} \u202e ${"a".repeat(3000)}`, facebookCaption: " \u202e", items: [storyPhoto] }, []],
    ["a Story with the picture of a Post", { ...story, items: [photo] }, ["no_picture"]],
    ["a photo that was not saved", { items: [{ ...photo, pictureTarget: null }] }, ["no_picture"]],
    ["a photo still being copied", { items: [{ ...photo, state: "snapshotting", pictureTarget: null }] }, ["item_copying"]],
    ["a video still being checked", { items: [{ ...video, state: "checking" }] }, ["item_copying"]],
    ["a failed file", { items: [{ ...video, state: "failed" }] }, ["item_failed"]],
    ["a planned time ahead", { plannedAt: 1_000_001 }, []],
    ["a planned time that has passed", { plannedAt: 999_999 }, ["planned_passed"]],
    ["a Story planned for a time that has passed", { ...story, items: [storyPhoto], plannedAt: 999_999 }, ["planned_passed"]],
    ["a caption nobody can see", { caption: "\u3164\u00ad\u{E0041}" }, ["no_caption", "text_characters"]],
    ["hidden characters", { caption: "Go\u202e Venom" }, ["text_characters"]],
    ["a half-written field", { caption: "Go {{event.nam}}" }, ["unknown_field"]],
    ["the graphic-only field", { caption: "{{event.days}}" }, ["unknown_field"]],
    ["an empty caption but a Facebook text, to Facebook only", { platforms: ["facebook"], caption: "", facebookCaption: "Hello" }, []],
  ])("%s", (_name, extra, expected) => { expect(codes(extra)).toEqual(expected); });

  it.each<[string, Partial<SendInput>, number | null, boolean]>([
    ["Instagram Reel", { type: "reel", platforms: ["instagram"] }, 2_999, false],
    ["Instagram Reel", { type: "reel", platforms: ["instagram"] }, 3_000, true],
    ["Instagram Reel", { type: "reel", platforms: ["instagram"] }, 900_000, true],
    ["Instagram Reel", { type: "reel", platforms: ["instagram"] }, 900_001, false],
    ["Facebook Reel", { type: "reel", platforms: ["facebook"] }, 90_000, true],
    ["Reel on both", { type: "reel" }, 90_001, false],
    ["Story", story, 60_000, true],
    ["Story", story, 60_001, false],
    ["Story of unknown length", story, null, true],
  ])("%s of %s ms", (_name, extra, durationMs, ok) => {
    expect(codes({ ...extra, items: [{ ...video, durationMs }] })).toEqual(ok ? [] : ["video_length"]);
  });

  it.each([[100_000_000, []], [100_000_001, ["video_size"]]])("a Story video of %i bytes", (bytes, expected) => {
    expect(codes({ ...story, items: [{ ...video, bytes }] })).toEqual(expected);
  });
});

describe("limits on the filled text", () => {
  const tags = (count: number) => Array.from({ length: count }, (_, i) => `#tag${i}`).join(" ");
  const mentions = (count: number) => Array.from({ length: count }, (_, i) => `@team${i}`).join(" ");
  it.each<[string, string, string, SendProblemCode[]]>([
    ["fits with its field, not once filled", `${"a".repeat(2185)}{{event.name}}`, "N".repeat(16), ["too_long"]],
    ["fits exactly once filled", `${"a".repeat(2185)}{{event.name}}`, "N".repeat(15), []],
    ["is too long with its fields, fits once filled", `${"a".repeat(2190)}{{event.name}}`, "N", []],
    ["has 30 hashtags", tags(30), "N", []],
    ["has a 31st hashtag that comes from the event", `${tags(30)} {{event.name}}`, "#kickoff", ["too_many_hashtags"]],
    ["has 20 mentions", mentions(20), "N", []],
    ["has 21 mentions", mentions(21), "N", ["too_many_mentions"]],
  ])("a caption that %s", (_name, caption, name, expected) => { expect(codes({ caption, values: { "event.name": name } })).toEqual(expected); });

  it("counts hashtags and mentions for Instagram only, and length for both", () => {
    expect(codes({ platforms: ["facebook"], caption: `${tags(31)} ${mentions(21)}` })).toEqual([]);
    expect(codes({ platforms: ["facebook"], caption: "a".repeat(2201) })).toEqual(["too_long"]);
  });

  it("does not count an email address as a mention", () => {
    expect(countMentions("Write to team@example.invalid or @denhamvenom, (@first).")).toBe(2);
  });
});

it("names what is missing, once for a text that goes to both", () => {
  const { problems } = sendCheck({ ...base, caption: "{{event.date}} at {{sponsor.name}}" });
  expect(problems).toEqual([{ code: "missing_field", message: "Missing: event date, sponsor name. Add what’s missing or take it out of the caption, then send it again." }]);
});

it.each<[string, string | null, SendInput["platforms"], string | null, string | null]>([
  ["the caption on both", null, ["instagram", "facebook"], "Kickoff!", "Kickoff!"],
  ["its own Facebook text", "See you at {{event.name}}", ["instagram", "facebook"], "Kickoff!", "See you at Kickoff"],
  ["nothing for a platform it does not go to", null, ["facebook"], null, "Kickoff!"],
])("gives %s", (_name, facebookCaption, platforms, instagramText, facebookText) => {
  expect(sendCheck({ ...base, caption: " {{event.name}}! ", facebookCaption, platforms })).toEqual({ problems: [], instagramText, facebookText });
});

it("posts no text with a Story, whatever caption it keeps", () => {
  expect(sendCheck({ ...base, ...story, caption: "Hi", facebookCaption: "Hello", items: [storyPhoto] })).toEqual({ problems: [], instagramText: null, facebookText: null });
});

it.each<[string, Partial<SendInput>, string]>([
  ["the first line, filled", { caption: "\n{{event.name}} is here\nMore" }, "Kickoff is here"],
  ["the event", { caption: "" }, "Kickoff"],
  ["the type", { caption: "", type: "story", values: {} }, "Untitled Story"],
  ["the caption while no platform is chosen", { platforms: [], caption: "Hi", facebookCaption: "Facebook words" }, "Hi"],
  ["the Facebook text on Facebook only", { platforms: ["facebook"], caption: "Not posted", facebookCaption: "Facebook words" }, "Facebook words"],
  ["the caption on Facebook only without its own text", { platforms: ["facebook"], caption: "Hi" }, "Hi"],
  ["the event, not a Facebook text that goes nowhere", { platforms: ["instagram"], caption: "", facebookCaption: "Not posted" }, "Kickoff"],
  ["the event, not a caption a Story does not post", { type: "story", platforms: ["instagram"], caption: "Not posted" }, "Kickoff"],
  ["a line of just the most", { caption: "a".repeat(80) }, "a".repeat(80)],
  ["the start of a longer line", { caption: "a".repeat(81) }, `${"a".repeat(79)}…`],
  ["whole words up to a space", { caption: `${"a".repeat(78)} bcd` }, `${"a".repeat(78)}…`],
  ["a line cut before a family, not through it", { caption: `${"a".repeat(76)}\u{1F468}\u200D\u{1F469}\u200D\u{1F467} hi` }, `${"a".repeat(76)}…`],
  ["a line cut before a heart with its color", { caption: `${"a".repeat(78)}\u2764\uFE0F hi` }, `${"a".repeat(78)}…`],
  ["a line cut before a wave with its skin tone", { caption: `${"a".repeat(78)}\u{1F44B}\u{1F3FD} hi` }, `${"a".repeat(78)}…`],
  ["a line cut between two flags", { caption: `${"a".repeat(76)}\u{1F1FA}\u{1F1F8}\u{1F1F2}\u{1F1FD} hi` }, `${"a".repeat(76)}\u{1F1FA}\u{1F1F8}…`],
  ["a line cut before a flag of England", { caption: `${"a".repeat(76)}\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} hi` }, `${"a".repeat(76)}…`],
  ["a line cut before an accented letter", { caption: `${"a".repeat(78)}e\u0301 hi` }, `${"a".repeat(78)}…`],
  ["one clean line", { caption: "\u3164\nGo\u202e  \u{E0041}Venom" }, "Go Venom"],
])("is called by %s", (_name, extra, title) => { expect(postTitle({ ...base, ...extra })).toBe(title); });
