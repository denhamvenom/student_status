// The word lists from DESIGN.md section 9.2. Test-only: the app never imports this file.

/** Words that are banned wherever they appear in a string, in any form listed. Matching ignores case and whole words only. */
const WORDS: readonly string[] = [
  // LANGUAGE.md engineering words
  "revision", "evidence", "snapshot", "transaction", "batch key", "retry key", "integrity check", "SHA-256", "hash", "cursor", "read budget", "immutable", "exact-cent", "job", "actor",
  // LANGUAGE.md avoid list
  "log in", "login", "log-in", "log into", "log out", "logout", "logged in", "Load more", "Pending review", "Awaiting approval", "grant", "capability", "retry", "retries", "retried", "retrying", "Retry now", "Retry requested",
  // Media and platform internals
  "container", "token", "access token", "variant", "presigned", "R2", "bucket", "quota", "lease", "webhook", "Graph API", "API", "endpoint", "payload", "MIME", "EXIF", "GPS metadata",
  "magic bytes", "multipart", "part", "ETag", "CORS", "CSP", "service worker", "cache", "index", "sync", "synced", "syncing", "cron", "sweeper", "Convex", "Worker", "mutation", "query",
  "schema", "deployment", "env", "system user", "scope", "placeholder", "autosave", "saves by itself", "mockup", "demo", "timeout", "error code", "null", "undefined", "NaN",
  // AI-generic and marketing
  "seamless", "streamline", "effortless", "supercharge", "unlock", "leverage", "empower", "magic", "delightful", "game-changer", "journey", "Let's get started", "Welcome back",
  "You're all caught up", "Oops", "Uh-oh",
  // Vague status words
  "Waiting", "Going out", "Done", "Needs work", "Live preview",
];

/**
 * Ordinary English words that DESIGN.md bans only in an engineering or platform sense (a "part" of an upload, a search "index",
 * a permission "scope", a background "job", a status "Done", a "grant" of access). They stay banned, but one string may opt out with a
 * comment on the same line or the line above: `// banned-words-ok: <the reason>`. Use it sparingly. It never covers any other word.
 */
const ORDINARY_WORDS = new Set(["part", "index", "scope", "job", "done", "grant", "query", "hash", "container", "evidence", "waiting", "actor", "cache"]);

/** Phrases that are banned only when they are the whole string ("Something went wrong" alone). */
const WHOLE_STRING: readonly string[] = ["Something went wrong"];

const normalize = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordPattern = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}_])${escape(normalize(word)).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}_])`, "iu");

const patterns = WORDS.map(word => ({ word, pattern: wordPattern(word) }));

/** Why a user-facing string is not allowed, or an empty list when it is fine. */
export function bannedIn(text: string, { optedOut = false }: { optedOut?: boolean } = {}): string[] {
  const normalized = normalize(text);
  const found = patterns.filter(({ word, pattern }) => pattern.test(normalized) && !(optedOut && ORDINARY_WORDS.has(word.toLowerCase()))).map(({ word }) => word);
  const whole = normalized.trim().replace(/[.!?]+$/, "").toLowerCase();
  for (const phrase of WHOLE_STRING) if (whole === phrase.toLowerCase()) found.push(`${phrase} (alone)`);
  if (/\{\{.*?\}\}/s.test(text)) found.push("{{…}} placeholder syntax");
  return found;
}

/** The opt-out comment, with a written reason of at least three characters. */
export const OPT_OUT = /banned-words-ok:\s*\S{3,}/;

/** DESIGN.md section 9.1 form rules: no exclamation marks, em dashes, three dots (use …), straight quotes or apostrophes, or emoji. */
export function formProblems(text: string): string[] {
  const problems: string[] = [];
  if (text.includes("!")) problems.push("exclamation mark");
  if (text.includes("—")) problems.push("em dash");
  if (text.includes("...")) problems.push("three dots instead of …");
  if (text.includes("'")) problems.push("straight apostrophe (use ’)");
  if (text.includes('"')) problems.push("straight quote (use “ ”)");
  if (/\p{Extended_Pictographic}/u.test(text)) problems.push("emoji");
  return problems;
}
