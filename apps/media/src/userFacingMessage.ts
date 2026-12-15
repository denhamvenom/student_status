import { ConvexError } from "convex/values";

const MAX_LENGTH = 300;
// Anything that looks like a stack, an address, a file path or a request detail is never shown. Same idea as Venom Status's src/lib/error-message.ts.
const LOOKS_TECHNICAL = /(?:\[CONVEX|\b(?:uncaught|internal|server error|stack|typeerror|referenceerror|syntaxerror|rangeerror|evalerror|aggregateerror)\b|\bat\s+\S+\s*\(|https?:\/\/|[\\/][\w.-]+\.(?:ts|tsx|js|jsx)\b|\b(?:request id|trace id|function name|deployment|failed to fetch|networkerror)\b)/i;

/**
 * The sentence the server wrote for a person (a ConvexError carrying text), or `fallback` for anything else. A plain Error, a network
 * failure or a stack is never shown: its text is for developers, so it goes to the console elsewhere and the person gets `fallback`.
 */
export function userFacingMessage(error: unknown, fallback: string): string {
  const data = error instanceof ConvexError ? (error.data as unknown) : null;
  const sentence = typeof data === "string" ? data : data && typeof data === "object" && "message" in data ? (data as { message: unknown }).message : null;
  if (typeof sentence !== "string") return fallback;
  const text = sentence.trim();
  if (!text || text.length > MAX_LENGTH || Array.from(text).some(char => char.charCodeAt(0) < 32) || LOOKS_TECHNICAL.test(text)) return fallback;
  return text;
}
