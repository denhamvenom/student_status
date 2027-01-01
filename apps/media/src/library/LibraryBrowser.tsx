import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useConvex, usePaginatedQuery, useQuery } from "convex/react";
import { Check, Clock, ExternalLink, Film, Image as ImageIcon, Play } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { assertNever } from "../access";
import { EmptyState } from "../components";
import { empty, mediaLibrary as copy } from "../copy";
import { folderLabels, lengthInWords, libraryNotice, libraryView, placeTiles, sizeInWords, tileShape, type LibraryFile, type LibraryFolder, type LibraryNotice, type LibraryStatus, type LibraryView } from "../mediaLibrary";
import { TilesSkeleton } from "../Skeleton";
import { useDebounced } from "../useDebounced";
import { toggleChoice, whyBlocked, type Accept, type Blocked, type DriveChoice } from "./choosing";

// The team library: search, folders, the pictures and what stands in their place, with choosing. The Media library screen and
// New post's picker both use it. It throws when the folder list cannot be read, so the caller puts it inside a ScreenBoundary.

type LibraryBrowserProps = {
  /** Words the empty and failed states for someone who can act on them. */
  admin: boolean;
  /** Which kinds of file may be chosen. The others are shown, with the reason. */
  accept: Accept;
  /** How many files may be chosen. At 1, choosing another takes the first one's place. */
  max: number;
  chosen: readonly DriveChoice[];
  onChange: (chosen: DriveChoice[]) => void;
  /** A tap on a file that may not be chosen. */
  onBlocked?: () => void;
};

const PAGE_SIZE = 40;
const WIDE = "(min-width: 861px)";
const driveFileUrl = (driveFileId: string) => `https://drive.google.com/file/d/${encodeURIComponent(driveFileId)}/view`;

function watchWidth(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
/** Whether the screen has its wide layout, at the same width as the styles. */
export const useWide = () => useSyncExternalStore(watchWidth, () => window.matchMedia(WIDE).matches);
const columnsNow = () => (window.matchMedia(WIDE).matches ? 4 : 2);

const blockedWords = (blocked: Blocked, max: number) => {
  switch (blocked) {
    case "photosOnly": return copy.photosOnly;
    case "videosOnly": return copy.videosOnly;
    case "pngOnly": return copy.pngOnly;
    case "full": return copy.full(max);
    default: return assertNever(blocked);
  }
};

type Choosing = Pick<LibraryBrowserProps, "accept" | "max" | "chosen" | "onChange" | "onBlocked">;

/** One photo or video. The tile chooses it; the small link beside its name opens the file in Drive. */
function Tile({ file, choosing: { accept, max, chosen, onChange, onBlocked } }: { file: LibraryFile; choosing: Choosing }) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const { thumbnail } = file;
  const video = file.kind === "video";
  const Icon = video ? Film : ImageIcon;
  const on = chosen.some(item => item.driveFileId === file.driveFileId);
  const blocked = whyBlocked(file, chosen, accept, max);
  return (
    <div role="listitem" className={on ? "mtile mtile-on" : "mtile"}>
      <button type="button" className="mtile-pick" aria-pressed={on} aria-disabled={blocked ? true : undefined} onClick={() => { if (blocked) onBlocked?.(); else onChange(toggleChoice(chosen, file, accept, max)); }}>
        <span className="mtile-pic" style={{ aspectRatio: 1 / tileShape(thumbnail) }}>
          {thumbnail && thumbnail.url !== brokenUrl
            ? <img src={thumbnail.url} alt="" width={thumbnail.width} height={thumbnail.height} loading="lazy" decoding="async" onError={() => setBrokenUrl(thumbnail.url)} />
            : <Icon className="mtile-none" aria-hidden="true" strokeWidth={1.5} />}
          {video ? (
            <span className="vdur">
              <Play aria-hidden="true" fill="currentColor" />
              {file.durationMs === null ? copy.video : <><span className="sr">{copy.video} </span>{lengthInWords(file.durationMs)}</>}
            </span>
          ) : null}
          {on ? <span className="mcheck" aria-hidden="true"><Check strokeWidth={3} /></span> : null}
        </span>
        <span className="mtile-b">
          <strong title={file.name}>{file.name}</strong>
          <span><span className="mtile-size">{sizeInWords(file.bytes)}</span>{file.folder ? ` · ${file.folder}` : ""}</span>
          {blocked ? <span className="mtile-why">{blockedWords(blocked, max)}</span> : null}
        </span>
      </button>
      <a className="mtile-open" href={driveFileUrl(file.driveFileId)} target="_blank" rel="noopener noreferrer" aria-label={copy.openFile(file.name)} title={copy.openFile(file.name)}><ExternalLink aria-hidden="true" strokeWidth={1.75} /></a>
    </div>
  );
}

