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
  sharedFiles: "Sign in to see what you shared. Files stay on this phone for up to an hour.",
  failed: "Sign-in could not start. Try again. If it keeps happening, contact a Coach.",
} as const;

export const loading = "Loading…";
/** The button in New post. Other sentences send people to it. */
export const addFromPhone = "Add from phone";
export const noConnection = "No connection. Check your signal.";
/** Under the above when the app was opened by a share. */
export const sharedFilesStay = "The files you shared stay on this phone for up to an hour.";

export const noAccess = {
  documentTitle: "No access · Venom Media",
  heading: "No access",
  body: "Your account can’t use Venom Media yet. Ask a Coach to give you access.",
  signOut: "Sign out",
} as const;

export const failures = {
  load: "Venom Media could not load. Try again. If it keeps happening, contact a Coach.",
  screen: "This screen could not load. Try again. If it keeps happening, contact a Coach.",
  start: "Venom Media could not start. Contact a Coach.",
  tryAgain: "Try again",
  signOut: "Sign out",
} as const;

export const shell = {
  skip: "Skip to content",
  mainNav: "Main",
  newPost: "New post",
  signOut: "Sign out",
  switchToDark: "Switch to dark mode",
  switchToLight: "Switch to light mode",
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
  composeShared: { title: "Shared files" },
  review: { title: "Review queue", nav: "Review queue", tab: "Review" },
  reviewPost: { title: "Review post", nav: "Review queue", tab: "Review" },
  media: { title: "Team Library", nav: "Media", tab: "Media" },
  directory: { title: "Directory", nav: "Directory", tab: "Directory" },
  templates: { title: "Templates", nav: "Templates", tab: "Templates" },
  settings: { title: "Settings", nav: "Settings", tab: "Settings" },
} as const;
/** The title of New post while it shows a post that was sent before. */
export const sentPostTitle = "Post";

/** The empty line each screen shows until its feature is built (DESIGN.md section 9.3, "Empty"). */
export const empty = {
  calendar: "No posts",
  mine: "No posts yet",
  review: "Nothing to review",
  reviewPost: "Post not found",
  media: "No media",
} as const;

/** The Team Library: the team Drive folder's photos and videos (convex/media/library.ts). Refusals of Check now are the server's own words. */
export const mediaLibrary = {
  drive: "Team Shared Drive",
  openDrive: "Open Shared Drive",
  newTab: " (opens in a new tab)",
  justNow: "just now",
  minutesAgo: (count: number) => `${count} min ago`,
  hoursAgo: (count: number) => `${count} hr ago`,
  daysAgo: (count: number) => (count === 1 ? "1 day ago" : `${count} days ago`),
  checkNow: "Check now",
  updating: "Updating the Team Library…",
  checkFailed: "The Team Library couldn’t be updated. Check your connection and choose Check now again.",
  searchLabel: "Search media",
  searchPlaceholder: "Search…",
  folders: "Folders",
  allMedia: "All media",
  topFolder: "Not in a folder",
  listLabel: "Photos and videos",
  video: "Video",
  shown: (count: number) => (count === 1 ? "1 file shown" : `${count} files shown`),
  showMore: "Show more media",
  noMatches: "No matches",
  noMatchesNote: "Try another word or folder.",
  showAll: "Show all media",
  emptyNote: "Photos and videos added to the team Shared Drive show up here by themselves, usually within 10 minutes.",
  offTitle: "The team Drive isn’t connected",
  offNote: "Photos and videos show up here once it’s connected. Ask a Coach if you need them now.",
  offNoteAdmin: "Ask the person who set up Venom Media to connect it.",
  notReadTitle: "The team Drive hasn’t been read yet",
  notReadNote: "It happens by itself. Check back in 10 minutes.",
  readingTitle: "Reading the team Drive…",
  readingNote: "Files show up here as they’re found.",
  readFailedTitle: "The team Drive couldn’t be read",
  readFailedNote: "Venom Media tries again by itself. If this is still here in an hour, contact a Coach.",
  readFailedNoteAdmin: "Choose Check now. If it fails again, ask the person who set up Venom Media.",
  folderTitle: "The team Drive can’t be opened",
  folderNote: "Venom Media can’t get into it right now. Contact a Coach.",
  folderNoteAdmin: "Check that Venom Media can still view it in Google Drive, then choose Check now. If that doesn’t help, ask the person who set up Venom Media.",
  updateFailed: "The last update didn’t finish, so new files may be missing. It tries again by itself; if this is still here tomorrow, contact a Coach.",
  updateFailedAdmin: "The last update didn’t finish, so new files may be missing. It tries again by itself; if this is still here tomorrow, ask the person who set up Venom Media.",
  stillReading: "Still reading the team Drive. More files are on the way.",
  loadFailed: "The Team Library could not load. Try again. If it keeps happening, contact a Coach.",
  selected: (count: number) => `${count} selected`,
  selectionLabel: "Selected files",
  clear: "Clear",
  useInPost: "Use in post",
  openFile: (name: string) => `Open ${name} in Drive (opens in a new tab)`,
  photosOnly: "Photos only",
  videosOnly: "Videos only",
  pngOnly: "PNG only",
  full: (max: number) => `Limit of ${max} reached`,
} as const;

