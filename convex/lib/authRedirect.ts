export type AuthRedirectSites = {
  studentSite: string;
  /** Unset means VenomTime is not allowed as a redirect target. */
  timeclockSite?: string;
  /** Unset, empty or malformed means Venom Media is disabled: its origin is rejected. */
  mediaSite?: string;
};

/**
 * The Venom Media site as a URL, or null when Media is disabled. A malformed value must never break sign-in for the other apps,
 * so it disables Media and is reported by name only (never by value). https is required; http is allowed only for localhost.
 */
function mediaOrigin(value: string | undefined): URL | null {
  if (value === undefined || value.trim() === "") return null;
  try {
    const url = new URL(value.trim());
    const secure = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
    if (secure && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url;
  } catch {
    // Falls through to the report below.
  }
  console.error("MEDIA_SITE_URL is not a valid address, so Venom Media sign-in is disabled.");
  return null;
}

/** The OAuth callback accepts only configured application entry paths. */
export function allowedAuthRedirect(redirectTo: string, sites: AuthRedirectSites): string {
  if (redirectTo.startsWith("//") || Array.from(redirectTo).some(char => char === "\\" || char.charCodeAt(0) < 32)) throw new Error("Invalid authentication redirect");
  const student = new URL(sites.studentSite);
  const timeclock = sites.timeclockSite ? new URL(sites.timeclockSite) : null;
  const target = new URL(redirectTo, student);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) {
    throw new Error("Invalid authentication redirect");
  }
  // /connect: the consent screen for connecting an app (Claude) after sign-in.
  const studentPath = target.pathname === '/' || target.pathname === '/invite-parent' || target.pathname === '/invite-adult' || target.pathname === '/connect';
  const timeclockPath = target.pathname === '/';
  if ((target.origin === student.origin && studentPath) || (timeclock && target.origin === timeclock.origin && timeclockPath)) {
    return target.href;
  }
  // Venom Media (IMPLEMENTATION.md section 3.4) is read last, so a bad MEDIA_SITE_URL cannot affect the other apps.
  // The whole address must be exactly its origin and "/": no query, no bare "?" or "#", no return path.
  const media = mediaOrigin(sites.mediaSite);
  if (media && target.href === `${media.origin}/`) return target.href;
  throw new Error("Invalid authentication redirect");
}
