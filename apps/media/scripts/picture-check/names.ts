// The only files the check page may send, shared by the page and the server.
export const PATHS = ["worker", "page"] as const;
const STAGES = ["raw", "final"] as const;

export type CheckPath = (typeof PATHS)[number];
export type Source = "exif" | "large" | "png" | "huge";
export type Kind = "feed" | "story" | "graphic";
export type Check = { source: Source; kind: Kind };

const everyKind = (source: Source): Check[] => (["feed", "story", "graphic"] as const).map(kind => ({ source, kind }));
export const CHECKS: readonly Check[] = [...everyKind("exif"), ...everyKind("large"), ...everyKind("png")];
/** About 48 megapixels. Last, because a phone may run out of memory here. */
export const HUGE_CHECK: Check = { source: "huge", kind: "feed" };

export const pictureName = (path: CheckPath, { source, kind }: Check, stage: (typeof STAGES)[number]) => `${path}-${source}-${kind}-${stage}.jpg`;
export const REPORT_NAME = "report.json";
/** Sent before the heaviest part, so there is something to read when a phone gives up there. */
export const EARLY_REPORT_NAME = "report-so-far.json";
export const REPORT_NAMES: readonly string[] = [REPORT_NAME, EARLY_REPORT_NAME];
export const RESULT_NAMES: readonly string[] = [...REPORT_NAMES, ...PATHS.flatMap(path => [...CHECKS, HUGE_CHECK].flatMap(check => STAGES.map(stage => pictureName(path, check, stage))))];