/** What each post status is called, everywhere. Typed against the stored statuses where it is shown (postStatus.tsx). */
export const postStatus = {
  draft: "Draft",
  changes: "Needs changes",
  pending: "In review",
  approved: "Approved",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  partial: "Partly published",
  failed: "Failed",
  cancelled: "Canceled",
} as const;

export const myPosts = {
  listLabel: "Your posts",
  toDo: "To do",
  submitted: "Submitted",
  fixThis: "Fix this",
  edited: (when: string) => `Edited ${when}`,
  showMore: "Show more posts",
  sent: "Sent for review",
  loadFailed: "My posts could not load. Try again. If it keeps happening, contact a Coach.",
} as const;

// ---- Calendar (M7, src/calendar) ----

export const calendar = {
  loadFailed: "Calendar could not load. Try again. If it keeps happening, contact a Coach.",
  offline: "You’re offline. Reconnect to see the latest.",
  viewLabel: "Calendar view",
  views: { week: "Week", month: "Month", list: "List" },
  statusLabel: "Status",
  allStatuses: "All statuses",
  showAllStatuses: "Show all statuses",
  previous: { week: "Previous week", month: "Previous month", list: "Previous month" },
  next: { week: "Next week", month: "Next month", list: "Next month" },
  today: "Today",
  todayHeading: (date: string) => `Today · ${date}`,
  eventsRow: "Events",
  nextEvent: (name: string) => `Next: ${name}`,
  inDays: "in",
  days: (count: number) => (count === 1 ? "day" : "days"),
  summaryLabel: "Posts shown",
  posts: (count: number) => (count === 1 ? "1 post" : `${count} posts`),
  inReview: (count: number) => `${count} in review`,
  needChanges: (count: number) => (count === 1 ? "1 needs changes" : `${count} need changes`),
  failed: (count: number) => `${count} failed`,
  truncated: {
    week: "Some posts or events in this week aren’t shown. If one is missing, contact a Coach.",
    month: "Some posts or events aren’t shown. Choose Week to see more.",
    list: "Some posts or events aren’t shown. Choose Week to see more.",
  },
  more: (count: number) => `+${count} more`,
  moreShort: (count: number) => `+${count}`,
  dayName: (date: string, posts: number, events: number) => `${date}, ${posts === 1 ? "1 post" : `${posts} posts`}${events === 0 ? "" : events === 1 ? ", 1 event" : `, ${events} events`}`,
  selectedDay: "Selected day",
  noPosts: "No posts",
  ownOnly: { draft: "Only your own drafts show here.", changes: "Only your own posts that need changes show here." },
  keyLabel: "What the marks mean",
  keyEvent: "Event",
  you: "You",
  timeAxis: "Posts by time",
} as const;

// ---- The bell and the notification choices (M7, src/bell) ----

