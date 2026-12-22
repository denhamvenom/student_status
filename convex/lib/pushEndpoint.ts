/** Web Push endpoints are fetched by the server, so only the known push services over HTTPS are allowed (SSRF guard). */
const EXACT_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const SUFFIX_HOSTS = [".push.apple.com", ".notify.windows.com"];
/** Longest DNS name; url.parse() turns a host above 255 characters into an empty one. */
const MAX_HOST = 253;

/**
 * web-push connects to the host `url.parse()` finds, which can differ from the one `new URL()` finds (`evil.example;.push.apple.com`).
 * So only plain addresses pass, which both read the same way: printable ASCII without a backslash, a short host of letters,
 * digits, dots and hyphens, and exactly `https://host/` or `https://host:443/` at the start.
 */
export function isAllowedPushEndpoint(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  if (url.port !== "" && url.port !== "443") return false;
  const host = url.hostname;
  if (/[^\x21-\x7e]|\\/.test(value) || host.length > MAX_HOST || !/^[a-z0-9.-]+$/.test(host)) return false;
  if (!value.startsWith(`https://${host}/`) && !value.startsWith(`https://${host}:443/`)) return false;
  return EXACT_HOSTS.has(host) || SUFFIX_HOSTS.some(suffix => host.length > suffix.length && host.endsWith(suffix));
}
