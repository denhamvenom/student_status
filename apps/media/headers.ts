/** Builds the _headers text for one deployment (IMPLEMENTATION.md section 2, "Headers"). */

export type HeaderHosts = {
  /** Value of VITE_CONVEX_URL, for example https://happy-animal-123.convex.cloud */
  convexUrl: string | undefined;
  /** The one R2 bucket host (build value MEDIA_R2_HOST). Unset until R2 uploads exist. */
  r2Host?: string | undefined;
};

/**
 * Reads a build value as the https address of one host under a fixed domain and returns that host, lowercased.
 * Anything else throws: spaces, line breaks and semicolons (which could add a header or a policy directive),
 * a port, a path, a query, userinfo, or any other host name.
 */
function pinnedHost(value: string | undefined, hostPattern: RegExp, name: string, expected: string): string {
  const fail = () => new Error(`${name} must be ${expected}.`);
  const raw = value?.trim() ?? "";
  if (!/^[\x21-\x7e]+$/.test(raw) || /^[a-z]+:\/\/[^/]*:/i.test(raw)) throw fail();
  let url: URL;
  try { url = new URL(raw); } catch { throw fail(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || url.pathname !== "/" || !hostPattern.test(url.hostname)) throw fail();
  return url.hostname;
}

/** The Content Security Policy, pinned to the one Convex deployment host (no wildcard). */
export function contentSecurityPolicy({ convexUrl, r2Host }: HeaderHosts): string {
  const host = pinnedHost(convexUrl, /^[a-z0-9-]+\.convex\.cloud$/, "VITE_CONVEX_URL", "the https://<deployment>.convex.cloud address of one Convex deployment");
  const name = host.slice(0, -".convex.cloud".length);
  const cloud = `https://${host}`;
  const socket = `wss://${host}`;
  const site = `https://${name}.convex.site`;
  const r2 = r2Host ? `https://${pinnedHost(r2Host, /^[a-z0-9]+\.r2\.cloudflarestorage\.com$/, "MEDIA_R2_HOST", "https://<account>.r2.cloudflarestorage.com")}` : null;
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    `img-src 'self' data: blob: ${cloud}`,
    `media-src 'self' blob: ${cloud}${r2 ? ` ${r2}` : ""}`,
    `connect-src 'self' ${cloud} ${socket} ${site}${r2 ? ` ${r2}` : ""}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  return directives.join("; ");
}

/**
 * The browser must ask the server for /sw.js every time. A cached copy would hide a new version, and with it the kill switch
 * (IMPLEMENTATION.md section 2.1, A-L1). `no-cache` still allows the cached copy to be reused after the server confirms it is current.
 */
export const SERVICE_WORKER_CACHE_CONTROL = "no-cache";

export function headersFile(hosts: HeaderHosts): string {
  return [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: no-referrer",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
    "  X-Frame-Options: DENY",
    "  Cross-Origin-Opener-Policy: same-origin",
    `  Content-Security-Policy: ${contentSecurityPolicy(hosts)}`,
    "/sw.js",
    `  Cache-Control: ${SERVICE_WORKER_CACHE_CONTROL}`,
    "",
  ].join("\n");
}
