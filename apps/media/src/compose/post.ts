import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { formatHashtags, hasVisibleText, splitCaption, fieldToken, visibleText, type CaptionField } from "../../../../convex/lib/mediaFields";
import type { PostPlatform, PostType } from "../../../../convex/lib/mediaValidators";
import { chicagoInputTime, parseChicagoInput } from "../../../../src/lib/chicago-time";
import { fitsType, inDraft, itemOf, type PostFile } from "./files";

// The post while it is being written, and every change to it. Plain functions: no React, no server.
// What was typed for one type stays when the type changes, also in a saved draft: a Story only hides its caption, and the server leaves it out of what is sent.

export type ServerPost = NonNullable<FunctionReturnType<typeof api.media.posts.get>>;
export type PostContent = FunctionArgs<typeof api.media.posts.create>["content"];
export type PostStatus = ServerPost["status"];
export type CaptionTemplate = NonNullable<FunctionReturnType<typeof api.media.templates.get>>;

export type PostEvent = Omit<NonNullable<ServerPost["event"]>, "available">;
export type PostSponsor = { orgId: Id<"directoryOrgs">; name: string };
/** `handle` and `page` are null when the entry has none, and undefined until they have been looked up: a reopened post has only the name. */
export type PostTag = { orgId: Id<"directoryOrgs">; name: string; handle?: string | null; page?: string | null; inPhoto: boolean };

export type Words = {
  type: PostType;
  caption: string;
  /** Null: Facebook gets the caption. */
  facebookCaption: string | null;
  tags: PostTag[];
  instagram: boolean;
  facebook: boolean;
  event: PostEvent | null;
  sponsor: PostSponsor | null;
  /** As the two boxes hold them: "2027-01-08" and "09:00", or empty. Central time. */
  date: string;
  time: string;
  captionTemplateId: Id<"captionTemplates"> | null;
};

export const emptyWords = (): Words => ({
  type: "post", caption: "", facebookCaption: null, tags: [], instagram: true, facebook: true, event: null, sponsor: null, date: "", time: "", captionTemplateId: null,
});

export function wordsOf(post: ServerPost): Words {
  const [date, time] = post.plannedAt === null ? ["", ""] : chicagoInputTime(post.plannedAt).split("T");
  return {
    type: post.type, caption: post.caption, facebookCaption: post.facebookCaption,
    tags: post.tags.map(({ orgId, name, inPhoto }) => ({ orgId, name, inPhoto })),
    instagram: post.platforms.includes("instagram"),
    // A stored Story is never on Facebook, which says nothing about what its author wants if it becomes a Post.
    facebook: post.type === "story" || post.platforms.includes("facebook"),
    event: post.event && { eventId: post.event.eventId, name: post.event.name, startsAt: post.event.startsAt, destination: post.event.destination, locationType: post.event.locationType, allDay: post.event.allDay },
    sponsor: post.sponsor && { orgId: post.sponsor.orgId, name: post.sponsor.name },
    date, time, captionTemplateId: post.captionTemplateId,
  };
}

/** Where the post goes. A Story goes to Instagram and nowhere else. */
export function platformsOf({ type, instagram, facebook }: Pick<Words, "type" | "instagram" | "facebook">): PostPlatform[] {
  if (type === "story") return ["instagram"];
  return [...(instagram ? ["instagram" as const] : []), ...(facebook ? ["facebook" as const] : [])];
}

/** A date box hands over the year while it is being typed: 2, 20, 202, 2027. Nothing is planned before this one. */
const FIRST_YEAR = 2000;
const isWholeDate = (date: string) => /^\d{4}-/.test(date) && Number(date.slice(0, 4)) >= FIRST_YEAR;

export type Planned = { status: "none" } | { status: "set"; at: number } | { status: "unfinished"; missing: "date" | "time" } | { status: "impossible" };

/** "impossible" is an hour the clocks skip in spring. */
export function plannedOf({ date, time }: Pick<Words, "date" | "time">): Planned {
  if (!date && !time) return { status: "none" };
  if (!isWholeDate(date)) return { status: "unfinished", missing: "date" };
  if (!time) return { status: "unfinished", missing: "time" };
  const at = parseChicagoInput(`${date}T${time.slice(0, 5)}`);
  return Number.isNaN(at) ? { status: "impossible" } : { status: "set", at };
}

export const plannedAtOf = (words: Pick<Words, "date" | "time">) => {
  const planned = plannedOf(words);
  return planned.status === "set" ? planned.at : null;
};

