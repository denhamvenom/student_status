import { describe, expect, it } from "vitest";
import { captionProblem, directorySearchText, fieldToken, formatHashtags, isNumericId, isTeamNumber, normalizeInstagramHandle, parseHashtags, splitCaption, verifiedTagTarget, searchTerms, nameKey, tidyName, countHashtags, captionLengthWithHashtags, hasHiddenCaptionCharacters, hasHiddenNameCharacters, hasVisibleText, visibleText } from "./mediaFields";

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

describe("hidden characters in captions", () => {
  it.each([
    ["\u0080", true], ["\u009f", true], ["\u061c", true], ["\u200b", true], ["\u200e", true], ["\u200f", true], ["\u2028", true], ["\u2029", true], ["\u202e", true], ["\u2060", true], ["\u2063", true], ["\u2069", true], ["\ufeff", true],
    ["\u200c", false], ["\u200d", false],
    ["plain text", false], ["Line\nbreak\r\nand\ttab", false], ["Café ñ — ’ “ ”", false], ["\u00a0", false], ["\u2010", false], ["\u206a", false], ["\u00ad", false],
  ])("%j is hidden: %s", (text, hidden) => {
    expect(hasHiddenCaptionCharacters(`a${text}b`)).toBe(hidden);
  });
  it("gives captions their own problem, ahead of the control-character one", () => {
    expect(captionProblem("Hello\u200bthere", { allowEmpty: false })).toBe("hiddenCharacters");
    expect(captionProblem("Hello\nthere", { allowEmpty: false })).toBeNull();
  });
  it("refuses the Arabic letter mark in captions", () => {
    expect(captionProblem("Hello\u061cthere", { allowEmpty: false })).toBe("hiddenCharacters");
  });
  it.each([["a joiner alone", "\u200d"], ["joiners and spaces", " \u200c \u200d  "], ["a non-joiner alone", "\u200c"], ["spaces and a tab", " \t "]])("counts %s as an empty caption", (_label, text) => {
    expect(captionProblem(text, { allowEmpty: false })).toBe("empty");
    expect(captionProblem(text, { allowEmpty: true })).toBeNull();
    expect(hasVisibleText(text)).toBe(false);
  });
  it("counts a caption with one visible character as not empty, joiners or not", () => {
    expect(captionProblem("\u200d.\u200d", { allowEmpty: false })).toBeNull();
    expect(hasVisibleText("\u{1F469}\u200D\u{1F4BB}")).toBe(true);
  });
  it.each([["woman technologist", "\u{1F469}\u200D\u{1F4BB}"], ["rainbow flag", "\u{1F3F3}\uFE0F\u200D\u{1F308}"], ["a joiner in a script that needs it", "\u0915\u094D\u200D\u0937"]])("accepts a caption with %s, which is built with a zero-width joiner", (_label, text) => {
    expect(captionProblem(`Go Venom ${text}`, { allowEmpty: false })).toBeNull();
  });
});

describe("runs of the invisible characters that real writing uses one at a time", () => {
  const kept = ["\u200c", "\u200d", "\ufe0e", "\ufe0f"];
  it.each(kept.flatMap(first => kept.map(second => [first + second] as const)))("%j is refused in a caption and dropped from a name, unless an emoji is built with it", run => {
    const emoji = run === "\ufe0f\u200d";
    expect(captionProblem(`Go${run}Venom`, { allowEmpty: false })).toBe(emoji ? null : "hiddenCharacters");
    expect(visibleText(`Go${run}Venom`)).toBe(emoji ? `Go${run}Venom` : "GoVenom");
  });
  it("refuses a third one after the pair an emoji is built with", () => {
    for (const run of ["\ufe0f\u200d\u200d", "\ufe0f\u200d\ufe0f\u200d"]) {
      expect(captionProblem(`Go${run}Venom`, { allowEmpty: false })).toBe("hiddenCharacters");
      expect(visibleText(`Go${run}Venom`)).toBe("GoVenom");
    }
  });
});

