// Every person-visible string lives here, written to DESIGN.md section 9 and docs/LANGUAGE.md.
// src/copy.test.ts scans this file and every JSX string for banned words.

export const brand = {
  name: "Venom Media",
  team: "Team 8044",
  logoAlt: "Denham Venom",
} as const;

export const signIn = {
  documentTitle: "Sign in · Venom Media",
  button: "Sign in with Google",
  starting: "Signing in…",
  failed: "Sign-in could not start. Try again. If it keeps happening, contact a Coach.",
} as const;

export const loading = "Loading…";

export const noAccess = {
  documentTitle: "No access · Venom Media",
  heading: "No access",
  body: "Your account can’t use Venom Media yet. Ask a Coach to give you access.",
  signOut: "Sign out",
} as const;

export const failures = {
  load: "Venom Media could not load. Try again. If it keeps happening, contact a Coach.",
  start: "Venom Media could not start. Contact a Coach.",
  tryAgain: "Try again",
  signOut: "Sign out",
} as const;

export const shell = {
  skip: "Skip to content",
  mainNav: "Main",
  newPost: "New post",
  signOut: "Sign out",
  switchTheme: "Switch light or dark mode",
} as const;

export const roles = {
  editor: "Editor",
  reviewer: "Reviewer",
  admin: "Admin",
} as const;

/** Page titles and the short phone tab labels (demo TITLES and PHONE_TITLES). */
export const pages = {
  calendar: { title: "Calendar", nav: "Calendar", tab: "Calendar" },
  mine: { title: "My posts", nav: "My posts", tab: "My posts" },
  compose: { title: "New post", nav: "New post", tab: "New post" },
  review: { title: "Review queue", nav: "Review queue", tab: "Review" },
  reviewPost: { title: "Review post", nav: "Review queue", tab: "Review" },
  media: { title: "Media library", nav: "Media", tab: "Media" },
  directory: { title: "Directory", nav: "Directory", tab: "Directory" },
  templates: { title: "Templates", nav: "Templates", tab: "Templates" },
  settings: { title: "Settings", nav: "Settings", tab: "Settings" },
} as const;

/** The empty line each screen shows until its feature is built (DESIGN.md section 9.3, "Empty"). */
export const empty = {
  calendar: "No posts",
  mine: "No posts yet",
  compose: "None",
  composeShared: "No media",
  review: "Nothing to review",
  reviewPost: "Post not found",
  media: "No media",
  directory: "None",
  templates: "None",
} as const;

export const settings = {
  account: "Account",
  name: "Name",
  level: "Level",
  signOut: "Sign out",
} as const;

export const backToReview = "Back to Review queue";

// Phone video upload (convex/media/uploads.ts). The server sends its own plain message with every refusal; these are the ones only the browser knows.
export const upload = {
  connectionLost: "The connection was lost. Choose the same video to pick up where it stopped.",
  wrongFile: "This isn’t the video you started with. Choose the same video to pick up where it stopped.",
  stopped: "The upload was stopped. Choose the video to start again.",
  /** The same words as the server's `unknown` message (convex/lib/mediaUpload.ts); multipart.test.ts checks they match. */
  failed: "The upload failed. Try again. If it keeps happening, contact a Coach.",
} as const;
