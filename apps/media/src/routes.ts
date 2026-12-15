import type { ComponentType } from "react";
import { EVERYONE, type Audience } from "./access";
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

export type RouteInfo = { id: RouteId; path: string; title: string; phoneTitle: string; audience: Audience; hideNewPost: boolean };

/** Paths from IMPLEMENTATION.md section 2 (Router). `POST /share` is not a route; only a service worker answers it. */
export const ROUTES: readonly RouteInfo[] = [
  { id: "calendar", path: "calendar", title: pages.calendar.title, phoneTitle: pages.calendar.title, audience: EVERYONE, hideNewPost: false },
  { id: "mine", path: "mine", title: pages.mine.title, phoneTitle: pages.mine.title, audience: ["editor"], hideNewPost: false },
  { id: "compose", path: "compose", title: pages.compose.title, phoneTitle: pages.compose.title, audience: EVERYONE, hideNewPost: true },
  { id: "composeShared", path: "compose/shared", title: pages.compose.title, phoneTitle: pages.compose.title, audience: EVERYONE, hideNewPost: true },
  { id: "review", path: "review", title: pages.review.title, phoneTitle: pages.review.tab, audience: ["reviewer", "admin"], hideNewPost: false },
  { id: "reviewPost", path: "review/:postId", title: pages.reviewPost.title, phoneTitle: pages.reviewPost.tab, audience: ["reviewer", "admin"], hideNewPost: true },
  { id: "media", path: "media", title: pages.media.title, phoneTitle: pages.media.tab, audience: EVERYONE, hideNewPost: false },
  { id: "directory", path: "directory", title: pages.directory.title, phoneTitle: pages.directory.title, audience: EVERYONE, hideNewPost: false },
  { id: "templates", path: "templates", title: pages.templates.title, phoneTitle: pages.templates.title, audience: EVERYONE, hideNewPost: false },
  { id: "settings", path: "settings", title: pages.settings.title, phoneTitle: pages.settings.title, audience: EVERYONE, hideNewPost: true },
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
