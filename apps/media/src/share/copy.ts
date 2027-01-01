// Every string about files shared from another app (DESIGN.md section 9, docs/LANGUAGE.md). src/copy.test.ts scans this file.

const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);

export const shared = {
  heading: "Shared from another app",
  sharedAt: (time: string) => `Shared at ${time}`,
  signedOut: "Nobody was signed in when these were shared. Check that they’re yours.",
  arrived: (count: number) => `${files(count)} arrived in your last share.`,
  leftOut: (count: number) => (count === 1 ? "1 was left out:" : `${count} were left out:`),
  /** Why files of the last share were left out, and what to do. */
  reasons: {
    heic: (count: number) => (count === 1 ? "1 HEIC photo. That kind can’t be added. Share a JPG copy of it instead." : `${count} HEIC photos. That kind can’t be added. Share JPG copies of them instead.`),
    kind: (count: number) => `${files(count)} of another kind. Share a JPG or PNG photo, or an MP4 or MOV video.`,
    empty: (count: number) => `${files(count)} with nothing in ${count === 1 ? "it" : "them"}. Check that ${count === 1 ? "it opens" : "they open"} on your phone, then share again.`,
    large: (count: number) => `${files(count)} over the size limit. A photo can be up to 25 MB and a video up to 300 MB. Share a smaller copy.`,
    many: (count: number) => `${files(count)} over the limit of 10. Add or remove the files here, then share the rest.`,
    full: (count: number) => `${files(count)} that didn’t fit. All files here can be up to 600 MB together. Add or remove some, then share the rest.`,
  },
  missing: "If a file is missing, your phone may have left it out. Share it again as a JPG, PNG, MP4 or MOV.",
  stays: "Files stay here for up to an hour after you share them.",
  add: "Add to a new post",
  adding: "Adding…",
  notNow: "Not now",
  close: "Close",
  remove: "Remove",
  removeNamed: (name: string) => `Remove ${name}`,
  removed: (name: string) => `Removed “${name}”`,
  removeAll: "Remove all",
  question: { title: "Remove all shared files?", note: "They’re removed from Venom Media. The originals stay where they are on your phone.", keep: "Keep them" },
  emptyTitle: "No shared files",
  emptyNote: "With Venom Media installed on an Android phone, you can share photos and videos to it from other apps. They stay here for up to an hour.",
  shareFailed: "Your last share didn’t come through. Check that your phone has free space, then share the files again.",
  readFailed: "Shared files could not load. Try again. If it keeps happening, contact a Coach.",
  addFailed: "These files couldn’t be added. Try again. If it keeps happening, share them again.",
  removeFailed: "That couldn’t be removed. Try again. Shared files also go away by themselves within an hour.",

  /** The line in the app frame. */
  notice: (count: number) => `${files(count)} shared from another app`,
  open: "See files",
} as const;
