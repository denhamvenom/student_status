import { describe, expect, it } from "vitest";
import { sendBlock, missingRows, counts, previewPieces, tagsOutsideText, valuesFor, type Place } from "./checks";
import { filesOf, type PostFile } from "./files";
import { contentOf, editingFor, looksLikeId, plannedOf, removePlace, replaceField, replaceInBoth, storedContent, templateWords, wordsOf, type PostStatus, type ServerPost, type Words } from "./post";
import { file, id, kickoff, readyPhoto, readyVideo, videoAsset, words } from "./testing";

// The rules are the M6 contract (decisions 5 to 8) and the brief.
const NOW = Date.UTC(2027, 0, 1, 18); // January 1, 2027, noon Central

describe("where a post is deleted", () => {
  it.each([
    ["a draft that was opened", "draft", true, false, "top"], ["a returned post", "changes", true, false, "top"], ["a sent post", "pending", true, true, null],
    ["a new post that is not saved yet", null, false, false, null], ["a new post that was saved while it is written, where nothing may move", null, true, false, "end"],
  ] as const)("%s", (_name, opened, saved, sent, place) => { expect(removePlace(opened, saved, sent)).toBe(place); });
});

describe("what is saved", () => {
  const written = words({ caption: "Hello", facebookCaption: "Hello, Facebook", captionTemplateId: id("t"), tags: [{ orgId: id("o"), name: "Org", inPhoto: true }] });

  it("keeps a Story’s texts for when it becomes a Post again, and leaves Facebook and photo marks out", () => {
    const files = [readyPhoto("one")];
    expect(contentOf({ ...written, type: "story" }, files)).toEqual({ ...contentOf(written, files), type: "story", items: [{ assetId: "a-one", variantIds: [] }], platforms: ["instagram"], tags: [{ orgId: "o" }] });
    expect(contentOf({ ...written, type: "post" }, files)).toMatchObject({ caption: "Hello", facebookCaption: "Hello, Facebook", platforms: ["instagram", "facebook"], tags: [{ orgId: "o", inPhoto: true }] });
  });

  it("holds a photo whose picture is not made yet, but not a file Drive has not answered about", () => {
    const items = contentOf(written, [file("one"), file("two", { assetId: null, asset: null })]).items;
    expect(items).toEqual([{ assetId: "a-one", variantIds: [] }]);
  });

  it("gives a Reel the first cover on offer until another is chosen", () => {
    const reel = words({ type: "reel" }), clip = readyVideo("clip", { durationMs: 20_000 });
    expect(contentOf(reel, [clip]).items[0].coverMs).toBe(2000);
    expect(contentOf(reel, [{ ...clip, coverMs: 10_000 }]).items[0].coverMs).toBe(10_000);
    expect(contentOf(words(), [clip]).items[0].coverMs).toBeUndefined();
  });

  it.each<[string, string, string, ReturnType<typeof plannedOf>]>([
    ["nothing", "", "", { status: "none" }],
    ["winter time", "2027-01-08", "09:00", { status: "set", at: Date.UTC(2027, 0, 8, 15) }],
    ["summer time", "2027-07-08", "09:00", { status: "set", at: Date.UTC(2027, 6, 8, 14) }],
    ["no time", "2027-01-08", "", { status: "unfinished", missing: "time" }],
    ["no date", "", "09:00", { status: "unfinished", missing: "date" }],
    ["the hour the clocks skip", "2027-03-14", "02:30", { status: "impossible" }],
    // Chrome hands over the year as it is typed: 2, 20, 202, 2027.
    ["a year of one digit so far", "0002-01-08", "09:00", { status: "unfinished", missing: "date" }],
    ["a year of two", "0020-01-08", "09:00", { status: "unfinished", missing: "date" }],
    ["a year of three", "0202-01-08", "09:00", { status: "unfinished", missing: "date" }],
    ["a year of six", "202711-01-08", "09:00", { status: "unfinished", missing: "date" }],
  ])("reads the planned time as Central: %s", (_name, date, time, expected) => { expect(plannedOf({ date, time })).toEqual(expected); });
});

