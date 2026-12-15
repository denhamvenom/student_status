// @vitest-environment node
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { userFacingMessage } from "./userFacingMessage";

const FALLBACK = "Something the panel says on its own.";

describe("userFacingMessage", () => {
  it.each([
    ["a sentence the server wrote", new ConvexError("Too many sign-in attempts. Wait a minute and try again."), "Too many sign-in attempts. Wait a minute and try again."],
    ["a sentence inside structured data", new ConvexError({ message: "  That account is turned off.  " }), "That account is turned off."],
  ])("shows %s", (_name, error, expected) => {
    expect(userFacingMessage(error, FALLBACK)).toBe(expected);
  });

  it.each([
    ["a plain Error", new Error("Uncaught TypeError at handler (convex/auth.ts:12)")],
    ["a network failure", new TypeError("Failed to fetch")],
    ["server text with a stack", new ConvexError("[CONVEX M(auth:signIn)] Server Error Uncaught Error at x (convex/auth.ts:9)")],
    ["server text with an address", new ConvexError("Could not reach https://sample-animal-123.convex.cloud")],
    ["server text with a line break", new ConvexError("First line\nsecond line")],
    ["an over-long sentence", new ConvexError("a".repeat(301))],
    ["structured data with no sentence", new ConvexError({ code: 7 })],
    ["something that is not an error", "plain string"],
  ])("falls back for %s", (_name, error) => {
    expect(userFacingMessage(error, FALLBACK)).toBe(FALLBACK);
  });
});