export const bell = {
  title: "Notifications",
  /** The bell's name for a screen reader. `more` means there may be more unread than `count` says. */
  name: (count: number, more: boolean) => (count === 0 ? "Notifications" : more ? `Notifications, at least ${count} unread` : `Notifications, ${count} unread`),
  unread: "New",
  markAll: "Mark all as read",
  showMore: "Show more notifications",
  none: "No notifications",
  loadFailed: "Notifications could not load. Try again. If it keeps happening, contact a Coach.",
  markFailed: "Notifications weren’t marked as read. Try again. If it keeps happening, contact a Coach.",
  offline: "You’re offline. Reconnect to see new notifications.",
  someone: "Someone",
  sent: (name: string, title: string) => `${name} sent “${title}” for review`,
  approved: (name: string, title: string) => `${name} approved your post “${title}”`,
  changes: (name: string, title: string) => `${name} asked for changes to “${title}”`,
  rejected: (name: string, title: string) => `${name} rejected your post “${title}”`,
  published: (title: string) => `“${title}” was published`,
  partial: (title: string) => `“${title}” was only partly published`,
  failed: (title: string) => `“${title}” didn’t publish`,
  /** To its author and the Reviewers, after someone took the approval back or it stopped counting. */
  returned: (title: string) => `“${title}” is back in review and needs a new approval`,
  /** To its author and the person who scheduled it. It is still approved. */
  held: (title: string) => `“${title}” didn’t go out and needs a new date and time`,
  /** To the Reviewers, from its author. */
  retryAsked: (name: string, title: string) => `${name} asked you to try publishing “${title}” again`,
  /** About no post: `platform` is "Facebook" or "Instagram". */
  account: (platform: string) => `The team’s ${platform} account stopped working`,
} as const;

export const notificationChoices = {
  heading: "Notifications",
  note: "These show in the app only.",
  review: "Posts to review",
  decisions: "Decisions on my posts",
  failed: "Posts that failed",
  loadFailed: "Notification choices could not load. Try again. If it keeps happening, contact a Coach.",
  saveFailed: "That didn’t save. Try again. If it keeps happening, contact a Coach.",
} as const;

/** What a Reviewer decided, shown to the author of a post that came back or was rejected. */
export const feedback = {
  changes: (name: string) => `${name} asked for changes`,
  rejected: (name: string) => `${name} rejected this post`,
  /** The stored status is "cancelled"; its author is told it was rejected, when that is known. */
  status: "Rejected",
  note: (words: string) => `“${words}”`,
} as const;

export const settings = {
  account: "Account",
  name: "Name",
  level: "Level",
  signOut: "Sign out",
} as const;

const figure = (value: number) => value.toLocaleString("en-US");

/**
 * Settings, everyone: the team's Facebook Page and Instagram account (convex/media/metaAccounts.ts). The server gives an Editor the state only. What
 * to do about a problem is for Admins; `help` is keyed by the server's reason, or by the state where there is none.
 */
export const accounts = {
  heading: "Team accounts",
  loadFailed: "Team accounts could not load. Try again. If it keeps happening, contact a Coach.",
  platforms: { facebook: "Facebook", instagram: "Instagram" },
  states: { working: "Connected", attention: "Needs attention", not_set_up: "Not set up", not_checked: "Not checked yet", check_failed: "Last check didn’t go through" },
  checked: (ago: string) => `Checked ${ago}`,
  lastTried: (ago: string) => `Last tried ${ago}`,
  /** For everyone but an Admin, when an account needs attention. */
  tellCoach: "Tell a Coach.",
  help: {
    auth: "The key that connects this account stopped working. A Coach needs to replace it outside the app, then press Check now.",
    permission: "This account isn’t letting the app in. A Coach needs to fix that outside the app, then press Check now.",
    rate_limited: "Meta is busy with the team’s account. Press Check now in an hour.",
    noAnswer: "Meta couldn’t be reached or had a problem. Press Check now in a few minutes.",
    other: "Press Check now in a few minutes. If it keeps happening, contact a Coach.",
    not_set_up: "A Coach needs to set this up outside the app.",
    not_checked: "Press Check now.",
  },
  publishingOff: "Publishing is turned off here.",
  check: "Check now",
  checking: "Checking…",
  offline: "You’re offline. Reconnect to check the accounts.",
  done: "Check finished. The results are above.",
  /** The connection dropped, or something else that is not the server saying no: the check may still have run. */
  unconfirmed: "The result of that check couldn’t be confirmed. Look at the time above. If it hasn’t changed, try again.",
} as const;