describe("a post that is opened again", () => {
  const post = (extra: Partial<ServerPost>): ServerPost => ({
    id: id("p"), type: "post", title: "", status: "draft", platforms: ["instagram", "facebook"], plannedAt: null, submittedAt: null, updatedAt: 0, revision: 1, mine: true, authorTeamLabel: null,
    caption: "Hello", facebookCaption: null, captionTemplateId: null, event: null, sponsor: null, tags: [], items: [], ...extra,
  });
  const reopened = (opened: ServerPost) => contentOf(wordsOf(opened), filesOf(opened, ""));

  it("shows a Story’s caption again as a Post", () => {
    expect(contentOf({ ...wordsOf(post({ type: "story", platforms: ["instagram"], facebookCaption: "Hi" })), type: "post" }, [])).toMatchObject({ caption: "Hello", facebookCaption: "Hi", platforms: ["instagram", "facebook"] });
  });

  it("is unchanged when the screen shows what is stored", () => {
    const opened = post({ plannedAt: kickoff.startsAt, event: { ...kickoff, available: true }, tags: [{ orgId: id("o"), name: "Org", available: true, inPhoto: false }] });
    expect(reopened(opened)).toEqual(storedContent(opened));
  });

  it("is changed when the screen shows a cover that was never stored", () => {
    const opened = post({ type: "reel", items: [{ assetId: id("a-clip"), variantIds: [], coverMs: null, asset: videoAsset("clip", { durationMs: 20_000 }), picture: null }] });
    expect(storedContent(opened).items).toEqual([{ assetId: "a-clip", variantIds: [] }]);
    expect(reopened(opened).items).toEqual([{ assetId: "a-clip", variantIds: [], coverMs: 2000 }]);
  });
});

describe("words in the caption", () => {
  it("puts a template’s hashtags on their own line and takes its Facebook text along", () => {
    expect(templateWords({ _id: id("t"), body: "Go {{event.name}}", facebook: "Hi", hashtags: ["FRC8044", "Venom"] })).toEqual({ caption: "Go {{event.name}}\n\n#FRC8044 #Venom", facebookCaption: "Hi", captionTemplateId: "t" });
  });

  it.each<[string, string, string, string]>([
    ["every time it appears", "{{student.name}} and {{student.name}}", "Sam", "Sam and Sam"],
    ["leaving other fields", "{{student.name}} at {{event.name}}", "Sam", "Sam at {{event.name}}"],
    ["never as a new field", "Hi {{student.name}}", "{{event.name}}", "Hi event.name"],
    ["taking it out", "Go {{student.name}} team {{student.name}}", "", "Go team"],
  ])("typed words replace a field: %s", (_name, text, typed, expected) => { expect(replaceField(text, "student.name", typed)).toBe(expected); });

  it("replaces it in both texts", () => {
    expect(replaceInBoth({ caption: "{{student.name}}", facebookCaption: "Hi {{student.name}}" }, "student.name", "Sam")).toEqual({ caption: "Sam", facebookCaption: "Hi Sam" });
  });

  it.each<[string, Partial<Words>, string[]]>([
    ["one way to fix all event details", { caption: "{{event.name}} {{event.time}}" }, ["event"]],
    ["a detail this event does not have", { caption: "{{event.name}} {{event.time}}", event: { ...kickoff, allDay: true } }, ["absent"]],
    ["a sponsor and typed words", { caption: "{{sponsor.name}} {{student.name}} {{student.subteam}}" }, ["sponsor", "typed", "typed"]],
    ["only text that is posted", { caption: "{{event.name}}", facebookCaption: "Hi", instagram: false }, []],
    ["nothing in a Story", { type: "story", caption: "{{event.name}}" }, []],
  ])("missing: %s", (_name, extra, kinds) => { expect(missingRows(words(extra), NOW).map(row => row.kind)).toEqual(kinds); });

  it("counts the filled text, and says so only when it gets close", () => {
    const values = valuesFor(words({ event: { ...kickoff, name: "K".repeat(300) } }), NOW);
    expect(counts("a".repeat(1700), "instagram", values)).toEqual([]);
    expect(counts("a".repeat(1700) + "{{event.name}}", "instagram", values)).toEqual([{ words: "2,000 of 2,200 characters", over: false }]);
    expect(counts("#a".concat(...Array.from({ length: 30 }, (_, i) => ` #t${i}`)), "instagram", values)).toEqual([{ words: "31 of 30 hashtags", over: true }]);
    expect(counts("#a".concat(...Array.from({ length: 30 }, (_, i) => ` #t${i}`)), "facebook", values)).toEqual([]);
  });

  it("previews a tagged account by handle on Instagram and by Page name on Facebook", () => {
    const tags = [{ orgId: id<"directoryOrgs">("o"), name: "FIRST", handle: "first_official", page: "FIRST Robotics", inPhoto: false }];
    const show = (platform: "instagram" | "facebook") => previewPieces("Thanks @FIRST_official. {{event.when}}, {{event.name}}", platform, tags, valuesFor(words({ event: kickoff }), NOW)).map(piece => piece.text).join("");
    expect(show("instagram")).toBe("Thanks @FIRST_official. In 7 days, Kickoff");
    expect(show("facebook")).toBe("Thanks FIRST Robotics. In 7 days, Kickoff");
    expect(previewPieces("{{event.name}}", "instagram", [], {})).toEqual([{ kind: "missing", text: "Missing: event name" }]);
    expect(tagsOutsideText("Thanks @first_official", tags)).toEqual([]);
    expect(tagsOutsideText("Thanks", tags)).toEqual(tags);
  });
});

