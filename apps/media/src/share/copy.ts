// Every string about files shared from another app (DESIGN.md section 9, docs/LANGUAGE.md). src/copy.test.ts scans this file.

const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);

export const shared = {
  heading: "Shared from another app",
  stays: "Files stay here for up to an hour. Your originals stay on your phone.",
  /** Without files: a share of which nothing could be kept. */
  sharedAt: (time: string, count: number) => `Shared at ${time}${count > 0 ? ` · ${files(count)}` : ""}`,
  signedOut: "Nobody was signed in when these were shared. Check that they’re yours.",
  leftOut: (count: number) => `From your last share, ${files(count)} ${count === 1 ? "was" : "were"} left out:`,
  allLeftOut: "Nothing from your last share could be added:",
  nothingCame: "Nothing came through. Share a JPG or PNG photo, or an MP4 or MOV video.",
  /** Why files of the last share were left out, and what to do. A new share closes the open app, so uploads have to end first. */
  reasons: {
    heic: (count: number) => (count === 1 ? "1 HEIC photo can’t be added. In your photos app, save a copy as JPG, then share the copy." : `${count} HEIC photos can’t be added. In your photos app, save copies as JPG, then share the copies.`),
    kind: (count: number) => `${files(count)} that can’t be used. Share a JPG or PNG photo, or an MP4 or MOV video.`,
    empty: (count: number) => `${files(count)} with nothing in ${count === 1 ? "it" : "them"}. Check that ${count === 1 ? "it opens" : "they open"} on your phone, then share again.`,
    large: (count: number) => `${files(count)} ${count === 1 ? "is" : "are"} too big (photos 25 MB, videos 300 MB). Trim or shrink ${count === 1 ? "it" : "them"}, then share again.`,
    many: (count: number) => `${files(count)} over the limit of 10. Add the files here, wait until they’ve uploaded, then share the rest.`,
    full: (count: number) => `${files(count)} didn’t fit. Files here can be up to 600 MB together. Add these, wait until they’ve uploaded, then share the rest.`,
  },
  missing: "Missing a file? Share it again as a JPG, PNG, MP4 or MOV.",
  checking: "Checking…",
  add: "Add to a new post",
  adding: "Adding…",
  notNow: "Not now",
  close: "Close",
  remove: "Remove",
  removeNamed: (name: string) => `Remove ${name}`,
  removed: (name: string) => `Removed “${name}”`,
  removeAll: "Remove all",
  removedAll: "Removed all shared files.",
  question: { title: "Remove all shared files?", note: "They’re removed from Venom Media. The originals stay where they are on your phone.", keep: "Keep them" },
  emptyTitle: "No shared files",
  emptyNote: "With Venom Media installed on an Android phone, you can share photos and videos to it from other apps. They stay here for up to an hour.",
  shareFailed: "Your last share didn’t come through. Check that your phone has free space, then share the files again.",
  readFailed: "Shared files could not load. Try again. If it keeps happening, contact a Coach.",
  addFailed: "These files couldn’t be added. Try again. If it keeps happening, share them again.",
  removeFailed: "That couldn’t be removed. Try again. Shared files also go away by themselves within an hour.",

  /** The line in the app frame. */
  notice: (count: number) => `${files(count)} shared from another app`,
  open: "Open",
} as const;
