// The only files the check page may send, shared by the page and the server.
export const PATHS = ["worker", "page"] as const;
export const SOURCES = ["exif", "large", "png"] as const;
export const KINDS = ["feed", "story", "graphic"] as const;
export const STAGES = ["raw", "final"] as const;

export type CheckPath = (typeof PATHS)[number];
export type Source = (typeof SOURCES)[number];
export type Kind = (typeof KINDS)[number];

export const pictureName = (path: CheckPath, source: Source, kind: Kind, stage: (typeof STAGES)[number]) => `${path}-${source}-${kind}-${stage}.jpg`;
export const REPORT_NAME = "report.json";
export const RESULT_NAMES: readonly string[] = [REPORT_NAME, ...PATHS.flatMap(path => SOURCES.flatMap(source => KINDS.flatMap(kind => STAGES.map(stage => pictureName(path, source, kind, stage)))))];
