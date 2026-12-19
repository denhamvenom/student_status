import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { messageFor } from "./errors";

describe("messageFor", () => {
  it("shows the server's sentence for a rule the person can fix", () => {
    expect(messageFor(new ConvexError("Add a name."), "fallback")).toBe("Add a name.");
  });
  it.each([
    ["a plain error", new Error("TypeError at https://example.invalid/x?token=abc")],
    ["a ConvexError that is not text", new ConvexError({ code: 3 })],
    ["a ConvexError with blank text", new ConvexError("   ")],
    ["something that is not an error", "oops"],
  ])("uses the fallback for %s, so no raw text reaches the page", (_label, error) => {
    expect(messageFor(error, "fallback")).toBe("fallback");
  });
});
