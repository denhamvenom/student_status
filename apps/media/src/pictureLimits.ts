import { DAILY_PICTURE_BYTES, MEGABYTES_PER_DAY_RANGE, PICTURE_LIMIT_PER_HOUR, PICTURES_PER_HOUR_RANGE } from "../../../convex/lib/mediaLibrary";
import { pictureLimits as copy } from "./copy";

// The saved-picture limits on Settings: the words for a person's limits, and the form turned into what the server takes.
// A null number means the standard limit. The server (convex/media/library.ts) is the one that decides.

/** The server's standard limits. The daily size is shown in MB, and 1 MB is 1,000,000 bytes. */
export const STANDARD_LIMITS = { picturesPerHour: PICTURE_LIMIT_PER_HOUR, megabytesPerDay: DAILY_PICTURE_BYTES / 1_000_000 } as const;
export const LIMIT_RANGES = { picturesPerHour: PICTURES_PER_HOUR_RANGE, megabytesPerDay: MEGABYTES_PER_DAY_RANGE } as const;

export type LimitField = keyof typeof STANDARD_LIMITS;
export const LIMIT_FIELDS: readonly LimitField[] = ["picturesPerHour", "megabytesPerDay"];
type OwnLimits = Record<LimitField, number | null>;
export type LimitDraft = Record<LimitField, string>;
export type LimitProblems = Partial<Record<LimitField, string>>;

/** "Standard" when both are, otherwise both numbers, so the one that is standard is visible too. */
export function limitsInWords(own: OwnLimits): string {
  if (own.picturesPerHour === null && own.megabytesPerDay === null) return copy.standard;
  return copy.own(own.picturesPerHour ?? STANDARD_LIMITS.picturesPerHour, own.megabytesPerDay ?? STANDARD_LIMITS.megabytesPerDay);
}

/** What the fields hold when the form opens: the numbers in force for this person. */
export function draftOfLimits(own: OwnLimits): LimitDraft {
  return {
    picturesPerHour: String(own.picturesPerHour ?? STANDARD_LIMITS.picturesPerHour),
    megabytesPerDay: String(own.megabytesPerDay ?? STANDARD_LIMITS.megabytesPerDay),
  };
}

function readField(text: string, field: LimitField): { ok: true; value: number | null } | { ok: false; message: string } {
  const { min, max } = LIMIT_RANGES[field];
  if (!text.trim()) return { ok: false, message: copy.missing(min, max) };
  const value = Number(text);
  if (!(Number.isInteger(value) && value >= min && value <= max)) return { ok: false, message: copy.invalid(min, max) };
  return { ok: true, value: value === STANDARD_LIMITS[field] ? null : value };
}

/**
 * What the form sends for the person as they were when it opened, so a change someone else saved since then is refused, not written over.
 * Both fields are checked together, so each one that is wrong gets its message. A standard number is saved as null.
 */
export function readLimits<UserId>(
  person: { userId: UserId; revision: number },
  draft: LimitDraft,
): { ok: true; args: OwnLimits & { userId: UserId; expectedRevision: number } } | { ok: false; problems: LimitProblems } {
  const hourly = readField(draft.picturesPerHour, "picturesPerHour");
  const daily = readField(draft.megabytesPerDay, "megabytesPerDay");
  if (hourly.ok && daily.ok) return { ok: true, args: { userId: person.userId, picturesPerHour: hourly.value, megabytesPerDay: daily.value, expectedRevision: person.revision } };
  return { ok: false, problems: { ...(hourly.ok ? {} : { picturesPerHour: hourly.message }), ...(daily.ok ? {} : { megabytesPerDay: daily.message }) } };
}
