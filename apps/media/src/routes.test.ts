import { describe, expect, it } from "vitest";
import { ROUTES } from "./routes";

describe("New post in the top bar", () => {
  const by = Object.fromEntries(ROUTES.map(route => [route.id, route.newPost]));

  it("is quiet on the screens that have their own gold action, so each view has one", () => {
    expect([by.directory, by.templates]).toEqual(["quiet", "quiet"]);
  });
  it("is gold on the screens that have none, and hidden where posts are written, reviewed or set up", () => {
    expect([by.calendar, by.mine, by.review, by.media]).toEqual(["show", "show", "show", "show"]);
    expect([by.compose, by.composeShared, by.reviewPost, by.settings]).toEqual(["hide", "hide", "hide", "hide"]);
  });
  it("covers every screen with one of the three states", () => {
    for (const route of ROUTES) expect(["show", "quiet", "hide"]).toContain(route.newPost);
  });
});