/** Settings, Admin only: how many pictures each person may save (convex/media/library.ts, `pictureLimits`). */
export const pictureLimits = {
  heading: "Saved picture limits",
  intro: (perHour: number, megabytes: number) => `A saved picture is the finished picture someone makes for a post. Standard limits: ${figure(perHour)} pictures an hour and ${figure(megabytes)} MB a day.`,
  coaches: "Coaches aren’t listed because they always have the standard limits.",
  empty: "No one has been given Venom Media access yet.",
  emptyNote: "A Coach gives access in Venom Status.",
  loadFailed: "Saved picture limits could not load. Try again. If it keeps happening, contact a Coach.",
  standard: "Standard",
  own: (perHour: number, megabytes: number) => `${figure(perHour)} ${perHour === 1 ? "picture" : "pictures"} an hour, ${figure(megabytes)} MB a day`,
  change: "Change",
  changeFor: (name: string) => `Change limits for ${name}`,
  dialogTitle: (name: string) => `Saved picture limits for ${name}`,
  showMore: "Show more people",
  perHour: "Pictures an hour",
  perDay: "MB a day",
  range: (min: number, max: number) => `From ${figure(min)} to ${figure(max)}`,
  useStandard: "Use standard limits",
  startsNow: "Saved changes start right away, and this person’s count starts over.",
  missing: (min: number, max: number) => `Add a number from ${figure(min)} to ${figure(max)}.`,
  invalid: (min: number, max: number) => `Use a whole number from ${figure(min)} to ${figure(max)}.`,
  saved: (name: string) => `Limits saved for ${name}`,
  saveFailed: "That didn’t save. Try again. If it keeps happening, contact a Coach.",
} as const;

export const backToReview = "Back to Review queue";

// ---- Review queue and Review post (M7, src/review). Flags and refusals are keyed by what the server answers. ----

