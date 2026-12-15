import { describe, expect, it } from "vitest";
import { captionProblem, directorySearchText, fieldToken, formatHashtags, isNumericId, isTeamNumber, normalizeInstagramHandle, parseHashtags, splitCaption, verifiedTagTarget, searchTerms, hasHiddenCharacters, nameKey, tidyName, countHashtags, captionLengthWithHashtags } from "./mediaFields";

describe("splitCaption", () => {
  it("splits plain text and known fields, in order", () => {
    expect(splitCaption("Come to {{event.name}} on {{event.date}}!")).toEqual([
      { kind: "text", text: "Come to " }, { kind: "field", field: "event.name" }, { kind: "text", text: " on " }, { kind: "field", field: "event.date" }, { kind: "text", text: "!" },
    ]);
  });
  it("keeps an unknown or malformed field as plain text", () => {
    expect(splitCaption("a {{nope.x}} b {{event.name")).toEqual([{ kind: "text", text: "a {{nope.x}} b {{event.name" }]);
  });
  it("writes a field the way it is stored", () => {
    expect(fieldToken("team.number")).toBe("{{team.number}}");
  });
});

describe("captionProblem", () => {
  it.each([
    ["Go Venom", false, null],
    ["Line one\nLine two\tTabbed", false, null],
    ["", false, "empty"],
    ["   ", false, "empty"],
    ["   ", true, null],
    ["a".repeat(2200), false, null],
    ["a".repeat(2201), false, "tooLong"],
    ["Bell\u0007", false, "controlCharacters"],
    ["Null\u0000", false, "controlCharacters"],
    ["{{event.name}} {{team.number}}", false, null],
    ["{{event.nam}}", false, "unknownField"],
    ["{{event.name}} }}", false, "unknownField"],
    ["{{ event.name }}", false, "unknownField"],
  ] as const)("%j (empty allowed: %s) gives %s", (text, allowEmpty, expected) => {
    expect(captionProblem(text, { allowEmpty })).toBe(expected);
  });
});

describe("hashtags", () => {
  it("reads # or comma separated tags, without the # and without repeats", () => {
    expect(parseHashtags("#FRC8044 #DenhamVenom, frc8044")).toEqual(["FRC8044", "DenhamVenom"]);
    expect(parseHashtags("")).toEqual([]);
  });
  it("returns null for anything that is not a hashtag", () => {
    expect(parseHashtags("#two-words")).toBeNull();
    expect(parseHashtags("#a#b")).toBeNull();
  });
  it("writes them with the #", () => {
    expect(formatHashtags(["FRC8044", "Venom"])).toBe("#FRC8044 #Venom");
  });
});

describe("directory fields", () => {
  it.each([["@FRC118", "frc118"], ["denham.isd", "denham.isd"], ["a", "a"], ["  boeing ", "boeing"], ["bad handle", null], [".lead", null], ["trail.", null], ["", null], ["a".repeat(31), null]])("handle %j gives %j", (text, expected) => {
    expect(normalizeInstagramHandle(text)).toBe(expected);
  });
  it("checks IDs and team numbers", () => {
    expect(isNumericId("17841418283922358")).toBe(true);
    expect(isNumericId("1234")).toBe(false);
    expect(isNumericId("12a45")).toBe(false);
    expect(isTeamNumber("8044")).toBe(true);
    expect(isTeamNumber("080440")).toBe(false);
    expect(isTeamNumber("")).toBe(false);
  });
  it("builds the search text from name, handle, Page and team number", () => {
    expect(directorySearchText({ name: "Team 118 Robonauts", instagramHandle: "frc118", facebookPageName: "Robonauts Houston", frcTeamNumber: "118" })).toBe("team 118 robonauts frc118 robonauts houston 118");
    expect(directorySearchText({ name: "Denham ISD" })).toBe("denham isd");
  });
});

describe("verifiedTagTarget", () => {
  const base = { archived: false, instagramHandle: "denhamisd", instagramUserId: "17841400000000001", facebookPageName: "Denham ISD", facebookPageId: "100000000000001" };
  it("gives nothing for an entry that was never verified", () => {
    expect(verifiedTagTarget(base)).toBeNull();
  });
  it("gives the stored identifiers of a verified entry", () => {
    expect(verifiedTagTarget({ ...base, verifiedAt: 1 })).toEqual({ instagramHandle: "denhamisd", instagramUserId: "17841400000000001", facebookPageName: "Denham ISD", facebookPageId: "100000000000001" });
  });
  it("gives nothing for a verified entry that is archived or has no handle and no Page name", () => {
    expect(verifiedTagTarget({ ...base, verifiedAt: 1, archived: true })).toBeNull();
    expect(verifiedTagTarget({ archived: false, verifiedAt: 1, instagramUserId: "17841400000000001" })).toBeNull();
  });
});

describe("hidden characters", () => {
  it.each([
    ["\u0080", true], ["\u009f", true], ["​", true], ["‏", true], [" ", true], [" ", true], ["‮", true], ["⁠", true], ["⁣", true], ["⁩", true], ["﻿", true],
    ["plain text", false], ["Line\nbreak\r\nand\ttab", false], ["Café ñ — ’ “ ”", false], [" ", false], ["‐", false], ["⁪", false],
  ])("%j is hidden: %s", (text, hidden) => {
    expect(hasHiddenCharacters(`a${text}b`)).toBe(hidden);
  });
  it("gives captions their own problem, ahead of the control-character one", () => {
    expect(captionProblem("Hello​there", { allowEmpty: false })).toBe("hiddenCharacters");
    expect(captionProblem("Hello\nthere", { allowEmpty: false })).toBeNull();
  });
});

describe("names", () => {
  it("tidies spaces for display and lowercases them for comparing", () => {
    expect(tidyName("  Denham   ISD\t")).toBe("Denham ISD");
    expect(nameKey("  Denham   ISD\t")).toBe("denham isd");
    expect(nameKey("DENHAM isd")).toBe(nameKey("denham  ISD"));
  });
});

describe("searchTerms", () => {
  it.each([
    ["  @FRC118 ", "frc118"],
    ["a b c d e f g h i j k l m n o p q r s", "a b c d e f g h i j k l m n o p"],
    ["x".repeat(150), "x".repeat(100)],
    ["one   two\tthree", "one two three"],
    ["@", ""],
    ["   ", ""],
  ])("%j gives %j", (text, expected) => {
    expect(searchTerms(text)).toBe(expected);
  });
  it("never gives more than 100 characters, and does not end on a space", () => {
    const cut = searchTerms(`${"w".repeat(99)} next`);
    expect(cut.length).toBeLessThanOrEqual(100);
    expect(cut).toBe("w".repeat(99));
  });
});

describe("caption hashtag counts and length", () => {
  it("counts distinct hashtags in the text and on the line, ignoring case and # inside words", () => {
    expect(countHashtags("Go #Venom and #venom! a#b #FRC8044", ["frc8044", "Extra"])).toBe(3);
    expect(countHashtags("No tags here", [])).toBe(0);
  });
  it("adds the hashtags line (a blank line and the tags) to the text length", () => {
    expect(captionLengthWithHashtags("Go Venom", [])).toBe(8);
    expect(captionLengthWithHashtags("Go Venom", ["FRC8044", "DenhamVenom"])).toBe(8 + 2 + "#FRC8044 #DenhamVenom".length);
    expect(captionLengthWithHashtags("  Go Venom  ", [])).toBe(8);
  });
});
