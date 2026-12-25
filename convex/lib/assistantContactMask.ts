import type { AnswerValue } from "./eventSignupExtras";

/**
 * Hides phone numbers and emails typed into free text before an assistant sees it (owner decision, December 2, 2026: a key
 * never sends phone numbers, emails or home addresses). Street addresses can't be recognized reliably, so they are not tried.
 *
 * A phone number is never sent, so anything with 7 or more digits that could be one is hidden, even when it is really a list
 * of team numbers or a range. Every repeat below is over a single kind of character, so a long answer takes linear time.
 */
export const HIDDEN = "[hidden]";

const EMAIL = /(?<![\p{L}\p{N}._%+'-])[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}.-]*\.\p{L}{2,}/gu;

const DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const YEAR = "(?:19|20)\\d\\d";
const DASH = "[-\\u2013\\u2014]";
/** Numbers that are clearly something else. They are set aside before looking for phone numbers. */
const NOT_PHONES = new RegExp(`(${[
  // 2026-12-25, 2026/12/25, 2026.12.25
  `(?<!\\d)${YEAR}(?:-${DAY}-${DAY}|/${DAY}/${DAY}|\\.${DAY}\\.${DAY})(?!\\d)`,
  // 12/25/2026, 12/25/26, 12/25
  `(?<![\\d/])${DAY}/${DAY}(?:/(?:${YEAR}|\\d\\d))?(?![\\d/])`,
  // 12.25.2026, 12-25-2026
  `(?<![\\d.])${DAY}\\.${DAY}\\.${YEAR}(?!\\d|\\.\\d)`,
  `(?<![\\d-])${DAY}-${DAY}-${YEAR}(?!\\d|-\\d)`,
  // 6:30
  "(?<!\\d)(?:[01]?\\d|2[0-3]):[0-5]\\d(?!\\d)",
  // 2025-2026
  `(?<![\\d+]|\\d[ .])${YEAR} ?${DASH} ?${YEAR}(?!\\d)`,
  // $1,234.56 and $500-1000, but not when more digits follow, as in "$20 - 555-0100"
  `\\$ ?\\d[\\d,]*(?:\\.\\d\\d?)?(?: ?${DASH} ?\\$?\\d{1,6}(?:,\\d{3})*(?:\\.\\d\\d?)?)?(?!\\d|[ .()/\\u2013\\u2014-]{1,3}\\d)`,
].join("|")})`, "g");

/** Digits with whatever people put between them: spaces (not line breaks), dots, hyphens, dashes, slashes, brackets and +. */
const NUMBER = /[+(]?\d(?:[\d()+./\t\p{Zs}\u2010-\u2015\u2212-]*\d)?/gu;
const hideNumber = (found: string) => found.replace(/\D/g, "").length >= 7 ? HIDDEN : found;

export function hideContacts(text: string): string {
  // Splitting on a captured pattern puts what was set aside at the odd positions.
  return text.replace(EMAIL, HIDDEN).split(NOT_PHONES).map((part, index) => index % 2 ? part : part.replace(NUMBER, hideNumber)).join("");
}

/** A signup answer with contacts hidden. A number answer follows the same rule as typed text. */
export function hideAnswerContacts(value: AnswerValue): AnswerValue {
  if (typeof value === "string") return hideContacts(value);
  if (Array.isArray(value)) return value.map(hideContacts);
  if (typeof value === "number" && hideContacts(String(value)) !== String(value)) return HIDDEN;
  return value;
}
