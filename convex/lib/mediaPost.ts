import { countHashtags, countMentions, hasVisibleText, HIDDEN_TEXT_MESSAGE, isCaptionField, MAX_CAPTION_LENGTH, MAX_HASHTAGS, MAX_MENTIONS, plainTextProblem, visibleText, type GraphicField } from "./mediaFields";
import { fillCaption, type FieldValues } from "./mediaFill";
import type { MediaVariantTarget, PostPlatform, PostType } from "./mediaValidators";

// The rules for a post (Venom Media M6, PLAN.md 4). Pure, so Compose shows what is missing with the same code that the server refuses with.
// A draft only has to stay inside the bounds below; sending needs `sendCheck` to find nothing.

/** A draft's text may be too long to post while it is being written. */
export const MAX_DRAFT_TEXT = 10_000;
export const MAX_POST_ITEMS = 10;
export const MAX_POST_TAGS = 20;
export const MAX_POST_TITLE = 80;
/** Story videos, in the same decimal megabytes as MAX_VIDEO_BYTES. */
export const MAX_STORY_VIDEO_BYTES = 100_000_000;

/** The names of the fields inside a sentence: "Missing: event name". */
const FIELD_WORDS: Record<GraphicField, string> = {
  "event.name": "event name", "event.date": "event date", "event.time": "start time", "event.location": "location", "event.when": "time until", "event.days": "days to go",
  "team.number": "team number", "sponsor.name": "sponsor name", "student.name": "student name", "student.subteam": "subteam",
};
export const missingText = (fields: readonly GraphicField[]) => `Missing: ${fields.map(field => FIELD_WORDS[field]).join(", ")}`;

/** The one saved picture a photo needs. A Reel has no photos. */
export const pictureTargetFor = (type: PostType) => (type === "story" ? "ig_story" : "ig_feed") satisfies MediaVariantTarget;

type VideoLength = { minMs: number; maxMs: number; words: string };
/** Known lengths only. PLAN.md 4 has none for a video in a Post, so none is checked there. */
const VIDEO_LENGTHS: Record<PostType, Partial<Record<PostPlatform, VideoLength>>> = {
  post: {},
  reel: {
    instagram: { minMs: 3_000, maxMs: 15 * 60_000, words: "An Instagram Reel can be 3 seconds to 15 minutes long." },
    facebook: { minMs: 3_000, maxMs: 90_000, words: "A Facebook Reel can be 3 to 90 seconds long." },
  },
  story: { instagram: { minMs: 3_000, maxMs: 60_000, words: "A Story video can be 3 to 60 seconds long." } },
};

export type SendItem = {
  kind: "image" | "video";
  state: "uploading" | "snapshotting" | "checking" | "ready" | "failed";
  bytes: number;
  /** Null when the file does not say. */
  durationMs: number | null;
  /** What the saved picture of a photo is for, or null when it has none. */
  pictureTarget: MediaVariantTarget | null;
};
export type SendInput = { type: PostType; platforms: readonly PostPlatform[]; caption: string; facebookCaption: string | null; items: readonly SendItem[]; plannedAt: number | null; now: number; values: FieldValues };
export type SendProblemCode =
  | "no_platform" | "planned_passed" | "story_facebook" | "story_caption" | "item_count" | "item_copying" | "item_failed" | "no_picture" | "video_length" | "video_size"
  | "no_caption" | "text_characters" | "unknown_field" | "missing_field" | "too_long" | "too_many_hashtags" | "too_many_mentions";
export type SendProblem = { code: SendProblemCode; message: string };

function itemProblems({ type, platforms, items }: SendInput): SendProblem[] {
  const problems: SendProblem[] = [];
  const videos = items.filter(item => item.kind === "video");
  switch (type) {
    case "post":
      if (items.length < 1) problems.push({ code: "item_count", message: "Add a photo or video first." });
      if (items.length > MAX_POST_ITEMS) problems.push({ code: "item_count", message: `A Post can have up to ${MAX_POST_ITEMS} photos and videos. Remove some, then send it again.` });
      break;
    case "reel":
      if (items.length !== 1 || videos.length !== 1) problems.push({ code: "item_count", message: "A Reel is one video. Choose one video, then send it again." });
      break;
    case "story":
      if (items.length !== 1) problems.push({ code: "item_count", message: "A Story is one photo or one video. Choose one, then send it again." });
      break;
    default: { const unreachable: never = type; throw new Error(`Unknown post type: ${String(unreachable)}`); }
  }
  if (items.some(item => item.state === "failed")) problems.push({ code: "item_failed", message: "A photo or video in this post couldn’t be added. Remove it or choose another one." });
  if (items.some(item => item.state !== "failed" && item.state !== "ready")) problems.push({ code: "item_copying", message: "A photo or video is still being added. Wait until it’s ready, then send the post again." });
  if (items.some(item => item.kind === "image" && item.state === "ready" && item.pictureTarget !== pictureTargetFor(type))) {
    problems.push({ code: "no_picture", message: "A photo in this post isn’t saved for this type of post yet. Open the post, save it, then send it again." });
  }
  for (const platform of platforms) {
    const length = VIDEO_LENGTHS[type][platform];
    if (length && videos.some(video => video.durationMs !== null && (video.durationMs < length.minMs || video.durationMs > length.maxMs))) problems.push({ code: "video_length", message: `${length.words} Choose another video.` });
  }
  if (type === "story" && videos.some(video => video.bytes > MAX_STORY_VIDEO_BYTES)) problems.push({ code: "video_size", message: "A Story video can be up to 100 MB. Choose a smaller one." });
  return problems;
}

