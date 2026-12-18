import { describe, expect, it } from "vitest";
import { parentDisplayName, usableParentName } from "./parentDisplayName";

describe("a Parent's name as a report or an assistant may show it", () => {
  it.each([
    ["a normal name", "Avery Synthetic", "avery@example.invalid", "Avery Synthetic"],
    ["a name with spaces around it", "  Avery Synthetic  ", undefined, "Avery Synthetic"],
    ["an empty name", "", "avery@example.invalid", "Parent"],
    ["a name of only spaces", "   ", undefined, "Parent"],
    ["no name", undefined, "avery@example.invalid", "Parent"],
    ["a null name", null, null, "Parent"],
    ["the account's email", "avery@example.invalid", "avery@example.invalid", "Parent"],
    ["an email in other capitals", "Avery@Example.Invalid", "avery@example.invalid", "Parent"],
    ["an email with no account email to compare", "avery@example.invalid", undefined, "Parent"],
    ["another email-shaped name", "someone.else@example.invalid", "avery@example.invalid", "Parent"],
    ["a name with an @ in it", "Avery @ home", undefined, "Parent"],
    ["a name equal to the email with spaces around it", " avery@example.invalid ", " AVERY@example.invalid", "Parent"],
    ["a name that is the word Parent", "Parent", undefined, "Parent"],
  ])("%s", (_label, name, email, expected) => {
    expect(parentDisplayName(name, email)).toBe(expected);
  });

  it("gives no usable name to search for when the name is empty or email-shaped", () => {
    expect(usableParentName("avery@example.invalid", "avery@example.invalid")).toBeNull();
    expect(usableParentName("", null)).toBeNull();
    expect(usableParentName(" Avery Synthetic ")).toBe("Avery Synthetic");
  });
});
