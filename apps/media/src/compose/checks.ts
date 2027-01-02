import { captionLengthWithHashtags, countHashtags, countMentions, MAX_CAPTION_LENGTH, MAX_HASHTAGS, MAX_MENTIONS, splitCaption, type CaptionField, fieldToken } from "../../../../convex/lib/mediaFields";
import { fieldValues, fillCaption, type FieldValues } from "../../../../convex/lib/mediaFill";
import { FLAGS_OFF, missingText, pictureTargetFor, sendCheck, type SendInput, type SendItem, type SendProblem } from "../../../../convex/lib/mediaPost";
import type { PostPlatform } from "../../../../convex/lib/mediaValidators";
import { compose as copy } from "./copy";
import { stageOf, type PostFile } from "./files";
import { contentOf, plannedAtOf, plannedOf, platformsOf, type PostTag, type Words } from "./post";

// What still has to be right before the post can be sent, and the words as each platform will show them. The rules are the server's own code
// (convex/lib/mediaPost.ts, mediaFill.ts); this only says where on the screen each problem is put right.

/** Where on the screen something is put right. */
export type Place = "platforms" | "when" | "media" | "caption" | "facebook" | "missing";
export type Block = { place: Place; words: string };

export const valuesFor = (words: Words, now: number): FieldValues =>
  fieldValues({ event: words.event, sponsorName: words.sponsor?.name ?? null, plannedAt: plannedAtOf(words), now });

function sendItem(file: PostFile, type: Words["type"]): SendItem {
  const stage = stageOf(file, type).at;
  const target = pictureTargetFor(type);
  return {
    kind: file.kind, state: stage === "failed" ? "failed" : stage === "adding" ? "snapshotting" : "ready",
    bytes: file.asset?.bytes ?? 0, durationMs: file.asset?.durationMs ?? null, pictureTarget: file.pictures[target] ? target : null,
  };
}

/** The Facebook kinds an Admin can turn on are not offered here yet, so they count as off. The server asks the team's own switches. */
export function sendInput(words: Words, files: readonly PostFile[], now: number): SendInput {
  const { type, caption, facebookCaption, platforms, plannedAt } = contentOf(words, files);
  return { type, caption, facebookCaption, platforms, plannedAt, now, values: valuesFor(words, now), flags: FLAGS_OFF, items: files.map(file => sendItem(file, type)) };
}

/** The texts that will be posted. Text that goes nowhere is not checked and not asked about. */
function postedTexts(words: Words): string[] {
  if (words.type === "story") return [];
  const platforms = platformsOf(words);
  const ownFacebook = words.facebookCaption !== null && contentOf(words, []).facebookCaption !== null;
  return [
    ...(platforms.includes("instagram") || !ownFacebook ? [words.caption] : []),
    ...(ownFacebook && platforms.includes("facebook") ? [words.facebookCaption ?? ""] : []),
  ];
}

export function missingFields(words: Words, now: number): CaptionField[] {
  const values = valuesFor(words, now);
  return [...new Set(postedTexts(words).flatMap(text => fillCaption(text, values).missing))];
}

/** How each missing field is put right. The details of an event come with the event, so without one they are a single thing to fix. */
export type MissingRow =
  | { kind: "event"; words: string }
  | { kind: "sponsor"; words: string }
  /** The author types these. They are never looked up (contract, decision 6). */
  | { kind: "typed"; field: "student.name" | "student.subteam"; words: string }
  /** The chosen event does not have it, so the field can only be taken out. */
  | { kind: "absent"; field: CaptionField; words: string };

export function missingRows(words: Words, now: number): MissingRow[] {
  const missing = missingFields(words, now);
  const ofEvent = missing.filter(field => field.startsWith("event."));
  const rows: MissingRow[] = [];
  if (ofEvent.length > 0 && !words.event) rows.push({ kind: "event", words: missingText(ofEvent) });
  for (const field of missing) {
    const text = missingText([field]);
    if (field === "student.name" || field === "student.subteam") rows.push({ kind: "typed", field, words: text });
    else if (field === "sponsor.name" && !words.sponsor) rows.push({ kind: "sponsor", words: text });
    else if (!field.startsWith("event.") || words.event) rows.push({ kind: "absent", field, words: text });
  }
  return rows;
}

export const usesField = (words: Words, field: CaptionField) => postedTexts(words).some(text => text.includes(fieldToken(field)));

/** The first thing that stops this post from being sent, where to fix it and in a few words what it is. Null when it can go. */
export function sendBlock(words: Words, files: readonly PostFile[], now: number): Block | null {
  const input = sendInput(words, files, now);
  const planned = plannedOf(words);
  const problem = sendCheck(input).problems.at(0);
  // The two boxes of the planned time are only known here: the server gets one moment, or none. They come after the platform, as in sendCheck.
  if (problem?.code !== "no_platform") {
    if (planned.status === "unfinished") return { place: "when", words: planned.missing === "date" ? copy.block.date : copy.block.time };
    if (planned.status === "impossible") return { place: "when", words: copy.when.impossible };
  }
  return problem ? blockFor(problem, words, input) : null;
}