describe("what the Send button says", () => {
  const good = { caption: "Hello" };
  it.each<[string, Partial<Words>, PostFile[], Place, string]>([
    ["no platform", { ...good, instagram: false, facebook: false }, [], "platforms", "Pick a platform"],
    ["a date without a time", { ...good, date: "2027-01-08" }, [], "when", "Pick a time"],
    ["a planned time that has passed", { ...good, date: "2026-12-31", time: "09:00" }, [readyPhoto("a")], "when", "Pick a later date or time"],
    ["an empty Post", good, [], "media", "Add a photo or video"],
    ["an empty Reel", { ...good, type: "reel" }, [], "media", "Pick one video"],
    ["an empty Story", { type: "story" }, [], "media", "Pick one photo or video"],
    ["a file still being copied", good, [file("a", { asset: null })], "media", "Adding your media…"],
    ["a photo without its picture", good, [readyPhoto("a"), file("b")], "media", "Preparing your photos…"],
    ["a file that failed", good, [file("a", { failure: { message: "no", again: true } })], "media", "Fix or remove the file that wasn’t added"],
    ["no caption", {}, [readyPhoto("a")], "caption", "Write a caption"],
    ["a missing field", { caption: "{{event.name}}" }, [readyPhoto("a")], "missing", "Missing: event name"],
    ["a caption that is too long", { caption: "a".repeat(2300), facebookCaption: "Hi" }, [readyPhoto("a")], "caption", "The caption is 2,300 characters with the event details in it. Shorten it to 2,200."],
    ["photos and a video for Facebook", good, [readyPhoto("a"), readyVideo("b")], "platforms", "Facebook can’t take photos and a video in one post. Take out the video, take out the photos or turn off Facebook."],
    ["several photos for Facebook", good, [readyPhoto("a"), readyPhoto("b")], "platforms", "Facebook can take only one photo for now. Keep one photo or turn off Facebook."],
    ["two videos for Facebook", good, [readyVideo("a"), readyVideo("b")], "platforms", "Facebook can take only one video in a post. Keep one video or turn off Facebook."],
    ["a Facebook text that is too long", { caption: "Hi", facebookCaption: "a".repeat(2300) }, [readyPhoto("a")], "facebook", "The Facebook text is 2,300 characters with the event details in it. Shorten it to 2,200."],
  ])("%s", (_name, extra, files, place, said) => { expect(sendBlock(words(extra), files, NOW)).toEqual({ place, words: said }); });

  it.each<[string, Partial<Words>, PostFile[]]>([
    ["a Post for Instagram", { ...good, facebook: false }, [readyPhoto("a"), readyVideo("b")]],
    ["a Post with one photo for both", good, [readyPhoto("a")]],
    ["a Reel", { ...good, type: "reel", date: "2027-01-08", time: "09:00" }, [readyVideo("b")]],
    ["a Story with a caption from before", { ...good, type: "story" }, [readyVideo("b")]],
  ])("nothing for %s that is ready", (_name, extra, files) => { expect(sendBlock(words(extra), files, NOW)).toBeNull(); });
});

it.each<[PostStatus, string]>([
  ["draft", "draft"], ["changes", "draft"], ["pending", "sent"], ["approved", "sent"], ["scheduled", "sent"],
  ["publishing", "closed"], ["published", "closed"], ["partial", "closed"], ["failed", "closed"], ["cancelled", "closed"],
])("a post that is %s opens as %s", (status, editing) => { expect(editingFor(status)).toBe(editing); });

it("asks the server only about what can be an id", () => {
  expect(looksLikeId("jd7a4k2m9x8c1v5b3n6q0w2e4r7t9y1u")).toBe(true);
  for (const text of ["", "abc", "../mine", "jd7a4k2m9x8c1v5b3n6q0w2e4r7t9y1u%20"]) expect(looksLikeId(text)).toBe(false);
});
