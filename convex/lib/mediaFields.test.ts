import { describe, expect, it } from "vitest";
import { captionProblem, directorySearchText, fieldToken, formatHashtags, isNumericId, isTeamNumber, normalizeInstagramHandle, parseHashtags, splitCaption, verifiedTagTarget } from "./mediaFields";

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
