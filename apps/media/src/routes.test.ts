import { describe, expect, it } from "vitest";
import { ROUTES, newPostFor } from "./routes";
import { navFor } from "./nav";
import { EVERYONE, type StaffRole } from "./access";

const ROLES: readonly StaffRole[] = EVERYONE;
const route = (id: string) => {
  const found = ROUTES.find(item => item.id === id);
  if (!found) throw new Error(`No route ${id}`);
  return found;
};
const stateFor = (id: string, role: StaffRole) => newPostFor(route(id), role);

describe("My posts", () => {
  it.each([["editor", true], ["reviewer", false], ["admin", false]] as const)("opens for a %s, and is in the navigation: %s", (role, listed) => {
    expect(route("mine").audience).toContain(role);
    expect(navFor(role).some(item => item.id === "mine")).toBe(listed);
  });
});

describe("New post in the top bar", () => {
  it("is gold in the gallery of graphic templates, and quiet on its captions and beside an open graphic", () => {
    for (const role of ROLES) {
      const on = (search: string) => newPostFor(route("templates"), role, search);
      expect(on("?tab=graphic")).toBe("show"); expect(on("?tab=graphic&post=p1")).toBe("show");
      expect(on("?tab=graphic&graphic=countdown")).toBe("quiet"); expect(on("?tab=caption")).toBe("quiet"); expect(on("")).toBe("quiet");
      expect(newPostFor(route("compose"), role, "?tab=graphic")).toBe("hide");
    }
  });
  it("is quiet on the captions of Templates for every role, because Use in post is their gold action", () => {
    for (const role of ROLES) expect(stateFor("templates", role)).toBe("quiet");
  });
  it("is gold on the Directory for an Editor, who has no gold action there, and quiet for a Reviewer and an Admin, who have Add entry", () => {
    expect(stateFor("directory", "editor")).toBe("show");
    expect(stateFor("directory", "reviewer")).toBe("quiet");
    expect(stateFor("directory", "admin")).toBe("quiet");
  });
  it("is quiet on the Review queue, so no phone button covers a row’s decisions", () => {
    for (const role of ["reviewer", "admin"] as const) expect(stateFor("review", role)).toBe("quiet");
  });
  it("is gold on the screens that have no gold action, and hidden where posts are written, reviewed or set up, for every role", () => {
    for (const role of ROLES) {
      for (const id of ["calendar", "mine", "media"]) expect(stateFor(id, role)).toBe("show");
      for (const id of ["compose", "composeShared", "reviewPost", "settings"]) expect(stateFor(id, role)).toBe("hide");
    }
  });
  it("covers every screen and role with one of the three states", () => {
    for (const item of ROUTES) for (const role of ROLES) expect(["show", "quiet", "hide"]).toContain(newPostFor(item, role));
  });
  it("only the Directory differs by role", () => {
    const differing = ROUTES.filter(item => new Set(ROLES.map(role => newPostFor(item, role))).size > 1).map(item => item.id);
    expect(differing).toEqual(["directory"]);
  });
});