export const review = {
  loadFailed: "Review queue could not load. Try again. If it keeps happening, contact a Coach.",
  postLoadFailed: "Review post could not load. Try again. If it keeps happening, contact a Coach.",
  previewLoadFailed: "This preview could not load. Try again. If it keeps happening, contact a Coach.",
  offline: "You’re offline. Reconnect to review posts.",
  listLabel: "Posts to review",
  subteamGroup: "Subteam",
  all: "All",
  showMore: "Show more posts",
  showAll: "Show all posts",
  you: "You",
  noDate: "No date",
  preview: "Preview",
  openFull: "Open full review",
  select: (title: string) => `Select “${title}”`,
  selectedCount: (count: number) => `${count} selected`,
  selectAll: "Select all",
  clearSelection: "Clear selection",
  approveCount: (count: number) => (count === 1 ? "Approve 1 post" : `Approve ${count} posts`),
  atMost: (count: number) => `You can approve up to ${count} at once.`,
  leftOut: (flagged: number, own: number, over: number) => `Not selected: ${[flagged ? `${flagged} with a warning` : "", own ? `${own} of yours` : "", over ? `${over} over the limit` : ""].filter(Boolean).join(" · ")}`,
  approve: "Approve",
  requestChanges: "Request changes",
  reject: "Reject",
  approveNamed: (title: string) => `Approve “${title}”`,
  changesNamed: (title: string) => `Request changes on “${title}”`,
  rejectNamed: (title: string) => `Reject “${title}”`,
  withKey: (action: string, key: string) => `${action} · ${key}`,
  approved: (title: string) => `Approved “${title}”`,
  approvedCount: (count: number) => (count === 1 ? "Approved 1 post" : `Approved ${count} posts`),
  changesSent: (title: string) => `Requested changes on “${title}”`,
  rejected: (title: string) => `Rejected “${title}”`,
  notApprovedHeading: "Not approved",
  notApproved: (why: string) => `Not approved. ${why}`,
  refusedLine: (title: string, why: string) => `“${title}”: ${why}`,
  dismiss: "Close",
  refusals: {
    not_found: "We can’t find that post. Choose another one.",
    not_pending: "It isn’t in review anymore. Someone else may have reviewed it.",
    changed: "It changed since you opened it. Open it again, then decide.",
    own_post: "It’s your own post. Ask another Reviewer to review it.",
    media_unusable: "Its photo or video isn’t ready to post. Request changes instead.",
  },
  /** One’s own post has no Request changes: its author changes the file and sends it again. */
  ownUnusable: "Its photo or video isn’t ready to post. Edit the post and choose another one.",
  ownMissingFile: "This file is gone. Edit the post and choose another one.",
  sendFailed: "That didn’t go through. Check the post’s status, then try again.",
  cantUndo: (why: string) => `Can’t undo. ${why}`,
  cantUndoSome: (count: number, why: string) => `Can’t undo ${count === 1 ? "1 post" : `${count} posts`}. ${why}`,
  undoRefusals: {
    not_found: "That post can’t be found. Go back to Review queue.",
    too_late: "The 10 seconds to undo have passed. Open the post to check its status.",
    changed: "The post changed after that. Open it to check its status.",
  },
  undoFailed: "Undo didn’t go through. Check the post’s status.",
  noteTo: (name: string) => `Note to ${name}`,
  notePlaceholder: "Add a note…",
  sendTo: (name: string) => `Send to ${name}`,
  noteMissing: "Write what should change, then send it.",
  rejectTitle: (title: string) => `Reject “${title}”?`,
  noteOptional: "Note (optional)",
  /** One line in the Reject dialog, about the person who sent the post. */
  rejectWarning: (name: string) => `${name} can’t edit or send this post again. To ask for a fix, use Request changes.`,
  ownPost: "This is your post. Another Reviewer has to review it.",
  ownPostOrApprove: "This is your post. You can approve it yourself or leave it for another Reviewer.",
  sending: "Sending…",
  shortcuts: "Keyboard shortcuts",
  shortcutsSwitch: "Single-key shortcuts",
  shortcutRows: [["J", "Next post"], ["K", "Previous post"], ["A", "Approve"], ["R", "Request changes"], ["Z", "Undo"], ["?", "Keyboard shortcuts"]],
  sentBy: (name: string, when: string) => `This is what ${name} sent on ${when}.`,
  sentByYou: (when: string) => `This is what you sent on ${when}.`,
  platforms: { instagram: "Instagram", facebook: "Facebook" },
  types: { post: "Post", reel: "Reel", story: "Story" },
  typeLabel: "Type",
  platformsLabel: "Platforms",
  plannedLabel: "Planned time",
  eventLabel: "Event",
  subteamLabel: "Subteam",
  tagsLabel: "Tags",
  inPhoto: (name: string) => `${name} (in photo)`,
  noCaption: "No caption",
  storyNoCaption: "A Story has no caption",
  filesLabel: "Photos and videos",
  photo: "Photo",
  video: "Video",
  phoneUpload: (who: string) => (who ? `Phone upload · ${who}` : "Phone upload"),
  uploaders: { coach: "Coach", mentor: "Mentor", student: "Student", parent: "Parent" },
  playVideo: "Play video",
  playNamed: (name: string) => `Play video: ${name}`,
  videoOff: "The video can’t be shown right now.",
  photoOff: "The photo can’t be shown right now. Reload the page.",
  missingFile: "This file is gone. Request changes so the sender picks another one.",
  notReady: "Not ready to post",
  notInDrive: "Can’t be found in the Team Shared Drive right now",
  previousFile: "Previous photo or video",
  nextFile: "Next photo or video",
  filePlace: (at: number, of: number) => `${at} of ${of}`,
  flagsLabel: "Check before you approve",
  flags: {
    planned_passed: "Check the planned time. It has passed.",
    day_words_wrong: "Check the day words, such as “tomorrow”. They no longer match the date.",
    graphic_day_wrong: "Check the day count on the graphic. It no longer matches the date.",
    media_unusable: "Check the photo or video. It isn’t ready to post.",
    drive_not_found: "A file can’t be found in the Team Shared Drive right now. This post keeps its own copy, so you can still approve it.",
    not_all_checked: "Open this post to check its pictures. This list couldn’t check all of them.",
  },
  historyLabel: "Earlier decisions",
  decisions: { submitted: "Sent", approved: "Approved", changes: "Changes requested", rejected: "Rejected", undone: "Decision undone" },
  decidedBy: (what: string, name: string, when: string) => `${what} by ${name} · ${when}`,
  reasonGiven: (reason: string) => `Reason: ${reason}`,
} as const;

// Phone video upload (convex/media/uploads.ts). The server sends its own plain message with every refusal; these are the ones only the browser knows.
export const upload = {
  connectionLost: "The connection was lost. Check your signal, then try again.",
  wrongFile: "That’s a different video. Choose the one you started with.",
  stopped: "This video’s upload was stopped. Try again.",
  /** The same words as the server's `unknown` message (convex/lib/mediaUpload.ts); multipart.test.ts checks they match. */
  failed: "The upload failed. Try again. If it keeps happening, contact a Coach.",
} as const;