type Shown = { files: LibraryFile[]; key: string; filtered: boolean; complete: boolean };

/** The files in level columns. Each keeps the column it was first put in, so showing more never moves one already on screen. */
function Tiles({ files, viewKey, columns, busy, grid, choosing }: { files: LibraryFile[]; viewKey: string; columns: number; busy: boolean; grid: Ref<HTMLDivElement>; choosing: Choosing }) {
  const key = `${columns} ${viewKey}`;
  const [placed, setPlaced] = useState<{ key: string; at: ReadonlyMap<string, number> }>({ key: "", at: new Map() });
  const at = placeTiles(files, columns, placed.key === key ? placed.at : new Map());
  if (placed.key !== key || placed.at !== at) setPlaced({ key, at });
  return (
    <div ref={grid} tabIndex={-1} className={busy ? "lib-grid lib-stale" : "lib-grid"} role="list" aria-label={copy.listLabel} aria-busy={busy} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {Array.from({ length: columns }, (_, column) => (
        <div key={column} className="lib-col" role="presentation">
          {files.filter(file => at.get(file.driveFileId) === column).map(file => <Tile key={file.driveFileId} file={file} choosing={choosing} />)}
        </div>
      ))}
    </div>
  );
}

/** What stands where the files would be when there are none to show, in words with a next step. */
function stateWords(view: Exclude<LibraryView, "loading" | "files">, admin: boolean, notice: LibraryNotice): { title: string; note?: string } {
  switch (view) {
    case "off": return { title: copy.offTitle, note: admin ? copy.offNoteAdmin : copy.offNote };
    case "folderUnavailable": return { title: copy.folderTitle, note: admin ? copy.folderNoteAdmin : copy.folderNote };
    case "reading": return { title: copy.readingTitle, note: copy.readingNote };
    case "readFailed": return { title: copy.readFailedTitle, note: admin ? copy.readFailedNoteAdmin : copy.readFailedNote };
    case "notRead": return { title: copy.notReadTitle, note: copy.notReadNote };
    case "noMatches": return { title: copy.noMatches, note: copy.noMatchesNote };
    // No promise that files arrive by themselves under a line that says the last update did not finish.
    case "empty": return { title: empty.media, note: notice === "updateFailed" ? undefined : copy.emptyNote };
    default: return assertNever(view);
  }
}

type Folders = { status: "loading" } | { status: "ready"; list: LibraryFolder[] } | { status: "failed"; error: unknown };

/**
 * The folders for the filter. Not a live query: the list is costly to read and an update changes the files under it again and again.
 * It is read when the screen opens, and once more each time an update has ended.
 */
function useFolders(status: LibraryStatus | undefined): LibraryFolder[] | undefined {
  const convex = useConvex();
  const [stamp, setStamp] = useState<string | null>(null);
  const [folders, setFolders] = useState<Folders>({ status: "loading" });
  if (status !== undefined) {
    const updating = status.state !== "off" && status.updating;
    const next = status.state === "ready" ? String(status.updatedAt) : status.state;
    if (next !== stamp && (stamp === null || !updating)) setStamp(next);
  }
  useEffect(() => {
    if (stamp === null) return;
    let stale = false;
    convex.query(api.media.library.folders, {}).then(
      list => { if (!stale) setFolders({ status: "ready", list }); },
      (error: unknown) => { if (!stale) setFolders({ status: "failed", error }); },
    );
    return () => { stale = true; };
  }, [convex, stamp]);
  // Thrown while rendering, so the screen's own boundary shows the failure with Try again, as for a live query.
  if (folders.status === "failed") throw folders.error;
  return folders.status === "ready" ? folders.list : undefined;
}

