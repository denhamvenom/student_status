// Pure helpers for caption text and directory entries (Venom Media M4). No Convex imports, so the Media app can use them too.
// Every function here is a rule from IMPLEMENTATION.md 4 (captionTemplates, directoryOrgs) and 3.5 (organizations only, never people).

/** The event and team details a caption template can hold. The words people read for each live in apps/media/src/copy.ts. */
export const CAPTION_FIELDS = ["event.name", "event.date", "event.time", "event.location", "event.when", "team.number", "sponsor.name", "student.name", "student.subteam"] as const;
export type CaptionField = (typeof CAPTION_FIELDS)[number];

/** What a graphic can hold: the caption fields and the number of days to go. */
export const GRAPHIC_FIELDS = [...CAPTION_FIELDS, "event.days"] as const;
export type GraphicField = (typeof GRAPHIC_FIELDS)[number];

export function isGraphicField(key: string): key is GraphicField {
  return (GRAPHIC_FIELDS as readonly string[]).includes(key);
}

export function isCaptionField(key: string): key is CaptionField {
  return (CAPTION_FIELDS as readonly string[]).includes(key);
}

/** How a field is written inside stored caption text. */
export function fieldToken(field: CaptionField): string {
  return `{{${field}}}`;
}

export type TextPart<Field extends GraphicField = CaptionField> = { kind: "text"; text: string } | { kind: "field"; field: Field };

const TOKEN = /\{\{([a-z]+\.[a-z]+)\}\}/g;

/** Splits stored caption text into plain pieces and known fields. An unknown or malformed `{{…}}` stays plain text. */
export const splitCaption = (text: string): TextPart[] => splitFields(text, isCaptionField);
/** The same for a text on a graphic. */
export const splitGraphicText = (text: string): TextPart<GraphicField>[] => splitFields(text, isGraphicField);

