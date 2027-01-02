// Every string about files shared from another app (DESIGN.md section 9, docs/LANGUAGE.md). src/copy.test.ts scans this file.

import { addFromPhone, shell } from "../copy";

const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);
const again = (count: number) => `Share ${count === 1 ? "it" : "them"} again.`;

export const shared = {
  heading: "Shared from another app",
  stays: "Files stay here for up to an hour.",
  /** Without files: a share of which nothing could be kept. */
  sharedAt: (time: string, count: number) => `Shared at ${time}${count > 0 ? ` · ${files(count)}` : ""}`,
  signedOut: (count: number) => (count === 1 ? "Nobody was signed in when this was shared. Check that it’s yours." : "Nobody was signed in when these were shared. Check that they’re yours."),
  leftOut: (count: number) => `From your last share, ${files(count)} ${count === 1 ? "was" : "were"} left out:`,
  allLeftOut: "Nothing from your last share could be added:",
  nothingCame: "Nothing came through. Share a JPG or PNG photo, or an MP4 or MOV video.",
  /** Why files of the last share were left out, and what to do. A new share closes the open app and ends its uploads, so where the post has room the way is Add from phone. `below`: files are listed there. They can be gone while this is still said, and then there is room again. */
  reasons: {
    heic: (count: number) => (count === 1 ? "1 HEIC photo can’t be added. In your photos app, save a copy as JPG, then share the copy." : `${count} HEIC photos can’t be added. In your photos app, save copies as JPG, then share the copies.`),
    kind: (count: number) => `${files(count)} that can’t be used. Share a JPG or PNG photo, or an MP4 or MOV video.`,
    empty: (count: number) => `${files(count)} arrived empty. Check that ${count === 1 ? "it opens" : "they open"} on your phone, then add ${count === 1 ? "it" : "them"} in ${shell.newPost} with ${addFromPhone}.`,
    large: (count: number) => `${files(count)} ${count === 1 ? "is" : "are"} too big. Photos can be up to 25 MB, videos up to 300 MB. Trim or shrink ${count === 1 ? "it" : "them"}, then share again.`,
    many: (count: number, below: boolean) => `${files(count)} over the limit of 10. ${below ? "Add the files below to a post, wait until they’re all added, then share the rest for another post." : again(count)}`,
    full: (count: number, below: boolean) => `${files(count)} didn’t fit. Shared files can be up to 600 MB together. ${below ? `Add the files below to a post, then add the rest there with ${addFromPhone}.` : again(count)}`,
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
  emptyNote: "On an Android phone with Venom Media installed, you can share photos and videos to it from other apps.",
  shareFailed: "Your last share didn’t come through. Check that your phone has free space, then share the files again.",
  readFailed: "Shared files could not load. Try again. If it keeps happening, contact a Coach.",
  addFailed: "These files couldn’t be added. Try again. If it keeps happening, share them again.",
  removeFailed: "That couldn’t be removed. Try again. Shared files also go away by themselves within an hour.",

  /** The line in the app frame. */
  notice: (count: number) => `${files(count)} shared from another app`,
  open: "Open",
} as const;
