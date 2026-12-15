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

export type CaptionProblem = "empty" | "tooLong" | "controlCharacters" | "unknownField";

/** Plain text only: new lines and tabs are fine, other control characters are not. Unknown or half-written fields are refused so they never reach a post. */
export function captionProblem(text: string, options: { allowEmpty: boolean }): CaptionProblem | null {
  const trimmed = text.trim();
  if (!trimmed) return options.allowEmpty ? null : "empty";
  if (trimmed.length > MAX_CAPTION_LENGTH) return "tooLong";
  // eslint-disable-next-line no-control-regex -- the point of the check
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) return "controlCharacters";
  const leftover = trimmed.replace(TOKEN, (whole, key: string) => (isCaptionField(key) ? "" : whole));
  if (leftover.includes("{{") || leftover.includes("}}")) return "unknownField";
  return null;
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
