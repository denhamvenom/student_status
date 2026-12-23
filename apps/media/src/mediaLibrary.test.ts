import { describe, expect, it } from "vitest";
import { agoInWords, folderLabels, lengthInWords, libraryNotice, libraryView, placeTiles, sizeInWords, tileShape, type LibraryFile, type LibraryStatus } from "./mediaLibrary";

const NOW = new Date(2026, 11, 23, 12, 0).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("how long ago the library was updated (DESIGN.md 9.5)", () => {
  it.each([
    [0, "just now"],
    [59_000, "just now"],
    [MINUTE, "1 min ago"],
    [10 * MINUTE + 30_000, "10 min ago"],
    [59 * MINUTE, "59 min ago"],
    [HOUR, "1 hr ago"],
    [23 * HOUR, "23 hr ago"],
    [DAY, "1 day ago"],
    [6 * DAY, "6 days ago"],
  ])("reads %i ms as %s", (since, words) => expect(agoInWords(NOW - since, NOW)).toBe(words));

  it("never counts forward when the server’s clock is ahead", () => expect(agoInWords(NOW + HOUR, NOW)).toBe("just now"));

  it("gives the date after a week, with the year only when it is another year", () => {
    expect(agoInWords(new Date(2026, 9, 29, 9, 0).getTime(), NOW)).toBe("Thu, Oct 29");
    expect(agoInWords(new Date(2025, 9, 29, 9, 0).getTime(), NOW)).toBe("Wed, Oct 29, 2025");
  });
});

describe("file sizes", () => {
  it.each([
    [1, "1 KB"],
    [850_400, "850 KB"],
    [999_500, "1.0 MB"],
    [2_440_000, "2.4 MB"],
    [999_960_000, "1.0 GB"],
    [1_320_000_000, "1.3 GB"],
  ])("reads %i bytes as %s", (bytes, words) => expect(sizeInWords(bytes)).toBe(words));
});

describe("video lengths", () => {
  it.each([
    [400, "0:00"],
    [7_000, "0:07"],
    [59_600, "1:00"],
    [185_000, "3:05"],
    [3_729_000, "1:02:09"],
  ])("reads %i ms as %s", (ms, words) => expect(lengthInWords(ms)).toBe(words));
});

describe("folder labels", () => {
  const folder = (folderId: string, name: string, path: string) => ({ folderId, name, path });
  const labels = (...folders: ReturnType<typeof folder>[]) => folderLabels(folders).map(item => item.label);

  it("names the library’s own folder, which has no name", () => expect(labels(folder("root", "", ""))).toEqual(["Not in a folder"]));

  it("uses the name alone when no other folder shares it", () => expect(labels(folder("a", "Kickoff", "2026 / Kickoff"))).toEqual(["Kickoff"]));

  it("uses the path where two folders share a name", () => {
    expect(labels(folder("a", "Kickoff", "2025 / Kickoff"), folder("b", "Kickoff", "2026 / Kickoff"), folder("c", "Outreach", "Outreach")))
      .toEqual(["2025 / Kickoff", "2026 / Kickoff", "Outreach"]);
  });

  it("numbers folders whose path is the same too, so every choice can be told apart", () => {
    expect(labels(folder("a", "Kickoff", "Kickoff"), folder("b", "Kickoff", "Kickoff"))).toEqual(["Kickoff (1)", "Kickoff (2)"]);
  });

  it("keeps each label with its own folder", () => expect(folderLabels([folder("b", "B", "B")])).toEqual([{ folderId: "b", label: "B" }]));
});

const ready = (health: Partial<{ updating: boolean; failed: boolean; folderUnavailable: boolean }> = {}): LibraryStatus =>
  ({ state: "ready", updatedAt: NOW, updating: false, failed: false, folderUnavailable: false, ...health });
const notRead = (health: Partial<{ updating: boolean; failed: boolean; folderUnavailable: boolean }> = {}): LibraryStatus =>
  ({ state: "notIndexed", updating: false, failed: false, folderUnavailable: false, ...health });
const view = (status: LibraryStatus | undefined, count: number | undefined, filtered = false, complete = true) => libraryView({ status, count, complete, filtered });

