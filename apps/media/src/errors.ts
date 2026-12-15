import { ConvexError } from "convex/values";

/**
 * The words to show when a request fails. A rule the person can fix comes from the server as a ConvexError with a sentence
 * (convex/media/*.ts), and is shown as written. Anything else (a lost connection, a bug) gets the screen's own fallback,
 * so no raw error text, address or id reaches the page.
 */
export function messageFor(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && typeof error.data === "string" && error.data.trim()) return error.data;
  return fallback;
}
