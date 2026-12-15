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

// ---- Install help and the update prompt (M3a, src/pwa) ----

export const install = {
  heading: "Install Venom Media",
  intro: "Open Venom Media from your home screen or taskbar, in its own window.",
  button: "Install",
  installing: "Installing…",
  accepted: "Venom Media is installed. Open it from your home screen or taskbar.",
  dismissed: "The install was canceled. You can still install it from the browser menu.",
  iosHeading: "Add to Home Screen",
  iosSteps: ["Tap Share (the square with an up arrow) in Safari’s toolbar.", "Scroll down and tap Add to Home Screen.", "Tap Add.", "Open Venom Media from your Home Screen."],
  iosOtherBrowser: "Open this page in Safari to add it to your home screen.",
  menu: {
    chromium: "Open the browser menu (⋮ or …), then choose Install Venom Media.",
    android: "Tap the browser menu (⋮), then tap Install app or Add to Home screen.",
    safariMac: "In Safari, choose File, then Add to Dock.",
    firefox: "Firefox on a computer can’t install apps. Open Venom Media in Chrome or Edge to install it.",
  },
} as const;

export const update = {
  message: "A new version of Venom Media is ready. Updating reloads this page.",
  button: "Update",
  applying: "Updating…",
  later: "Not now",
} as const;

// ---- Developer sign-in (M3a, src/DeveloperSignIn.tsx). Development builds only: this section is dropped from production builds,
// and the build fails if any of it, or the panel, reaches one (devSignInGuard.ts). ----

export const developerSignIn = {
  heading: "Developer sign-in",
  note: "Development only. Signs in as a fictional test account. No real student, parent or staff data.",
  keyLabel: "Developer key",
  accounts: "Fictional accounts",
  signingIn: "Signing in…",
  signingInAs: (name: string) => `Signing in as ${name}…`,
  keyTooShort: (length: number) => `Enter the developer key first. It has at least ${length} characters.`,
  slow: "Developer sign-in is taking too long. Check your connection, reload the page and try again.",
  rejected: "That developer key wasn’t accepted. Check the key. If it’s right, the fictional accounts may not be set up yet.",
  stuck: "Signed in, but the app did not open. Reload the page.",
  failed: "Developer sign-in failed. Check the key and try again.",
} as const;
