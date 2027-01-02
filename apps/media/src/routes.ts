import type { ComponentType } from "react";
import { EVERYONE, type Audience, type StaffRole } from "./access";
import { pages } from "./copy";

type RouteModule = { Component: ComponentType };

/** One lazy loader per screen. The router and the preloader share these, so a preloaded screen is the one that opens. */
const loaders = {
  calendar: () => import("./routes/Calendar"),
  mine: () => import("./routes/Mine"),
  compose: () => import("./routes/Compose"),
  composeShared: () => import("./routes/ComposeShared"),
  review: () => import("./routes/Review"),
  reviewPost: () => import("./routes/ReviewPost"),
  media: () => import("./routes/Media"),
  directory: () => import("./routes/Directory"),
  templates: () => import("./routes/Templates"),
  settings: () => import("./routes/Settings"),
} satisfies Record<string, () => Promise<RouteModule>>;

export type RouteId = keyof typeof loaders;

/** New post in the top bar: "show" is the gold button (and the phone button), "quiet" a plain button on desktop only (the screen has its own gold action), "hide" none. */
export type NewPost = "show" | "quiet" | "hide";

export type RouteInfo = { id: RouteId; path: string; title: string; phoneTitle: string; audience: Audience; newPost: NewPost; editorNewPost?: NewPost };

/** The New post state for one role and address. Editors have no gold action of their own on the Directory, so it shows New post there. The gallery of graphic templates has none either; an open graphic has. */
export function newPostFor(route: RouteInfo, role: StaffRole, search = ""): NewPost {
  if (route.id === "templates") {
    const params = new URLSearchParams(search);
    if (params.get("tab") === "graphic" && !params.get("graphic")) return "show";
  }
  return role === "editor" && route.editorNewPost ? route.editorNewPost : route.newPost;
}

/** Paths from IMPLEMENTATION.md section 2 (Router). `POST /share` is not a route; only a service worker answers it. */
export const ROUTES: readonly RouteInfo[] = [
  { id: "calendar", path: "calendar", title: pages.calendar.title, phoneTitle: pages.calendar.title, audience: EVERYONE, newPost: "show" },
  // Every role writes posts and finds them again here. Only an Editor has it in the navigation (nav.ts).
  { id: "mine", path: "mine", title: pages.mine.title, phoneTitle: pages.mine.title, audience: EVERYONE, newPost: "show" },
  { id: "compose", path: "compose", title: pages.compose.title, phoneTitle: pages.compose.title, audience: EVERYONE, newPost: "hide" },
  { id: "composeShared", path: "compose/shared", title: pages.composeShared.title, phoneTitle: pages.composeShared.title, audience: EVERYONE, newPost: "hide" },
  { id: "review", path: "review", title: pages.review.title, phoneTitle: pages.review.tab, audience: ["reviewer", "admin"], newPost: "quiet" },
  { id: "reviewPost", path: "review/:postId", title: pages.reviewPost.title, phoneTitle: pages.reviewPost.tab, audience: ["reviewer", "admin"], newPost: "hide" },
  { id: "media", path: "media", title: pages.media.title, phoneTitle: pages.media.tab, audience: EVERYONE, newPost: "show" },
  { id: "directory", path: "directory", title: pages.directory.title, phoneTitle: pages.directory.title, audience: EVERYONE, newPost: "quiet", editorNewPost: "show" },
  { id: "templates", path: "templates", title: pages.templates.title, phoneTitle: pages.templates.title, audience: EVERYONE, newPost: "quiet" },
  { id: "settings", path: "settings", title: pages.settings.title, phoneTitle: pages.settings.title, audience: EVERYONE, newPost: "hide" },
];

export function loadRoute(id: RouteId) { return loaders[id](); }

const started = new Set<RouteId>();
/** Starts downloading a screen's code ahead of the click. Safe to call many times. */
export function preloadRoute(id: RouteId) {
  if (started.has(id)) return;
  started.add(id);
  loaders[id]().catch(error => {
    started.delete(id);
    console.warn(`Screen ${id} could not be preloaded.`, error);
  });
}
