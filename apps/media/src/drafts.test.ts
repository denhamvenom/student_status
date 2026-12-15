import { describe, expect, it } from "vitest";
import { orgArgs, templateArgs, type OrgDraft } from "./drafts";

describe("templateArgs", () => {
  const draft = { name: "  Event announcement ", body: " Heading to {{event.name}} ", facebook: "", hashtags: "#FRC8044, #DenhamVenom #frc8044" };
  it("trims, splits the hashtags and leaves a blank Facebook text out", () => {
    expect(templateArgs(draft)).toEqual({ ok: true, args: { name: "Event announcement", body: "Heading to {{event.name}}", hashtags: ["FRC8044", "DenhamVenom"] } });
  });
  it("keeps a Facebook text", () => {
    expect(templateArgs({ ...draft, facebook: " For Facebook " })).toMatchObject({ ok: true, args: { facebook: "For Facebook" } });
  });
  it.each([
    ["a blank name", { name: "  " }, "name"],
    ["blank text", { body: "\n " }, "body"],
    ["a hashtag with a dash", { hashtags: "#two-words" }, "hashtags"],
  ] as const)("names the first problem for %s", (_label, change, problem) => {
    expect(templateArgs({ ...draft, ...change })).toEqual({ ok: false, problem });
  });
  it("allows no hashtags", () => {
    expect(templateArgs({ ...draft, hashtags: "" })).toMatchObject({ ok: true, args: { hashtags: [] } });
  });
});

describe("orgArgs", () => {
  const draft: OrgDraft = { name: " Team 118 Robonauts ", category: "teams", instagramHandle: " @frc118", facebookPageName: "", frcTeamNumber: "118", instagramUserId: "", facebookPageId: " 100000000000001 " };
  it("drops blanks and the @, and trims the rest", () => {
    expect(orgArgs(draft)).toEqual({ ok: true, args: { category: "teams", name: "Team 118 Robonauts", instagramHandle: "frc118", frcTeamNumber: "118", facebookPageId: "100000000000001" } });
  });
  it("keeps the team number for a Team and drops it for every other type, even if one was typed before the type changed", () => {
    expect(orgArgs(draft)).toMatchObject({ ok: true, args: { frcTeamNumber: "118" } });
    for (const category of ["first", "sponsors", "companies", "schools", "media"] as const) {
      const result = orgArgs({ ...draft, category });
      expect(result).toMatchObject({ ok: true });
      expect(result).not.toHaveProperty("args.frcTeamNumber");
    }
  });
  it("needs a name", () => {
    expect(orgArgs({ ...draft, name: " " })).toEqual({ ok: false, problem: "name" });
  });
  it("sends a lone @ as no handle, so the server clears it", () => {
    expect(orgArgs({ ...draft, instagramHandle: "@" })).not.toHaveProperty("args.instagramHandle");
  });
});