describe("which state the library shows", () => {
  it("loads until both the folder’s state and the files are known", () => {
    expect(view(undefined, 3)).toBe("loading");
    expect(view(ready(), undefined)).toBe("loading");
  });

  it("says Drive is not connected, even if files are left over", () => expect(view({ state: "off" }, 3)).toBe("off"));

  it("shows nothing while the library folder cannot be opened", () => {
    expect(view(ready({ folderUnavailable: true }), 3)).toBe("folderUnavailable");
    expect(view(notRead({ folderUnavailable: true }), 0)).toBe("folderUnavailable");
  });

  it("tells reading, a failed first read and not yet read apart, filtered or not", () => {
    expect(view(notRead({ updating: true }), 0)).toBe("reading");
    expect(view(notRead({ updating: true, failed: true }), 0)).toBe("reading");
    expect(view(notRead({ failed: true }), 0)).toBe("readFailed");
    expect(view(notRead(), 0, true)).toBe("notRead");
  });

  it("tells an empty library from a search or folder that matches nothing", () => {
    expect(view(ready(), 0)).toBe("empty");
    expect(view(ready(), 0, true)).toBe("noMatches");
  });

  it("keeps files on screen whatever the last update did", () => {
    expect(view(ready({ failed: true }), 2)).toBe("files");
    expect(view(notRead({ updating: true }), 2)).toBe("files");
  });

  it("does not say nothing matches while the server has more to give", () => expect(view(ready(), 0, true, false)).toBe("files"));

  it("warns when the files may not be the whole folder", () => {
    expect(libraryNotice(ready())).toBeNull();
    expect(libraryNotice(ready({ updating: true }))).toBeNull();
    expect(libraryNotice(ready({ failed: true }))).toBe("updateFailed");
    expect(libraryNotice(notRead({ updating: true, failed: true }))).toBe("stillReading");
    expect(libraryNotice(notRead({ failed: true }))).toBe("updateFailed");
    expect(libraryNotice(notRead())).toBe("stillReading");
  });
});

const file = (id: string, width: number | null, height: number | null): LibraryFile => ({
  driveFileId: id, name: `${id}.jpg`, folder: "", folderId: "root", kind: "image", bytes: 1, width: null, height: null, durationMs: null, modifiedTime: 0,
  thumbnail: width === null || height === null ? null : { url: `https://example.test/${id}`, width, height },
});

describe("tile shapes", () => {
  it("takes the preview’s own shape, never the original file’s size fields", () => {
    expect(tileShape({ url: "u", width: 300, height: 400 })).toBeCloseTo(4 / 3);
    expect(tileShape(null)).toBe(0.75);
  });

  it("boxes very long and very wide pictures", () => {
    expect(tileShape({ url: "u", width: 100, height: 900 })).toBe(2);
    expect(tileShape({ url: "u", width: 900, height: 100 })).toBe(0.4);
  });
});

describe("which column a tile sits in", () => {
  const first = [file("a", 100, 200), file("b", 200, 100), file("c", 100, 100), file("d", 100, 100)];
  const placed = placeTiles(first, 2, new Map());

  it("fills the shortest column, in the list’s order", () => {
    // a is tall and fills column 0. b, c and d stack in column 1 while it is still the shorter one; then e goes back to column 0.
    expect(["a", "b", "c", "d"].map(id => placed.get(id))).toEqual([0, 1, 1, 1]);
    expect(placeTiles([...first, file("e", 100, 100)], 2, placed).get("e")).toBe(0);
  });

  it("never moves a tile already placed when more arrive", () => {
    const more = placeTiles([...first, file("e", 100, 300), file("f", 100, 100)], 2, placed);
    for (const [id, column] of placed) expect(more.get(id)).toBe(column);
    expect(more.size).toBe(6);
  });

  it("never moves a tile when a preview arrives late or a new file lands in front", () => {
    const later = [file("new", 100, 100), ...first.map(item => (item.driveFileId === "b" ? file("b", 100, 900) : item))];
    const next = placeTiles(later, 2, placed);
    for (const [id, column] of placed) expect(next.get(id)).toBe(column);
  });

  it("gives back the same placement when there is nothing new, so the screen does not redraw forever", () => {
    expect(placeTiles(first, 2, placed)).toBe(placed);
    const nothing = new Map<string, number>();
    expect(placeTiles([], 4, nothing)).toBe(nothing);
  });

  it("uses every column", () => expect(new Set(placeTiles(first, 4, new Map()).values())).toEqual(new Set([0, 1, 2, 3])));
});