/** One platform's text, filled in, and what is wrong with it. The limits count the filled text, never the text with its fields. */
function platformText(platform: PostPlatform, raw: string, name: "caption" | "Facebook text", values: FieldValues): { text: string; problems: SendProblem[] } {
  const { text: filled, missing } = fillCaption(raw, values);
  const text = filled.trim();
  const problems: SendProblem[] = [];
  if (!hasVisibleText(raw)) problems.push({ code: "no_caption", message: name === "caption" ? "Write a caption first." : "Write the Facebook text first." });
  // Asked of the text as written: a name that was filled in is already clean.
  const unfit = plainTextProblem(raw.trim(), isCaptionField);
  if (unfit === "unknownField") problems.push({ code: "unknown_field", message: "Use Insert field to add event details." });
  else if (unfit) problems.push({ code: "text_characters", message: HIDDEN_TEXT_MESSAGE });
  if (missing.length > 0) problems.push({ code: "missing_field", message: `${missingText(missing)}. Add what’s missing or take it out of the ${name}, then send it again.` });
  if (text.length > MAX_CAPTION_LENGTH) problems.push({ code: "too_long", message: `The ${name} is ${text.length.toLocaleString("en-US")} characters with the event details in it. Shorten it to ${MAX_CAPTION_LENGTH.toLocaleString("en-US")}.` });
  if (platform === "instagram") {
    const hashtags = countHashtags(text, []), mentions = countMentions(text);
    if (hashtags > MAX_HASHTAGS) problems.push({ code: "too_many_hashtags", message: `This caption has ${hashtags} hashtags. Use up to ${MAX_HASHTAGS}.` });
    if (mentions > MAX_MENTIONS) problems.push({ code: "too_many_mentions", message: `This caption has ${mentions} @mentions. Use up to ${MAX_MENTIONS}.` });
  }
  return { text, problems };
}

/**
 * Everything that stops this post from being sent, first things first, and the text for each platform it goes to (null where there is none).
 * Facebook gets its own text when there is one, else the caption. Only text that will be posted is checked.
 */
export function sendCheck(input: SendInput): { problems: SendProblem[]; instagramText: string | null; facebookText: string | null } {
  const { type, platforms, caption, facebookCaption, values } = input;
  const problems: SendProblem[] = [];
  if (platforms.length < 1) problems.push({ code: "no_platform", message: "Pick a platform." });
  if (type === "story" && platforms.includes("facebook")) problems.push({ code: "story_facebook", message: "Stories go to Instagram only. Turn off Facebook, then send it again." });
  if (input.plannedAt !== null && input.plannedAt < input.now) problems.push({ code: "planned_passed", message: "The planned time has passed. Pick a later time or clear it, then send it again." });
  problems.push(...itemProblems(input));
  if (type === "story") {
    if (hasVisibleText(caption) || (facebookCaption !== null && hasVisibleText(facebookCaption))) problems.push({ code: "story_caption", message: "A Story has no caption. Clear the caption, then send it again." });
    return { problems, instagramText: null, facebookText: null };
  }
  const instagram = platforms.includes("instagram") ? platformText("instagram", caption, "caption", values) : null;
  const facebook = platforms.includes("facebook") ? (facebookCaption === null ? platformText("facebook", caption, "caption", values) : platformText("facebook", facebookCaption, "Facebook text", values)) : null;
  // With one text for both, what is wrong with it is said once.
  for (const problem of [...(instagram?.problems ?? []), ...(facebook?.problems ?? [])]) if (!problems.some(other => other.message === problem.message)) problems.push(problem);
  return { problems, instagramText: instagram?.text ?? null, facebookText: facebook?.text ?? null };
}

/**
 * What a post is called in lists: the first line of the text its platforms will post, else its event, else its type. Text that goes nowhere is not
 * used, because nobody checks it. While no platform is chosen, the caption is what there is.
 */
export function postTitle({ type, platforms, caption, facebookCaption, values }: Pick<SendInput, "type" | "platforms" | "caption" | "facebookCaption" | "values">): string {
  const posted = type === "story" ? [] : [...(platforms.includes("instagram") || platforms.length < 1 ? [caption] : []), ...(platforms.includes("facebook") ? [facebookCaption ?? caption] : [])];
  for (const text of posted) {
    const line = fillCaption(text, values).text.split("\n").map(visibleText).find(hasVisibleText);
    if (line) return Array.from(line).slice(0, MAX_POST_TITLE).join("");
  }
  return values["event.name"] ?? { post: "New post", reel: "New Reel", story: "New Story" }[type];
}
