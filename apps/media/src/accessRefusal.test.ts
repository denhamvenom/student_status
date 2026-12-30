// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { ACCESS_REFUSAL_MARKERS, accessState } from "./accessRefusal";

const userId = "sample-user" as Id<"appUsers">;
const serverSource = (path: string) => readFileSync(fileURLToPath(new URL(`../../../convex/${path}`, import.meta.url)), "utf8");

describe("what the gate shows for each answer of access.me", () => {
  it.each([
    ["the account waits for approval", new ConvexError("Your account is waiting for approval or is inactive. Ask a Coach if you need access."), "noAccess"],
    ["the account has no Media access", new ConvexError("You do not have access to this. Ask a Coach."), "noAccess"],
    ["the email sign-in belongs to a Parent account", new ConvexError("This email sign-in works only for its Parent account. Sign out, then sign in with the right account."), "noAccess"],
    ["the sign-in has no email address", new ConvexError("This sign-in has no email address. Sign in with a Google account that has an email."), "noAccess"],
    ["a role of none", { role: "none", name: "Sample Person", userId }, "noAccess"],
    ["a server refusal that is not about access", new ConvexError("This student was not found. Reload to see the current roster."), "failed"],
    ["a refusal with structured data", new ConvexError({ code: "x" }), "failed"],
    ["a dropped connection or server fault", new Error("Connection lost"), "failed"],
    ["still loading", undefined, "checking"],
    ["an Editor", { role: "editor", name: "Sample Person", userId }, "ready"],
  ] as const)("%s gives %s", (_name, answer, expected) => {
    expect(accessState(answer).status).toBe(expected);
  });

  it("hands the name and role to the shell", () => {
    expect(accessState({ role: "reviewer", name: "Sample Person", userId })).toEqual({ status: "ready", member: { name: "Sample Person", role: "reviewer" } });
  });

  it("recovers by itself: the same screen state follows the newest answer, so a restored grant needs no reload", () => {
    const answers = [new ConvexError("Your account is waiting for approval or is inactive. Ask a Coach."), { role: "editor", name: "Sample Person", userId }] as const;
    expect(answers.map(answer => accessState(answer).status)).toEqual(["noAccess", "ready"]);
  });
});

describe("the server wording the gate relies on", () => {
  const source = serverSource("lib/access.ts") + serverSource("lib/mediaAccess.ts");
  it.each(ACCESS_REFUSAL_MARKERS)("still says: %s", marker => {
    expect(source).toContain(marker);
  });
});
