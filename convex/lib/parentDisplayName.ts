/**
 * A Parent's name as a report or an assistant may show it. A Parent who signs in with an email code gets their email saved as their
 * name until they save a real one (parentEmailAuth), so a stored name can be an email address. This never lets that out:
 * an empty name, a name with "@" in it, or a name equal to the account's email (any capitalization) is "Parent".
 */
export const PARENT_FALLBACK_NAME = "Parent";

/** The trimmed name when it is a real name; null when it is empty or email-shaped. Use it to search names too. */
export function usableParentName(name: string | null | undefined, email?: string | null): string | null {
  const trimmed = (name ?? "").trim();
  if (!trimmed || trimmed.includes("@")) return null;
  if (email && trimmed.toLowerCase() === email.trim().toLowerCase()) return null;
  return trimmed;
}

export function parentDisplayName(name: string | null | undefined, email?: string | null): string {
  return usableParentName(name, email) ?? PARENT_FALLBACK_NAME;
}