export function LibraryBrowser({ admin, accept, max, chosen, onChange, onBlocked }: LibraryBrowserProps) {
  const columns = useSyncExternalStore(watchWidth, columnsNow);
  const [text, setText] = useState("");
  const [folderId, setFolderId] = useState<string | null>(null);
  const allChip = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const askedForMore = useRef(false);

  // Clearing the box takes effect at once; typing waits for a pause.
  const settled = useDebounced(text.trim(), 250);
  const query = text.trim() ? settled : "";
  const scope = folderId === null ? {} : { folderId };
  const browse = usePaginatedQuery(api.media.library.browseIndex, query ? "skip" : scope, { initialNumItems: PAGE_SIZE });
  const search = usePaginatedQuery(api.media.library.searchIndex, query ? { text: query, ...scope } : "skip", { initialNumItems: PAGE_SIZE });
  const page = query ? search : browse;
  const status = useQuery(api.media.library.indexStatus, {});
  const folders = useFolders(status);
  // A chosen folder that a newly read list no longer has (moved, emptied or removed) is let go.
  if (folderId !== null && folders !== undefined && !folders.some(folder => folder.folderId === folderId)) setFolderId(null);

  const current: Shown | undefined = page.status === "LoadingFirstPage" ? undefined
    : { files: page.results, key: JSON.stringify([query, folderId]), filtered: query !== "" || folderId !== null, complete: page.status === "Exhausted" };
  // While a new search or folder loads, pictures already on screen stay, dimmed. An empty answer does not stay: it would read as the new one.
  const last = useRef<Shown | undefined>(undefined);
  useEffect(() => { if (current !== undefined) last.current = current; });
  const shown = current ?? (last.current?.files.length ? last.current : undefined);
  const refreshing = current === undefined && shown !== undefined;

  const filtered = shown?.filtered ?? false;
  const view = libraryView({ status, count: shown?.files.length, complete: shown?.complete ?? false, filtered });
  const notice = view === "files" || view === "empty" || view === "noMatches" ? libraryNotice(status) : null;
  const controls = view === "loading" || view === "files" || view === "noMatches" || filtered || text !== "";

  // Focus goes to a chip, not the search box, so a phone does not open its keyboard.
  function showAll() {
    setText("");
    setFolderId(null);
    allChip.current?.focus();
  }

  useEffect(() => {
    if (page.status === "LoadingMore" || !askedForMore.current) return;
    askedForMore.current = false;
    // With the last page the button is gone, and keyboard focus with it: the list takes it, without scrolling.
    if (page.status === "Exhausted" && document.activeElement === document.body) grid.current?.focus({ preventScroll: true });
  }, [page.status]);

  let results: ReactNode;
  let announced = "";
  if (view === "loading") results = <TilesSkeleton columns={columns} />;
  else if (view === "files" && shown) {
    results = <Tiles files={shown.files} viewKey={shown.key} columns={columns} busy={refreshing} grid={grid} choosing={{ accept, max, chosen, onChange, onBlocked }} />;
    // While the folder is read for the first time the count climbs all the time, so the reading is announced, once.
    announced = notice === "stillReading" ? copy.readingTitle : copy.shown(shown.files.length);
  } else if (view !== "files") {
    const words = stateWords(view, admin, notice);
    announced = words.title;
    results = (
      <EmptyState title={words.title} note={words.note}>
        {view === "noMatches" ? <button type="button" className="btn" onClick={showAll}>{copy.showAll}</button> : null}
      </EmptyState>
    );
  }

  const chip = (id: string | null, label: string) => (
    <button key={id ?? ""} ref={id === null ? allChip : undefined} type="button" className="fchip" aria-pressed={folderId === id} onClick={() => setFolderId(id)} onFocus={event => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}>{label}</button>
  );

  return (
    <div className={controls ? "lib-layout" : undefined}>
      {controls ? (
        <div className="lib-side">
          <p className="lbl" id="lib-folders">{copy.folders}</p>
          <div className="fchips lib-folders" role="group" aria-labelledby="lib-folders">
            {chip(null, copy.allMedia)}
            {folderLabels(folders ?? []).map(folder => chip(folder.folderId, folder.label))}
          </div>
        </div>
      ) : null}
      <div className="lib-main">
        {controls ? <input className="inp lib-search" type="search" name="media-q" aria-label={copy.searchLabel} placeholder={copy.searchPlaceholder} autoComplete="off" maxLength={100} value={text} onChange={event => setText(event.target.value)} /> : null}
        {notice ? <p className="lib-note"><Clock aria-hidden="true" strokeWidth={1.75} />{notice === "stillReading" ? copy.stillReading : admin ? copy.updateFailedAdmin : copy.updateFailed}</p> : null}
        <p className="sr" role="status">{refreshing ? "" : announced}</p>
        {results}
        {view === "files" && !refreshing && (page.status === "CanLoadMore" || page.status === "LoadingMore") ? (
          <div className="more"><button type="button" className="btn" aria-disabled={page.status === "LoadingMore"} onClick={() => { if (page.status === "CanLoadMore") { askedForMore.current = true; page.loadMore(PAGE_SIZE); } }}>{copy.showMore}</button></div>
        ) : null}
      </div>
    </div>
  );
}
