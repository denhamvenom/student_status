import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useOutletContext } from "react-router";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { Clock, ExternalLink, Film, Image as ImageIcon, Play } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { assertNever } from "../access";
import type { Member } from "../accessRefusal";
import { EmptyState } from "../components";
import { empty, mediaLibrary as copy } from "../copy";
import { agoInWords, folderLabels, lengthInWords, libraryNotice, libraryView, placeTiles, sizeInWords, tileShape, type LibraryFile, type LibraryFolder, type LibraryNotice, type LibraryStatus, type LibraryView } from "../mediaLibrary";
import { ScreenBoundary } from "../ScreenBoundary";
import { TilesSkeleton } from "../Skeleton";
import { useDebounced } from "../useDebounced";
import { userFacingMessage } from "../userFacingMessage";

const DRIVE_URL = "https://drive.google.com/drive/shared-drives";
const PAGE_SIZE = 40;
const WIDE = "(min-width: 861px)";

function watchWidth(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const columnsNow = () => (window.matchMedia(WIDE).matches ? 4 : 2);

/** The clock, moved on often enough that "10 min ago" stays true while the page is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function DriveLine({ updatedAt }: { updatedAt: number | undefined }) {
  const now = useNow();
  return <p className="muted lib-when">{updatedAt === undefined ? copy.drive : `${copy.drive} · ${agoInWords(updatedAt, now)}`}</p>;
}

type Check = { status: "idle" } | { status: "asking" } | { status: "refused"; message: string; updatedAt: number | undefined };

/** The line about the Drive folder, the way to it, and for an Admin the way to read it again now. */
function TopLine({ status, admin }: { status: LibraryStatus | undefined; admin: boolean }) {
  const refresh = useMutation(api.media.library.refreshIndex);
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const updatedAt = status?.state === "ready" ? status.updatedAt : undefined;
  const offered = admin && status !== undefined && status.state !== "off";
  const busy = check.status === "asking" || (status !== undefined && status.state !== "off" && status.updating);

  async function checkNow() {
    if (busy) return;
    setCheck({ status: "asking" });
    try {
      await refresh({});
      setCheck({ status: "idle" });
    } catch (error) {
      setCheck({ status: "refused", message: userFacingMessage(error, copy.checkFailed), updatedAt });
    }
  }

  return (
    <div className="lib-top">
      <div className="row sb">
        <DriveLine updatedAt={updatedAt} />
        <div className="row">
          {offered ? <button type="button" className="btn" aria-disabled={busy} aria-describedby={busy ? "lib-busy" : undefined} onClick={() => { void checkNow(); }}>{copy.checkNow}</button> : null}
          <a className="btn" href={DRIVE_URL} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" strokeWidth={1.75} />{copy.openDrive}<span className="sr">{copy.newTab}</span></a>
        </div>
      </div>
      {offered ? <p id="lib-busy" className="lib-reason" role="status">{busy ? copy.updating : ""}</p> : null}
      {/* A refusal is about the library as it was: once it has been updated since, the sentence is dropped. */}
      {check.status === "refused" && check.updatedAt === updatedAt ? <p className="form-error lib-refused" role="alert">{check.message}</p> : null}
    </div>
  );
}

/** One photo or video. It is not a button: nothing can be chosen here. */
function Tile({ file }: { file: LibraryFile }) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const { thumbnail } = file;
  const video = file.kind === "video";
  const Icon = video ? Film : ImageIcon;
  return (
    <div role="listitem" className="mtile">
      <div className="mtile-pic" style={{ aspectRatio: 1 / tileShape(thumbnail) }}>
        {thumbnail && thumbnail.url !== brokenUrl
          ? <img src={thumbnail.url} alt="" width={thumbnail.width} height={thumbnail.height} loading="lazy" decoding="async" onError={() => setBrokenUrl(thumbnail.url)} />
          : <Icon className="mtile-none" aria-hidden="true" strokeWidth={1.5} />}
        {video ? (
          <span className="vdur">
            <Play aria-hidden="true" fill="currentColor" />
            {file.durationMs === null ? copy.video : <><span className="sr">{copy.video} </span>{lengthInWords(file.durationMs)}</>}
          </span>
        ) : null}
      </div>
      <div className="mtile-b">
        <strong>{file.name}</strong>
        <span><span className="mtile-size">{sizeInWords(file.bytes)}</span>{file.folder ? ` · ${file.folder}` : ""}</span>
      </div>
    </div>
  );
}

type Shown = { files: LibraryFile[]; key: string; filtered: boolean; complete: boolean };

/** The files in level columns. Each keeps the column it was first put in, so showing more never moves one already on screen. */
function Tiles({ files, viewKey, columns, busy, grid }: { files: LibraryFile[]; viewKey: string; columns: number; busy: boolean; grid: Ref<HTMLDivElement> }) {
  const key = `${columns} ${viewKey}`;
  const [placed, setPlaced] = useState<{ key: string; at: ReadonlyMap<string, number> }>({ key: "", at: new Map() });
  const at = placeTiles(files, columns, placed.key === key ? placed.at : new Map());
  if (placed.key !== key || placed.at !== at) setPlaced({ key, at });
  return (
    <div ref={grid} tabIndex={-1} className={busy ? "lib-grid lib-stale" : "lib-grid"} role="list" aria-label={copy.listLabel} aria-busy={busy} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {Array.from({ length: columns }, (_, column) => (
        <div key={column} className="lib-col" role="presentation">
          {files.filter(file => at.get(file.driveFileId) === column).map(file => <Tile key={file.driveFileId} file={file} />)}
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

function LibraryScreen() {
  const member = useOutletContext<Member>();
  const admin = member.role === "admin";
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
    results = <Tiles files={shown.files} viewKey={shown.key} columns={columns} busy={refreshing} grid={grid} />;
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
    <>
      <TopLine status={status} admin={admin} />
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
    </>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><LibraryScreen /></ScreenBoundary>;
}
