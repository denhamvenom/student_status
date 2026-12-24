// Pure helpers for caption text and directory entries (Venom Media M4). No Convex imports, so the Media app can use them too.
// Every function here is a rule from IMPLEMENTATION.md 4 (captionTemplates, directoryOrgs) and 3.5 (organizations only, never people).

/** The event and team details a caption template can hold. The words people read for each live in apps/media/src/copy.ts. */
export const CAPTION_FIELDS = ["event.name", "event.date", "event.time", "event.location", "event.when", "team.number", "sponsor.name", "student.name", "student.subteam"] as const;
export type CaptionField = (typeof CAPTION_FIELDS)[number];

export function isCaptionField(key: string): key is CaptionField {
  return (CAPTION_FIELDS as readonly string[]).includes(key);
}

/** How a field is written inside stored caption text. */
export function fieldToken(field: CaptionField): string {
  return `{{${field}}}`;
}

export type TextPart = { kind: "text"; text: string } | { kind: "field"; field: CaptionField };

const TOKEN = /\{\{([a-z]+\.[a-z]+)\}\}/g;

/** Splits stored caption text into plain pieces and known fields. An unknown or malformed `{{…}}` stays plain text. */
export function splitCaption(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const key = match[1];
    if (!isCaptionField(key)) continue;
    if (match.index > last) parts.push({ kind: "text", text: text.slice(last, match.index) });
    parts.push({ kind: "field", field: key });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}

export const MAX_CAPTION_LENGTH = 2200;
export const MAX_HASHTAGS = 30;
export const MAX_TEMPLATE_NAME = 60;

export type CaptionProblem = "empty" | "tooLong" | "controlCharacters" | "hiddenCharacters" | "unknownField";

/**
 * Invisible or direction-changing characters that look like nothing on screen but change what is posted: C1 controls, zero-width space,
 * the Arabic letter mark, left-to-right and right-to-left marks, line and paragraph separators, embeds and overrides, invisible operators
 * and the byte order mark. Caption texts allow the zero-width non-joiner and joiner (U+200C, U+200D), because emoji such as the woman
 * technologist and the rainbow flag are built with them. Captions are plain text, so no other set applies.
 */
const HIDDEN_IN_CAPTION = /[\u0080-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
/**
 * Names, handles and Page names are short plain labels, so every character Unicode marks Default_Ignorable_Code_Point is refused (soft hyphen,
 * Arabic letter mark, Hangul and half-width fillers, zero-width characters and joiners, direction marks and overrides, invisible operators,
 * variation selectors including FE0E and FE0F, the byte order mark, tag characters), plus C1 controls, the line and paragraph separators
 * and the interlinear annotation marks U+FFF9 to U+FFFB.
 */
const HIDDEN_IN_NAME = /[\p{Default_Ignorable_Code_Point}\u0080-\u009f\u2028\u2029\ufff9-\ufffb]/u;

/** True when the text has something a person can see: not only spaces and the zero-width joiners that caption texts allow. */
export function hasVisibleText(text: string): boolean {
  return /[^\s\u200c\u200d]/.test(text);
}

export function hasHiddenCaptionCharacters(text: string): boolean {
  return HIDDEN_IN_CAPTION.test(text);
}

const ALL_HIDDEN_IN_CAPTION = new RegExp(HIDDEN_IN_CAPTION, "g");
/** The text without the characters a caption refuses. For names nobody typed here (files and folders), which are cleaned, not refused. Emoji stay whole. */
export function withoutHiddenCharacters(text: string): string {
  return text.replace(ALL_HIDDEN_IN_CAPTION, "");
}

export function hasHiddenNameCharacters(text: string): boolean {
  return HIDDEN_IN_NAME.test(text);
}

export const HIDDEN_TEXT_MESSAGE = "That text has hidden characters that can’t be posted. Retype it or paste it as plain text.";

/** Plain text only: new lines and tabs are fine, other control characters and hidden characters are not. Unknown or half-written fields are refused so they never reach a post. */
export function captionProblem(text: string, options: { allowEmpty: boolean }): CaptionProblem | null {
  const trimmed = text.trim();
  // A text of only spaces and joiners has nothing to show, so it is empty.
  if (!hasVisibleText(trimmed)) return options.allowEmpty ? null : "empty";
  if (trimmed.length > MAX_CAPTION_LENGTH) return "tooLong";
  if (hasHiddenCaptionCharacters(trimmed)) return "hiddenCharacters";
  // eslint-disable-next-line no-control-regex -- the point of the check
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) return "controlCharacters";
  const leftover = trimmed.replace(TOKEN, (whole, key: string) => (isCaptionField(key) ? "" : whole));
  if (leftover.includes("{{") || leftover.includes("}}")) return "unknownField";
  return null;
}

const HASHTAG_IN_TEXT = /(?<![\p{L}\p{N}_])#([\p{L}\p{N}_]{1,100})/gu;

/** Distinct hashtags (case does not matter) in the caption text and the hashtags line together. Instagram allows 30 in one caption. */
export function countHashtags(body: string, hashtags: readonly string[]): number {
  const seen = new Set<string>(hashtags.map(tag => tag.toLowerCase()));
  for (const match of body.matchAll(HASHTAG_IN_TEXT)) seen.add(match[1].toLowerCase());
  return seen.size;
}

