/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import type { GraphicLayer } from "../lib/mediaValidators";
import { mediaFixture, refusalOf, type MediaFixture } from "../../testMediaFixture";

const modules = import.meta.glob("/convex/**/*.ts");
type Saved = { templateId: Id<"graphicTemplates">; versionId: Id<"graphicTemplateVersions">; revision: number };
const base = { id: 1, name: "Picture", opacity: 100, hidden: false, locked: false };
const text = (words: string): GraphicLayer => ({ ...base, kind: "text", text: words, weight: 700, upper: false, track: 0, anchor: "middle", size: 30, color: "white", x: 50, y: 50 });
const photo = (assetId?: Id<"mediaAssets">): GraphicLayer => ({ ...base, kind: "photo", tint: "purple", tintAmount: 20, ...(assetId ? { assetId } : {}) });
const cutout = (assetId: Id<"mediaAssets">): GraphicLayer => ({ ...base, kind: "cutout", assetId, x: 50, y: 100, scale: 100 });
const save = (f: MediaFixture, args: { name?: string; layers?: GraphicLayer[]; templateId?: Id<"graphicTemplates">; expectedRevision?: number } = {}) =>
  f.mutation<Saved>("reviewer", "media/graphicTemplates:save", { name: "Match day", aspect: "4:5", layers: [text("GO")], ...args });
const names = async (f: MediaFixture) => (await f.query<Array<{ name: string }>>("editor", "media/graphicTemplates:list")).map(row => row.name);

const STALE = "This template changed since you opened it. Use Save as new template to keep your changes.";
const GONE = "This template was archived. Use Save as new template to keep your changes.";
const JUST_CHANGED = "This template changed a moment ago. Try again.";

it("adds a version with each save and never changes an old one", async () => {
  const f = await mediaFixture(modules);
  const first = await save(f);
  const [version] = await f.rows("graphicTemplateVersions");
  const second = await save(f, { templateId: first.templateId, expectedRevision: 1, name: "Match day 2", layers: [text("{{event.name}}"), { ...photo(), id: 2 }] });
  await f.mutation("reviewer", "media/graphicTemplates:archive", { templateId: first.templateId, expectedRevision: 2 });
  const versions = await f.rows("graphicTemplateVersions");
  expect(versions).toEqual([version, expect.objectContaining({ _id: second.versionId, templateId: first.templateId, version: 2 })]);
  expect(version).toMatchObject({ _id: first.versionId, version: 1, layers: [text("GO")] });
  expect(await f.query("editor", "media/graphicTemplates:get", { templateId: first.templateId })).toMatchObject({ name: "Match day 2", version: 2, versionId: second.versionId, archived: true, layers: [{ kind: "text" }, { kind: "photo" }] });
  const trail = await f.rows("audit");
  expect(trail.map(row => [row.action, row.actorId])).toEqual([["create", f.ids.reviewer], ["update", f.ids.reviewer], ["archive", f.ids.reviewer]]);
  expect(JSON.parse(trail[1].beforeJson!)).toEqual({ name: "Match day", aspect: "4:5", archived: false, revision: 1, version: 1, layers: 1 });
});

describe("pictures in a template", () => {
  const png = { mimeType: "image/png" as const };
  it.each<[string, (id: Id<"mediaAssets">) => GraphicLayer, Partial<Doc<"mediaAssets">>, string | null]>([
    ["a Drive photo", photo, {}, null],
    ["a Drive PNG cut-out", cutout, png, null],
    ["a JPEG cut-out", cutout, {}, "Use a PNG with a transparent background for a cut-out."],
    ["a phone upload", photo, { source: "upload" }, "The photo on the layer “Picture” can’t be saved in a template. Choose one from the team Drive."],
    ["the Reviewer’s own graphic", photo, { source: "canvas" }, "The photo on the layer “Picture” can’t be saved in a template. Choose one from the team Drive."],
    ["a photo still being copied", photo, { state: "snapshotting" }, "The photo on the layer “Picture” can’t be saved in a template. Choose one from the team Drive."],
    ["a video", photo, { kind: "video", mimeType: "video/mp4" }, "The photo on the layer “Picture” can’t be saved in a template. Choose one from the team Drive."],
  ])("%s", async (_name, layer, extra, message) => {
    const f = await mediaFixture(modules);
    const saved = save(f, { layers: [layer(await f.asset(f.ids.reviewer, extra))] });
    if (message === null) await saved;
    else expect(await refusalOf(saved)).toBe(message);
    expect(await f.rows("graphicTemplates")).toHaveLength(message === null ? 1 : 0);
    expect(await f.rows("graphicTemplateVersions")).toHaveLength(message === null ? 1 : 0);
  });
});