describe("invisible characters that spell or pad something nobody sees", () => {
  const tags = (text: string) => Array.from(text, letter => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
  const flag = (region: string) => `\u{1F3F4}${tags(region)}\u{E007F}`;
  it.each([
    ["Unicode tag letters", tags("hidden")], ["the Hangul filler", "\u3164"], ["the half-width Hangul filler", "\uffa0"], ["a Hangul choseong filler", "\u115f"], ["a Hangul jungseong filler", "\u1160"],
    ["the combining grapheme joiner", "\u034f"], ["the Mongolian vowel separator", "\u180e"], ["a musical format character", "\u{1d173}"], ["an annotation mark", "\ufff9"],
  ])("refuses %s in a caption, takes it out of a name, and does not count it as text", (_name, hidden) => {
    expect(captionProblem(`Go${hidden} Venom`, { allowEmpty: false })).toBe("hiddenCharacters");
    expect(visibleText(`Go${hidden} Venom`)).toBe("Go Venom");
    expect(captionProblem(hidden, { allowEmpty: false })).toBe("empty");
  });
  it("takes a soft hyphen out of a name, and does not count it as text", () => {
    expect(visibleText("Go\u00ad Venom")).toBe("Go Venom");
    expect(hasVisibleText("\u00ad")).toBe(false);
  });
  it.each([["England", flag("gbeng")], ["Scotland", flag("gbsct")], ["Wales", flag("gbwls")], ["a red heart", "\u2764\ufe0f"], ["a keycap", "8\ufe0f\u20e3"], ["the woman technologist", "\u{1F469}\u200D\u{1F4BB}"],
    ["the rainbow flag", "\u{1F3F3}\ufe0f\u200d\u{1F308}"], ["a heart as text", "\u2764\ufe0e"], ["two hearts in a row", "\u2764\ufe0f\u2764\ufe0f"], ["a waving hand with a skin tone", "\u{1F44B}\u{1F3FD}"],
    ["a detective with a skin tone", "\u{1F575}\u{1F3FD}\u200d\u2640\ufe0f"]])("keeps %s", (_name, emoji) => {
    expect(captionProblem(`Go ${emoji}`, { allowEmpty: false })).toBeNull();
    expect(captionProblem(emoji, { allowEmpty: false })).toBeNull();
    expect(visibleText(`Go ${emoji}`)).toBe(`Go ${emoji}`);
  });
  it.each([["a flag of no place, spelling something", flag("secret")], ["a flag with more after it", `${flag("gbeng")}${tags("x")}`], ["a flag without its end", `\u{1F3F4}${tags("gbeng")}`], ["the letters without the flag", `${tags("gbeng")}\u{E007F}`]])("refuses %s", (_name, text) => {
    expect(captionProblem(`Go ${text}`, { allowEmpty: false })).toBe("hiddenCharacters");
  });
  // A variation selector shows nothing, and there are 256 of them: a run of them after a word can hold a message.
  it.each([
    ["a run of selectors", "\ufe00\ufe05\u{E0101}\u{E01EF}"], ["the emoji selector twice", "\ufe0f\ufe0f"], ["a run of the two allowed selectors", "\ufe0e\ufe0f\ufe0f\ufe0e"],
    ["one supplementary selector", "\u{E0100}"], ["one selector that emoji do not use", "\ufe00"], ["a Mongolian selector", "\u180b"], ["selectors with something hidden between them", "\ufe0f\u200b\ufe0f"],
  ])("refuses %s after a word, and takes it out of a name", (_name, selectors) => {
    expect(captionProblem(`Go Venom${selectors}`, { allowEmpty: false })).toBe("hiddenCharacters");
    expect(visibleText(`Go Venom${selectors}!`)).toBe("Go Venom!");
  });
});

describe("hidden characters in names", () => {
  it.each([
    ["\u0080"], ["\u009f"], ["\u00ad"], ["\u061c"], ["\u115f"], ["\u1160"], ["\u200b"], ["\u200c"], ["\u200d"], ["\u200e"], ["\u200f"], ["\u2028"], ["\u202e"], ["\u2060"], ["\u2069"],
    ["\u3164"], ["\ufeff"], ["\uffa0"], ["\ufff9"], ["\ufffa"], ["\ufffb"], ["\u{e0000}"], ["\u{e0041}"], ["\u{e007f}"],
    // The rest of Default_Ignorable_Code_Point: variation selectors (emoji and text style too), the combining grapheme joiner, Khmer and
    // Mongolian invisible characters, deprecated format characters, shorthand format controls, musical formatting, the paragraph separator.
    ["\ufe0e"], ["\ufe0f"], ["\ufe00"], ["\u{e0100}"], ["\u034f"], ["\u17b4"], ["\u17b5"], ["\u180b"], ["\u180e"], ["\u206a"], ["\u206f"], ["\u{1bca0}"], ["\u{1d173}"], ["\u2029"],
  ])("%j is hidden", text => {
    expect(hasHiddenNameCharacters(`a${text}b`)).toBe(true);
  });
  it.each([
    ["Denham ISD"], ["Café ñ’s"], ["Team 118 – Robonauts"], ["\u00a0"], ["\ufffc"], ["\u{1F469}"],
    ["José Müller"], ["Ålesund Škola"], ["A&B Supply, Inc."], ["O’Brien & Sons"], ["Ström-Åberg"], ["Cafe\u0301 (decomposed accent)"], ["東京ロボット部"], ["Дом робототехники"],
  ])("%j is fine", text => {
    expect(hasHiddenNameCharacters(`a${text}b`)).toBe(false);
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
    ["@ @", ""],
    [" @ @ ", ""],
    ["@@ ... --", ""],
    ["@frc118 @robonauts", "frc118 robonauts"],
    ["- gulf @ coast", "gulf coast"],
  ])("%j gives %j", (text, expected) => {
    expect(searchTerms(text)).toBe(expected);
  });
  it("cuts at 100 whole characters, never between the two halves of an emoji", () => {
    const emoji = "\u{1F600}";
    const cut = searchTerms(`${"a".repeat(99)}${emoji}${emoji}`);
    expect(Array.from(cut)).toHaveLength(100);
    expect(cut.endsWith(emoji)).toBe(true);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(cut)).toBe(false);
    const all = searchTerms(`a${emoji.repeat(150)}`);
    expect(Array.from(all)).toHaveLength(100);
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