function blockFor({ code, message }: SendProblem, words: Words, input: SendInput): Block {
  /** Whether the problem is in the caption, or in the text only Facebook gets. */
  const text = (): Place => {
    const usesCaption = input.facebookCaption === null || input.platforms.includes("instagram");
    return usesCaption && sendCheck({ ...input, facebookCaption: null }).problems.some(other => other.code === code) ? "caption" : "facebook";
  };
  switch (code) {
    case "no_platform": return { place: "platforms", words: copy.block.platform };
    case "story_facebook": return { place: "platforms", words: message };
    case "facebook_mix": return { place: "platforms", words: copy.block.facebookMix };
    case "facebook_photos": return { place: "platforms", words: copy.block.facebookPhotos };
    case "facebook_videos": return { place: "platforms", words: copy.block.facebookVideos };
    case "planned_passed": return { place: "when", words: copy.block.later };
    case "item_count": return { place: "media", words: copy.block.items[words.type] };
    case "item_copying": return { place: "media", words: copy.block.adding };
    case "no_picture": return { place: "media", words: copy.block.preparing };
    case "item_failed": return { place: "media", words: copy.block.failed };
    case "video_length": case "video_size": return { place: "media", words: message };
    case "no_caption": { const place = text(); return { place, words: place === "caption" ? copy.block.caption : copy.block.facebook }; }
    case "missing_field": return { place: "missing", words: missingText(missingFields(words, input.now)) };
    case "text_characters": case "unknown_field": case "too_long": case "too_many_hashtags": case "too_many_mentions": return { place: text(), words: message };
    default: { const unreachable: never = code; throw new Error(`Unknown problem: ${String(unreachable)}`); }
  }
}

export type Count = { words: string; over: boolean };

/** The limits that are close or passed, on the text as it will be posted. */
export function counts(raw: string, platform: PostPlatform, values: FieldValues): Count[] {
  const { text } = fillCaption(raw, values);
  const all: Array<[number, number, (used: string, max: string) => string]> = [[captionLengthWithHashtags(text, []), MAX_CAPTION_LENGTH, copy.count.characters]];
  if (platform === "instagram") all.push([countHashtags(text, []), MAX_HASHTAGS, copy.count.hashtags], [countMentions(text), MAX_MENTIONS, copy.count.mentions]);
  return all.filter(([used, max]) => used >= max * 0.9).map(([used, max, say]) => ({ words: say(used.toLocaleString("en-US"), max.toLocaleString("en-US")), over: used > max }));
}

export type PreviewPiece = { kind: "text" | "mention" | "missing"; text: string };

/** Instagram handles are letters, numbers, dots and underscores; a dot at the end belongs to the sentence. */
const MENTION = /(?<![\p{L}\p{N}_])@([A-Za-z0-9_.]*[A-Za-z0-9_])/gu;

/** The text as one platform shows it: fields filled in, what is missing named, and for Facebook a tagged @handle as its Page name. */
export function previewPieces(raw: string, platform: PostPlatform, tags: readonly PostTag[], values: FieldValues): PreviewPiece[] {
  const pieces: PreviewPiece[] = [];
  let before = "";
  for (const piece of splitCaption(raw)) {
    const source = piece.kind === "text" ? piece.text : fieldToken(piece.field);
    // Filled together with what comes before it: whether "Tomorrow" gets a capital depends on that.
    const done = fillCaption(before, values).text, filled = fillCaption(before + source, values);
    before += source;
    if (piece.kind === "field" && values[piece.field] === undefined) pieces.push({ kind: "missing", text: missingText([piece.field]) });
    else pieces.push(...withMentions(filled.text.slice(done.length), platform, tags));
  }
  return pieces;
}

function withMentions(text: string, platform: PostPlatform, tags: readonly PostTag[]): PreviewPiece[] {
  const pieces: PreviewPiece[] = [];
  let last = 0;
  for (const match of text.matchAll(MENTION)) {
    const page = platform === "facebook" ? tags.find(tag => tag.handle?.toLowerCase() === match[1].toLowerCase())?.page : undefined;
    if (match.index > last) pieces.push({ kind: "text", text: text.slice(last, match.index) });
    pieces.push({ kind: "mention", text: page ?? match[0] });
    last = match.index + match[0].length;
  }
  if (last < text.length) pieces.push({ kind: "text", text: text.slice(last) });
  return pieces;
}

/** Tagged organizations whose name is not in the text already. Facebook shows those by Page name under it. */
export function tagsOutsideText(raw: string, tags: readonly PostTag[]): PostTag[] {
  const written = new Set([...raw.matchAll(MENTION)].map(match => match[1].toLowerCase()));
  return tags.filter(tag => !tag.handle || !written.has(tag.handle.toLowerCase()));
}