it("refuses bad layers, a used name, an old version and a template that is gone", async () => {
  const f = await mediaFixture(modules);
  const { templateId } = await save(f);
  expect(await refusalOf(save(f, { name: "Other", layers: [text("{{match.score}}")] }))).toBe("Use Insert field to add event details.");
  expect(await refusalOf(save(f, { name: " match  DAY " }))).toBe("A template named “match DAY” already exists. Use another name.");
  await save(f, { templateId, expectedRevision: 1 });
  expect(await refusalOf(save(f, { templateId, expectedRevision: 1 }))).toBe(STALE);
  expect(await refusalOf(f.mutation("reviewer", "media/graphicTemplates:archive", { templateId, expectedRevision: 1 }))).toBe(JUST_CHANGED);
  await f.mutation("reviewer", "media/graphicTemplates:archive", { templateId, expectedRevision: 2 });
  expect(await refusalOf(save(f, { templateId, expectedRevision: 3 }))).toBe(GONE);
  expect(await refusalOf(f.mutation("reviewer", "media/graphicTemplates:archive", { templateId, expectedRevision: 3 }))).toBe("That template was already archived.");
  expect(await refusalOf(f.mutation("reviewer", "media/graphicTemplates:restore", { templateId, expectedRevision: 2 }))).toBe(JUST_CHANGED);
  expect(await f.rows("graphicTemplateVersions")).toHaveLength(2);
});

it("brings an archived template back while its name is free", async () => {
  const f = await mediaFixture(modules);
  const { templateId } = await save(f);
  const restore = (expectedRevision: number) => f.mutation("reviewer", "media/graphicTemplates:restore", { templateId, expectedRevision });
  await f.mutation("reviewer", "media/graphicTemplates:archive", { templateId, expectedRevision: 1 });
  expect(await names(f)).toEqual([]);
  const { templateId: taker } = await save(f);
  expect(await refusalOf(restore(2))).toBe("Another template is now named “Match day”. Archive that one first, then restore this one.");
  await f.patch(taker, { archived: true });
  await restore(2);
  expect(await names(f)).toEqual(["Match day"]);
});

it("takes at most 60 saves an hour from one person", async () => {
  vi.useFakeTimers();
  try {
    const f = await mediaFixture(modules);
    const { templateId } = await save(f);
    for (let revision = 1; revision < 60; revision++) await save(f, { templateId, expectedRevision: revision });
    expect(await refusalOf(save(f, { templateId, expectedRevision: 60 }))).toBe("You’ve reached your hourly limit for saving templates. Try again in an hour.");
    await f.mutation("admin", "media/graphicTemplates:save", { name: "Theirs", aspect: "1:1", layers: [text("GO")] });
    vi.setSystemTime(Date.now() + 3_600_000);
    await save(f, { templateId, expectedRevision: 60 });
  } finally { vi.useRealTimers(); }
});

it("keeps at most 60 live templates", async () => {
  const f = await mediaFixture(modules);
  const { templateId, versionId } = await save(f);
  await f.t.run(async ctx => {
    for (let i = 0; i < 59; i++) await ctx.db.insert("graphicTemplates", { name: `T${i}`, nameKey: `t${i}`, aspect: "1:1", currentVersionId: versionId, archived: false, revision: 1, updatedBy: f.ids.coach, updatedAt: 1 });
  });
  expect(await refusalOf(save(f, { name: "One more" }))).toBe("There are already 60 templates. Archive one before adding another.");
  await save(f, { templateId, expectedRevision: 1 }); // changing one is still fine
  expect(await names(f)).toHaveLength(60);
});