/**
 * Length of the Instagram caption as it will be written: the text, then the hashtags on their own line. The text still has its fields
 * in it ({{event.name}}), so this is a floor: M6 must check the length again on the filled-in caption, where the event name and date are words.
 */
export function captionLengthWithHashtags(body: string, hashtags: readonly string[]): number {
  return body.trim().length + (hashtags.length > 0 ? 2 + formatHashtags(hashtags).length : 0);
}

/**
 * The search text as the index reads it: lowercase words with no leading @, at most 16 words and 100 characters (whole code points). Longer input is cut, never refused.
 * A word with no letter or number in it ("@", "...") is dropped, so text that is only marks gives "" and the caller searches for nothing.
 */
export function searchTerms(text: string): string {
  const words = text.toLowerCase().split(/\s+/).map(word => word.replace(/^@+/, "")).filter(word => /[\p{L}\p{N}]/u.test(word)).slice(0, 16).join(" ");
  // Cut by whole characters: an emoji is two code units, and cutting between them would leave half of one.
  return Array.from(words).slice(0, 100).join("").trim();
}

/** One hashtag without its #: letters, numbers and underscores. */
export function isHashtagWord(tag: string): boolean {
  return /^[\p{L}\p{N}_]{1,100}$/u.test(tag);
}

/** "#FRC8044 #DenhamVenom" or "FRC8044, DenhamVenom" to ["FRC8044", "DenhamVenom"] without the #. Returns null when a piece is not a hashtag. */
export function parseHashtags(text: string): string[] | null {
  const pieces = text.split(/[\s,]+/).filter(Boolean);
  const tags: string[] = [];
  for (const piece of pieces) {
    const tag = piece.replace(/^#/, "");
    if (!isHashtagWord(tag)) return null;
    if (!tags.some(existing => existing.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  return tags;
}

export function formatHashtags(tags: readonly string[]): string {
  return tags.map(tag => `#${tag}`).join(" ");
}

// ---- Directory ----

/** The six groups from the demo directory. Labels live in copy.ts. */
export const DIRECTORY_CATEGORIES = ["first", "teams", "sponsors", "companies", "schools", "media"] as const;
export type DirectoryCategory = (typeof DIRECTORY_CATEGORIES)[number];

export const MAX_ORG_NAME = 100;
const INSTAGRAM_HANDLE = /^[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,28}[A-Za-z0-9_])?$/;

/** Instagram handles are not case sensitive, so they are stored lowercase without the @. Null when it is not a handle. */
export function normalizeInstagramHandle(text: string): string | null {
  const handle = text.trim().replace(/^@+/, "");
  return INSTAGRAM_HANDLE.test(handle) ? handle.toLowerCase() : null;
}

/** Page and account IDs are numbers written as text. */
export function isNumericId(text: string): boolean {
  return /^\d{5,25}$/.test(text);
}

export function isTeamNumber(text: string): boolean {
  return /^\d{1,5}$/.test(text);
}

/** Plain one-line text with no control characters (names). */
export function isPlainLine(text: string): boolean {
  // eslint-disable-next-line no-control-regex -- the point of the check
  return !/[\u0000-\u001f\u007f]/.test(text);
}

/** A name as shown: trimmed, with runs of spaces collapsed. */
export function tidyName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** What two names are compared on, so "Denham ISD" and "denham  isd" are the same name. */
export function nameKey(name: string): string {
  return tidyName(name).toLowerCase();
}

type SearchParts = { name: string; instagramHandle?: string | undefined; facebookPageName?: string | undefined; frcTeamNumber?: string | undefined };

/** What the search index reads: name, Instagram handle, Facebook Page name and team number, lowercase. */
export function directorySearchText(parts: SearchParts): string {
  return [parts.name, parts.instagramHandle, parts.facebookPageName, parts.frcTeamNumber].filter(Boolean).join(" ").toLowerCase();
}

type TagSource = { verifiedAt?: number | undefined; archived: boolean; instagramHandle?: string | undefined; instagramUserId?: string | undefined; facebookPageName?: string | undefined; facebookPageId?: string | undefined };

/**
 * The only place an organization becomes a candidate for an Instagram tag, collaborator or Facebook mention (IMPLEMENTATION.md 5.3, L3).
 * Posting code must call this and use what it returns. It returns nothing for an entry that is not verified or is archived, and it never
 * reads free text: only the stored identifiers of a Reviewer-verified organization.
 */
export function verifiedTagTarget(org: TagSource): { instagramHandle: string | null; instagramUserId: string | null; facebookPageName: string | null; facebookPageId: string | null } | null {
  if (org.verifiedAt === undefined || org.archived) return null;
  const target = { instagramHandle: org.instagramHandle ?? null, instagramUserId: org.instagramUserId ?? null, facebookPageName: org.facebookPageName ?? null, facebookPageId: org.facebookPageId ?? null };
  return target.instagramHandle || target.facebookPageName ? target : null;
}