/** What is saved. Always built the same way, so two contents are the same when their text is. */
export function contentOf(words: Words, onScreen: readonly PostFile[]): PostContent {
  // A tile whose replacement has not arrived is saved as the file it is replacing.
  const files = onScreen.map(file => inDraft(file, words.type));
  return {
    type: words.type,
    caption: words.caption,
    facebookCaption: words.facebookCaption !== null && hasVisibleText(words.facebookCaption) ? words.facebookCaption : null,
    items: files.flatMap(file => itemOf(file, words.type) ?? []),
    tags: words.tags.map(({ orgId, inPhoto }) => ({ orgId, ...(inPhoto && canTagInPhoto(words.type, files) ? { inPhoto } : {}) })),
    platforms: platformsOf(words),
    eventId: words.event?.eventId ?? null, sponsorOrgId: words.sponsor?.orgId ?? null, plannedAt: plannedAtOf(words),
    captionTemplateId: words.captionTemplateId,
  };
}

/** What is stored now, written the way `contentOf` writes it. What the screen adds by itself, as a Reel's first cover, then counts as a change. */
export function storedContent(post: ServerPost): PostContent {
  return {
    type: post.type, caption: post.caption, facebookCaption: post.facebookCaption,
    items: post.items.map(({ assetId, variantIds, coverMs }) => ({ assetId, variantIds, ...(coverMs === null ? {} : { coverMs }) })),
    tags: post.tags.map(({ orgId, inPhoto }) => ({ orgId, ...(inPhoto ? { inPhoto } : {}) })),
    platforms: post.platforms, eventId: post.event?.eventId ?? null, sponsorOrgId: post.sponsor?.orgId ?? null, plannedAt: post.plannedAt, captionTemplateId: post.captionTemplateId,
  };
}

export const sameContent = (a: PostContent, b: PostContent) => JSON.stringify(a) === JSON.stringify(b);

/** Whether there is anything a person would miss. The type and the platforms alone do not make a draft. */
export const worthSaving = (content: PostContent) =>
  hasVisibleText(content.caption) || content.facebookCaption !== null || content.items.length > 0 || content.tags.length > 0
  || content.eventId !== null || content.sponsorOrgId !== null || content.plannedAt !== null || content.captionTemplateId !== null;

/** An organization is marked in a photo, so there has to be one, and Stories have no such marks. */
export const canTagInPhoto = (type: PostType, files: readonly Pick<PostFile, "kind">[]) => type !== "story" && files.some(file => file.kind === "image");

const MAX_FILES: Record<PostType, number> = { post: 10, reel: 1, story: 1 };
export const maxFiles = (type: PostType) => MAX_FILES[type];

/** The files a post of this type can hold, first ones first. */
export function filesThatFit<File extends Pick<PostFile, "kind">>(files: readonly File[], type: PostType): File[] {
  return files.filter(file => fitsType(file, type)).slice(0, MAX_FILES[type]);
}

/** The template's words as one caption: its text, then its hashtags on their own line, as `captionLengthWithHashtags` counts them. */
export function templateWords(template: Pick<CaptionTemplate, "_id" | "body" | "facebook" | "hashtags">): Pick<Words, "caption" | "facebookCaption" | "captionTemplateId"> {
  const hashtags = template.hashtags.length > 0 ? `\n\n${formatHashtags(template.hashtags)}` : "";
  return { caption: `${template.body.trim()}${hashtags}`, facebookCaption: template.facebook, captionTemplateId: template._id };
}

/** The text with every `field` in it turned into `words`, or taken out when `words` is empty. Typed words can never become a field themselves. */
export function replaceField(text: string, field: CaptionField, words: string): string {
  const plain = visibleText(words.replace(/[{}]/g, ""));
  const replaced = splitCaption(text).map(piece => (piece.kind === "text" ? piece.text : piece.field === field ? plain : fieldToken(piece.field))).join("");
  // Taking a field out leaves the spaces from both sides of it.
  return plain ? replaced : replaced.replace(/ {2,}/g, " ").replace(/ +$/gm, "");
}

export function replaceInBoth(words: Pick<Words, "caption" | "facebookCaption">, field: CaptionField, typed: string): Pick<Words, "caption" | "facebookCaption"> {
  return { caption: replaceField(words.caption, field, typed), facebookCaption: words.facebookCaption === null ? null : replaceField(words.facebookCaption, field, typed) };
}

/** What can be done with a post in this status. */
export type Editing = "draft" | "sent" | "closed";
export function editingFor(status: PostStatus): Editing {
  switch (status) {
    case "draft": case "changes": return "draft";
    case "pending": case "approved": case "scheduled": return "sent";
    case "publishing": case "published": case "partial": case "failed": case "cancelled": return "closed";
    default: { const unreachable: never = status; throw new Error(`Unknown status: ${String(unreachable)}`); }
  }
}

/**
 * Where the button that deletes a post stands. `opened` is its status when the screen opened, null for a new post. A new one keeps the button at the
 * end, also after it saved itself, because nothing may move while somebody types.
 */
export function removePlace(opened: PostStatus | null, saved: boolean, sent: boolean): "top" | "end" | null {
  if (!saved || sent) return null;
  return opened === null ? "end" : "top";
}

/** Ids are lowercase letters and numbers of about this length. Anything else in an address is no post, and the server is not asked. */
export const looksLikeId = (text: string) => /^[a-z0-9]{25,40}$/.test(text);