function splitFields<Field extends GraphicField>(text: string, isField: (key: string) => key is Field): TextPart<Field>[] {
  const parts: TextPart<Field>[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const key = match[1];
    if (!isField(key)) continue;
    if (match.index > last) parts.push({ kind: "text", text: text.slice(last, match.index) });
    parts.push({ kind: "field", field: key });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}

// Instagram's limits for one caption, checked on the text as it will be posted (M6).
export const MAX_CAPTION_LENGTH = 2200;
export const MAX_HASHTAGS = 30;
export const MAX_MENTIONS = 20;
export const MAX_TEMPLATE_NAME = 60;

export type CaptionProblem = "empty" | "tooLong" | "controlCharacters" | "hiddenCharacters" | "unknownField";

/**
 * Names, handles and Page names are short plain labels, so every character Unicode marks Default_Ignorable_Code_Point is refused (soft hyphen,
 * Arabic letter mark, Hangul and half-width fillers, zero-width characters and joiners, direction marks and overrides, invisible operators,
 * variation selectors including FE0E and FE0F, the byte order mark, tag characters), plus C1 controls, the line and paragraph separators
 * and the interlinear annotation marks U+FFF9 to U+FFFB.
 */
const HIDDEN_IN_NAME = /[\p{Default_Ignorable_Code_Point}\u0080-\u009f\u2028\u2029\ufff9-\ufffb]/u;

/**
 * Longer texts (captions, words on a graphic, names from elsewhere) refuse the same characters, except the ones real writing and emoji are built
 * with: the zero-width non-joiner and joiner and the text and emoji selectors U+FE0E and U+FE0F, one at a time, and the tag characters of the
 * three flags that have them. Other tag characters or variation selectors, or a run of the four that are kept, could spell words nobody sees.
 */
const TAG_FLAGS = ["gbeng", "gbsct", "gbwls"].map(region => `\u{1F3F4}${Array.from(region, letter => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("")}\u{E007F}`);
const KEPT_OR_HIDDEN = new RegExp(`(${TAG_FLAGS.join("|")}|[\\u200c\\u200d\\ufe0e\\ufe0f])|${HIDDEN_IN_NAME.source}`, "gu");
/** Two or more of the characters that are kept one at a time. The one pair emoji are built with is the emoji selector and a joiner. */
const KEPT_RUN = /(?:\u200c|\u200d|\ufe0e|\ufe0f){2,}/g;
const EMOJI_PAIR = "\ufe0f\u200d";

/** The text without hidden characters. For names nobody typed here (events, files and folders), which are cleaned, not refused. Emoji stay whole. */
export function withoutHiddenCharacters(text: string): string {
  // Runs go last: taking out what stood between two of them can make one.
  return text.replace(KEPT_OR_HIDDEN, (_match, kept: string | undefined) => kept ?? "").replace(KEPT_RUN, run => (run === EMOJI_PAIR ? run : ""));
}

/** True when the text has something a person can see: not only spaces and characters that show nothing. */
export function hasVisibleText(text: string): boolean {
  return Array.from(text).some(character => !/\s/.test(character) && !HIDDEN_IN_NAME.test(character));
}

export function hasHiddenTextCharacters(text: string): boolean {
  return withoutHiddenCharacters(text) !== text;
}

/** For captions. The soft hyphen and U+206A pass here, as they have since M4. */
export function hasHiddenCaptionCharacters(text: string): boolean {
  return hasHiddenTextCharacters(text.replace(/[\u00ad\u206a]/g, ""));
}

export function hasHiddenNameCharacters(text: string): boolean {
  return HIDDEN_IN_NAME.test(text);
}

export const HIDDEN_TEXT_MESSAGE = "That text has hidden characters that can’t be posted. Retype it or paste it as plain text.";

/** Plain text only: new lines and tabs are fine, other control characters and hidden characters are not. Unknown or half-written fields are refused so they never reach a post. */
export function captionProblem(text: string, options: { allowEmpty: boolean }): CaptionProblem | null {
  const trimmed = text.trim();
  // A text of only spaces and characters that show nothing is empty.
  if (!hasVisibleText(trimmed)) return options.allowEmpty ? null : "empty";
  if (trimmed.length > MAX_CAPTION_LENGTH) return "tooLong";
  return plainTextProblem(trimmed, isCaptionField);
}

/** What makes a text unfit to post whatever its length: hidden or control characters, or a `{{…}}` that is not one of the fields. */
export function plainTextProblem(text: string, isField: (key: string) => boolean): Extract<CaptionProblem, "hiddenCharacters" | "controlCharacters" | "unknownField"> | null {
  if (hasHiddenCaptionCharacters(text)) return "hiddenCharacters";
  // eslint-disable-next-line no-control-regex -- the point of the check
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return "controlCharacters";
  const leftover = text.replace(TOKEN, (whole, key: string) => (isField(key) ? "" : whole));
  return leftover.includes("{{") || leftover.includes("}}") ? "unknownField" : null;
}

const HASHTAG_IN_TEXT = /(?<![\p{L}\p{N}_])#([\p{L}\p{N}_]{1,100})/gu;

/** Distinct hashtags (case does not matter) in the caption text and the hashtags line together. Instagram allows 30 in one caption. */
export function countHashtags(body: string, hashtags: readonly string[]): number {
  const seen = new Set<string>(hashtags.map(tag => tag.toLowerCase()));
  for (const match of body.matchAll(HASHTAG_IN_TEXT)) seen.add(match[1].toLowerCase());
  return seen.size;
}

/** An @ right after a letter, a number or an underscore is part of an email address, not a mention. */
const MENTION_IN_TEXT = /(?<![\p{L}\p{N}_])@[A-Za-z0-9_.]*[A-Za-z0-9_]/gu;

/** Every @mention in the text. The same account twice counts twice, the stricter reading of Instagram's limit. */
export function countMentions(text: string): number {
  return [...text.matchAll(MENTION_IN_TEXT)].length;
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

/**
 * One line without control, hidden or direction-changing characters. A lone half of a character (an emoji is two code units) goes too: the database
 * refuses a text that holds one, so a single such name could stop every write it is part of.
 */
export function visibleText(raw: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  return withoutHiddenCharacters(raw.replace(/\p{Surrogate}/gu, "").replace(/[\u0000-\u001f\u007f]/g, "")).replace(/\s+/g, " ").trim();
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