/** What each placeholder in a caption template is called on screen. The stored text is never shown (DESIGN.md section 5, "Chip field"). Indexing it by GraphicField fails to compile when a field has no name. */
export const fieldNames = {
  "event.name": "Event name",
  "event.date": "Event date",
  "event.time": "Start time",
  "event.location": "Location",
  "event.when": "Time until",
  "team.number": "Team number",
  "sponsor.name": "Sponsor name",
  "student.name": "Student name",
  "student.subteam": "Subteam",
  "event.days": "Days to go",
} as const;

/** Shared by the dialogs on the Directory and Templates screens. */
export const dialogs = {
  close: "Close",
  cancel: "Cancel",
  save: "Save",
  saving: "Saving…",
  undo: "Undo",
  discardTitle: "Discard changes?",
  discard: "Discard",
  keepEditing: "Keep editing",
} as const;

export const directory = {
  searchLabel: "Search directory",
  searchPlaceholder: "Search",
  addEntry: "Add entry",
  typeGroup: "Directory type",
  all: "All",
  categories: {
    first: "FIRST & programs",
    teams: "Teams",
    sponsors: "Sponsors",
    companies: "Companies",
    schools: "Schools & community",
    media: "Media",
  },
  empty: "No entries",
  noMatches: "No matches",
  showMore: "Show more entries",
  verified: "Verified",
  notVerified: "Not verified",
  notSet: "Not set",
  loadFailed: "Directory could not load. Try again. If it keeps happening, contact a Coach.",
  favorite: (name: string) => `Favorite: ${name}`,
  favoriteFailed: "Your favorites didn’t change. Try again.",
  entryCount: (count: number) => (count === 1 ? "1 entry" : `${count} entries`),
  copy: "Copy",
  copyValue: (value: string) => `Copy ${value}`,
  copied: (value: string) => `Copied ${value}`,
  copyFailed: "Couldn’t copy. Select the text and copy it.",
  instagram: "Instagram",
  facebook: "Facebook Page",
  teamNumber: "Team number",
  addTitle: "Add entry",
  editTitle: "Edit entry",
  fields: {
    name: "Name",
    category: "Type",
    instagramHandle: "Instagram handle",
    facebookPageName: "Facebook Page name",
    frcTeamNumber: "Team number",
    instagramUserId: "Instagram account ID",
    facebookPageId: "Facebook Page ID",
  },
  handlePlaceholder: "denhamvenom",
  saved: "Entry saved",
  archive: "Archive entry",
  archived: (name: string) => `Archived “${name}”`,
  verify: "Verify",
  saveAndVerify: "Save and verify",
  unverify: "Remove verified mark",
  saveAndUnverify: "Save and remove verified mark",
  organizationsOnly: "Organizations only. Never add a person or a student.",
  more: "More",
  verifiedToast: (name: string) => `Verified “${name}”`,
  unverifiedToast: (name: string) => `Removed the verified mark from “${name}”`,
  nameMissing: "Add a name.",
  saveFailed: "That didn’t save. Try again. If it keeps happening, contact a Coach.",
} as const;

export const templates = {
  tabs: { label: "Templates", caption: "Caption templates", graphic: "Graphic templates" },
  listLabel: "Caption templates",
  newTemplate: "New template",
  empty: "No templates",
  loadFailed: "Templates could not load. Try again. If it keeps happening, contact a Coach.",
  useInPost: "Use in post",
  edit: "Edit",
  facebookLabel: "Facebook:",
  newTitle: "New template",
  editTitle: "Edit template",
  name: "Name",
  instagramText: "Instagram text",
  facebookText: "Facebook text",
  facebookPlaceholder: "Same as Instagram",
  captionPlaceholder: "Caption…",
  hashtags: "Hashtags",
  hashtagsPlaceholder: "#FRC8044 #DenhamVenom",
  nameMissing: "Give the template a name.",
  bodyMissing: "Write the Instagram text.",
  hashtagsInvalid: "Each hashtag can use only letters, numbers and underscores.",
  insertField: "Insert field",
  insertFieldIn: (field: string) => `Insert field in ${field}`,
  saveTemplate: "Save template",
  saved: "Template saved",
  archive: "Archive template",
  archived: (name: string) => `Archived “${name}”`,
  saveFailed: "That didn’t save. Try again. If it keeps happening, contact a Coach.",
} as const;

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
