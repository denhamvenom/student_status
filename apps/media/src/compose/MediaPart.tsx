import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowLeft, ArrowRight, Film, GripVertical, Image as ImageIcon, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import { useStore } from "zustand";
import { chicagoMidnight } from "../../../../shared/chicago-time";
import { pictureTargetFor } from "../../../../convex/lib/mediaPost";
import type { PostType } from "../../../../convex/lib/mediaValidators";
import { dialogs } from "../copy";
import { Dialog } from "../Dialog";
import type { DriveChoice } from "../library/choosing";
import { LibraryBrowser } from "../library/LibraryBrowser";
import { centralWords } from "../myPosts";
import { lengthInWords } from "../mediaLibrary";
import { ScreenBoundary } from "../ScreenBoundary";
import type { useToasts } from "../Toasts";
import { useNow } from "../useNow";
import { compose as copy } from "./copy";
import { takeIn } from "./arriving";
import { coverOf, coverTimes, dayCountOf, stageOf, stillAdding, wasCropped, type PostFile } from "./files";
import { AddFromPhone, PHONE_TYPES, PHONE_VIDEO_TYPES, PickButton } from "./PhoneButtons";
import { needsThisPage, offlineWords, percentOf, progressWords } from "./phoneFiles";
import { removeTile } from "./removing";
import { PhoneUnfinished, type UploadProblems } from "./PhoneUnfinished";
import { maxFiles, plannedOf, type Words } from "./post";
import type { Removal, Session } from "./session";
import { useVideo, type VideoAddresses } from "./video";

// The photos and videos of the post: adding them from the team library, where each one is, their order, and a Reel's cover.

const nameOf = (file: PostFile) => file.name || copy.file.unnamed;

function AddDialog({ type, room, onAdd, onClose }: { type: PostType; room: number; onAdd: (chosen: DriveChoice[]) => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<DriveChoice[]>([]);
  return (
    <Dialog title={copy.addTitle} onClose={onClose}>
      {({ close }) => (
        <div className="np-pick">
          <ScreenBoundary message={copy.libraryFailed}>
            <LibraryBrowser admin={false} accept={type === "reel" ? "videos" : "both"} max={room} chosen={chosen} onChange={setChosen} />
          </ScreenBoundary>
          <div className="np-pick-bar">
            {chosen.length === 0 ? <span id="np-pick-why" className="np-why">{copy.addWaits[type]}</span> : null}
            <button type="button" className="btn" onClick={close}>{dialogs.cancel}</button>
            <button type="button" className="btn primary" aria-disabled={chosen.length === 0} aria-describedby={chosen.length === 0 ? "np-pick-why" : undefined} onClick={() => { if (chosen.length > 0) { onAdd(chosen); close(); } }}>{copy.addChosen(chosen.length)}</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Asked before a removal that ends an upload on the server, which nothing brings back. */
export function RemoveQuestion({ onRemove, onClose }: { onRemove: () => void; onClose: () => void }) {
  const words = copy.phone.removeQuestion;
  return (
    <Dialog title={words.title} onClose={onClose}>
      {({ close }) => (
        <>
          <p className="muted">{words.note}</p>
          <div className="row">
            <button type="button" className="btn" data-autofocus onClick={close}>{words.keep}</button>
            <button type="button" className="btn quiet-danger" onClick={() => { close(); onRemove(); }}>{copy.file.remove}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** The "…" menu, over the tile's own picture, so the strip that scrolls sideways never cuts it off. */
function TileMenu({ name, first, last, onMove, onRemove }: { name: string; first: boolean; last: boolean; onMove: (by: -1 | 1) => void; onRemove: () => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => { if (menu.current) menu.current.open = false; };
  useEffect(() => {
    const away = (event: Event) => { if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false; };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);
  const pick = (run: () => void) => () => { close(); menu.current?.querySelector("summary")?.focus(); run(); };
  return (
    <details ref={menu} className="np-tile-menu" onKeyDown={event => { if (event.key === "Escape" && menu.current?.open) { close(); menu.current.querySelector("summary")?.focus(); event.stopPropagation(); } }}>
      <summary aria-label={copy.file.more(name)} title={copy.file.more(name)}><MoreHorizontal aria-hidden="true" strokeWidth={2} /></summary>
      <div className="np-tile-pop card">
        {first ? null : <button type="button" onClick={pick(() => onMove(-1))}><ArrowLeft aria-hidden="true" strokeWidth={1.75} />{copy.file.moveLeft}</button>}
        {last ? null : <button type="button" onClick={pick(() => onMove(1))}><ArrowRight aria-hidden="true" strokeWidth={1.75} />{copy.file.moveRight}</button>}
        <button type="button" onClick={onRemove}><Trash2 aria-hidden="true" strokeWidth={1.75} />{copy.file.remove}</button>
      </div>
    </details>
  );
}

function TilePicture({ file, type }: { file: PostFile; type: PostType }) {
  const [broken, setBroken] = useState<string | null>(null);
  const picture = file.pictures[pictureTargetFor(type)];
  const Icon = file.kind === "video" ? Film : ImageIcon;
  if (picture && picture.url !== broken) return <img src={picture.url} alt="" draggable={false} onError={() => setBroken(picture.url)} />;
  return (
    <>
      <Icon className="np-tile-icon" aria-hidden="true" strokeWidth={1.5} />
      {file.kind === "video" && file.asset?.durationMs ? <span className="vdur">{lengthInWords(file.asset.durationMs)}</span> : null}
    </>
  );
}

/** The day a graphic counts its days from. On another day than the post goes out, its count is wrong: that is said, but it holds nothing up. */
function DayCount({ file, words }: { file: PostFile; words: Words }) {
  const now = useNow();
  const count = dayCountOf(file.asset?.countsFrom ?? null, plannedOf(words), words.date);
  if (!count) return null;
  const day = centralWords(chicagoMidnight(count.day), now).date;
  return <span className={count.off ? "np-tile-why" : "np-tile-state"} role="status">{count.off ? copy.file.dayCountOff(day) : copy.file.dayCount(day)}</span>;
}

type Drag = { key: string; over: number };

type StripProps = { files: readonly PostFile[]; type: PostType; session: Session; problems: UploadProblems; onRemove: (file: PostFile) => void; onRetry: (file: PostFile) => void; onResume: (file: PostFile, video: File) => void };

function Strip({ files, type, session, problems, onRemove, onRetry, onResume }: StripProps) {
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [said, setSaid] = useState("");
  /** The handle to give the focus back to: moving a tile takes it away. */
  const refocus = useRef<string | null>(null);
  const many = files.length > 1;
  const words = useStore(session.store, state => state.words);
  const online = useStore(session.store, state => state.online);
  const busy = stillAdding(files, type);
  /** The files chosen on this screen that are on their way, so that their arrival is said once. */
  const coming = useRef(new Set<string>());
  const [added, setAdded] = useState("");

  useEffect(() => {
    for (const file of files) if ((file.upload || file.driveFileId) && stageOf(file, type).at === "adding") coming.current.add(file.key);
    if (stillAdding(files, type)) { setAdded(""); return; }
    const count = files.filter(file => coming.current.has(file.key) && stageOf(file, type).at === "ready").length;
    coming.current.clear();
    if (count > 0) setAdded(copy.filesAdded(count));
  }, [files, type]);

  useEffect(() => {
    if (!refocus.current) return;
    list.current?.querySelector<HTMLElement>(`[data-key="${refocus.current}"] .np-grip`)?.focus();
    refocus.current = null;
  }, [files]);

  function move(file: PostFile, to: number) {
    const target = Math.min(Math.max(to, 0), files.length - 1);
    if (files.indexOf(file) === target) return;
    session.moveFile(file.key, target);
    setSaid(copy.file.moved(nameOf(file), target + 1, files.length));
  }

  function onKey(event: KeyboardEvent, file: PostFile, at: number) {
    const by = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : 0;
    if (by === 0) return;
    event.preventDefault();
    refocus.current = file.key;
    move(file, at + by);
  }

  /** The place of the tile nearest to the pointer. */
  function placeAt(x: number, y: number): number {
    const distances = [...(list.current?.children ?? [])].map(tile => { const { left, right, top, bottom } = tile.getBoundingClientRect(); return Math.hypot((left + right) / 2 - x, (top + bottom) / 2 - y); });
    return distances.indexOf(Math.min(...distances));
  }
  function onPointerMove(event: PointerEvent) {
    if (!drag) return;
    const strip = list.current;
    if (strip) {
      // Near an end of the strip, it comes along.
      const { left, right } = strip.getBoundingClientRect();
      if (event.clientX < left + 40) strip.scrollLeft -= 12;
      else if (event.clientX > right - 40) strip.scrollLeft += 12;
    }
    const over = placeAt(event.clientX, event.clientY);
    if (over !== drag.over) setDrag({ ...drag, over });
  }

  const from = drag ? files.findIndex(file => file.key === drag.key) : -1;
  const mark = (at: number) => (!drag || at !== drag.over || at === from ? "" : at < from ? " np-drop-before" : " np-drop-after");
  return (
    <>
      <ul ref={list} className="np-tiles" aria-label={copy.mediaList}>
        {files.map((file, at) => {
          const stage = stageOf(file, type), name = nameOf(file), progress = progressWords(file, online);
          const state = progress ?? (stage.at === "adding" ? copy.file.adding : stage.at === "preparing" ? copy.file.preparing : wasCropped(file.asset, file.pictures[pictureTargetFor(type)]) ? copy.file.cropped : "");
          const percent = percentOf(file);
          // A screen reader can ask how far a file is, and is not told each step.
          const bar = stage.at === "adding" || stage.at === "preparing"
            ? { role: "progressbar", "aria-label": name, "aria-valuetext": state, ...(percent === null ? {} : { "aria-valuenow": percent, "aria-valuemin": 0, "aria-valuemax": 100 }) }
            : {};
          const fromPhone = file.upload !== null || file.cutOff !== null || file.asset?.source === "upload";
          const problem = file.cutOff?.sessionId ? problems[file.cutOff.sessionId] : undefined;
          return (
            <li key={file.key} data-key={file.key} className={`np-tile${stage.at === "failed" ? " np-tile-failed" : ""}${drag?.key === file.key ? " np-dragging" : ""}${mark(at)}`}>
              <div className="np-tile-pic">
                <TilePicture file={file} type={type} />
                {/* Only where how far it is can be told. Everywhere else the words under the tile say what is happening. */}
                {percent === null ? null : <span className="np-progress" aria-hidden="true" style={{ width: `${percent}%` }} />}
              </div>
              <div className="np-tile-tools">
                {many ? (
                  <button
                    type="button" className="np-grip" aria-label={copy.file.reorder(name, at + 1, files.length)} title={name} onKeyDown={event => onKey(event, file, at)}
                    onPointerDown={event => { if (event.button === 0) { event.currentTarget.setPointerCapture(event.pointerId); setDrag({ key: file.key, over: at }); } }}
                    onPointerMove={onPointerMove} onPointerCancel={() => setDrag(null)}
                    onPointerUp={() => { if (drag) move(file, drag.over); setDrag(null); }}
                  ><GripVertical aria-hidden="true" strokeWidth={1.75} /></button>
                ) : null}
                {many
                  ? <TileMenu name={name} first={at === 0} last={at === files.length - 1} onMove={by => move(file, at + by)} onRemove={() => onRemove(file)} />
                  : <><span className="np-tile-name">{name}</span><button type="button" className="np-tile-remove" aria-label={copy.file.removeNamed(name)} title={copy.file.removeNamed(name)} onClick={() => onRemove(file)}><Trash2 aria-hidden="true" strokeWidth={1.75} /></button></>}
              </div>
              {many ? <span className="np-tile-name">{name}</span> : null}
              <DayCount file={file} words={words} />
              {stage.at === "failed" ? (
                <>
                  <span className="np-tile-why">{stage.message}</span>
                  <span className="np-tile-fix">
                    {file.cutOff?.canResume
                      ? <PickButton accept={PHONE_VIDEO_TYPES} multiple={false} className="btn sm" label={copy.phone.chooseVideoFor(name)} onFiles={([video]) => onResume(file, video)}>{copy.phone.chooseVideo}</PickButton>
                      : stage.again
                      ? <button type="button" className="btn sm" aria-label={copy.file.tryAgainNamed(name)} onClick={() => onRetry(file)}>{copy.file.tryAgain}</button>
                      : <button type="button" className="btn sm" aria-label={copy.file.removeNamed(name)} onClick={() => onRemove(file)}>{copy.file.remove}</button>}
                  </span>
                </>
              ) : (
                <span className="np-tile-state" {...bar}>{state}</span>
              )}
              {/* Both stay here and only their words change. A tile reads out what went wrong; how far it has got is only shown. */}
              <span className={problem ? "np-tile-why" : "sr"} role="status">{problem ?? ""}</span>
              <span className="sr" role="status">{fromPhone && stage.at === "failed" ? copy.phone.said(name, stage.message) : ""}</span>
            </li>
          );
        })}
      </ul>
      <p className="sr" role="status">{said}</p>
      {/* The progress of all files in one line, so each step is not read out by itself. */}
      <p className="sr" role="status">{!busy ? added : (online ? null : offlineWords(files)) ?? (files.some(needsThisPage) ? copy.phone.keepOpen : copy.block.adding)}</p>
    </>
  );
}

/** Three frames of the video itself, played by the browser and stopped there. Nothing reads their pixels. */
function CoverPicker({ file, videos, onPick }: { file: PostFile; videos: VideoAddresses; onPick: (at: number) => void }) {
  const [measured, setMeasured] = useState<number | null>(null);
  const video = useVideo(videos, file.assetId!);
  const duration = file.asset?.durationMs ?? measured;
  const chosen = coverOf(file);
  if (video.status === "failed") return <div className="np-quiet np-cover-off"><span>{copy.videoOff}</span><button type="button" className="btn sm" onClick={video.tryAgain}>{copy.file.tryAgain}</button></div>;
  return (
    <div className="np-cover" role="group" aria-labelledby="np-cover-label">
      <span id="np-cover-label" className="lbl">{copy.cover}</span>
      <div className="np-frames">
        {(duration ? coverTimes(duration) : [0]).map((at, place) => (
          <button key={place} type="button" className="np-frame" aria-pressed={chosen === at} aria-label={copy.coverChoice(place + 1, lengthInWords(at))} aria-disabled={!duration} onClick={() => { if (duration) onPick(at); }}>
            {video.status === "ready" ? (
              // The time in the address makes a phone show that frame before anything is played.
              <video
                src={`${video.url}#t=${(at / 1000).toFixed(2)}`} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" onError={video.onError}
                onLoadedMetadata={event => { const { duration: seconds } = event.currentTarget; if (Number.isFinite(seconds)) setMeasured(Math.floor(seconds * 1000)); }}
              />
            ) : null}
            <span className="vdur">{lengthInWords(at)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

type Say = ReturnType<typeof useToasts>["show"];
type Props = { files: readonly PostFile[]; type: PostType; session: Session; videos: VideoAddresses; say: Say };

export function MediaPart({ files, type, session, videos, say }: Props) {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  /** A new object for every press of Make a graphic, once what is written is saved. */
  const [toGraphic, setToGraphic] = useState<object | null>(null);
  const gone = useRef<object | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLElement>(null);
  /** What went wrong with an unfinished video, by session. */
  const [problems, setProblems] = useState<UploadProblems>({});
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set<string>());
  /** A removal waiting for its answer. */
  const [asking, setAsking] = useState<{ remove: () => void } | null>(null);
  /** Where the focus goes once the screen has changed: a tile, or without a key to Add. */
  const [focusOn, setFocusOn] = useState<{ key?: string } | null>(null);
  const single = maxFiles(type) === 1;
  const room = maxFiles(type) - (single ? 0 : files.length);
  const reel = type === "reel" ? files.at(0) : undefined;

  function addWith(run: () => number) {
    const first = takeIn(session, run, say);
    // A Post that has just filled up loses its Add buttons, and the focus with them.
    if (first && !single && session.store.getState().files.length >= maxFiles(type)) setFocusOn({ key: first.key });
  }
  const add = (chosen: DriveChoice[]) => addWith(() => session.addDrive(chosen));
  const addFromPhone = (chosen: File[]) => addWith(() => session.addPhone(chosen));
  /** For when the button that was pressed goes away: the focus goes to its tile, or to Add. */
  function keepFocus(key?: string) {
    const tile = key === undefined ? null : section.current?.querySelector<HTMLElement>(`[data-key="${key}"] :is(.np-grip, .np-tile-remove)`);
    (tile ?? addButton.current ?? section.current?.querySelector<HTMLElement>("button"))?.focus();
  }
  const note = (sessionId: string, problem: string | null) => setProblems(all => ({ ...all, [sessionId]: problem ?? "" }));
  useEffect(() => { if (focusOn) keepFocus(focusOn.key); }, [focusOn]);
  async function resume(sessionId: string, assetId: NonNullable<PostFile["assetId"]>, video: File) {
    note(sessionId, null);
    const problem = await session.resumeUpload(sessionId, assetId, video);
    note(sessionId, problem);
    if (problem) {
      // An upload that has run out has no row left to say it on.
      if (!session.phone?.getSnapshot().unfinished.some(row => row.sessionId === sessionId)) say(problem, "error");
      return;
    }
    const tile = session.store.getState().files.find(file => file.assetId === assetId);
    if (tile) setFocusOn({ key: tile.key });
  }
  async function discard(sessionId: string) {
    note(sessionId, null);
    setRemoving(all => new Set([...all, sessionId]));
    const problem = await session.discard(sessionId);
    setRemoving(all => new Set([...all].filter(id => id !== sessionId)));
    note(sessionId, problem);
    if (!problem) keepFocus();
  }
  /** At the press of Choose video, before the picker: a full post says so on the row. */
  function mayChoose(sessionId: string, assetId: NonNullable<PostFile["assetId"]>): boolean {
    const full = session.noRoom(assetId);
    note(sessionId, full);
    return full === null;
  }
  function retry(file: PostFile) {
    session.retryFile(file.key);
    if (file.upload) keepFocus(file.key);
  }
  function offerUndo(removal: Removal) {
    say(copy.file.removed(nameOf(removal.file)), "ok", {
      label: dialogs.undo,
      run() {
        const { back, madeRoom } = removal.undo();
        // While the post is being sent nothing changes, so the way back stays.
        if (!back) offerUndo(removal);
        else if (madeRoom) offerUndo(madeRoom);
      },
    });
  }
  function remove(file: PostFile) {
    removeTile(file, { session, offerUndo, say, ask: run => setAsking({ remove: run }), after: () => setFocusOn({}) });
  }
  /** The next worker's screen gives the graphic back to this post, so what is written goes there first. */
  async function makeGraphic() {
    await session.flush();
    setToGraphic({});
  }
  const { postId } = useStore(session.store);
  const [params] = useSearchParams();
  // A draft that was just made gets its address first, so Back returns to it and not to an empty post.
  const hasAddress = params.get("post") === postId;
  useEffect(() => {
    if (toGraphic === gone.current || !hasAddress) return;
    gone.current = toGraphic;
    void navigate(`/templates?tab=graphic${postId ? `&post=${postId}` : ""}`);
  }, [toGraphic, hasAddress, postId, navigate]);

  return (
    <section ref={section} id="np-media" className="np-part">
      <h2 className="np-head" tabIndex={-1}>{copy.media}</h2>
      {files.length > 0 ? (
        <Strip
          files={files} type={type} session={session} problems={problems} onRemove={remove} onRetry={retry}
          onResume={(file, video) => { if (file.cutOff?.sessionId && file.assetId) void resume(file.cutOff.sessionId, file.assetId, video); }}
        />
      ) : null}
      <div className="row">
        {room > 0 ? <button ref={addButton} type="button" className="btn" data-fix onClick={() => setAdding(true)}><Plus aria-hidden="true" strokeWidth={1.75} />{single && files.length > 0 ? copy.replace : copy.add}</button> : null}
        {room > 0 && session.phone ? <AddFromPhone accept={type === "reel" ? PHONE_VIDEO_TYPES : PHONE_TYPES} multiple={!single} says={single && files.length > 0 ? "replace" : "add"} onFiles={addFromPhone} /> : null}
        {type !== "reel" && room > 0 ? <button type="button" className="btn" onClick={() => { void makeGraphic(); }}>{copy.makeGraphic}</button> : null}
      </div>
      {session.phone ? (
        <PhoneUnfinished
          phone={session.phone} files={files} problems={problems} removing={removing} onRead={() => keepFocus()}
          mayChoose={row => mayChoose(row.sessionId, row.assetId)} onResume={(row, video) => { void resume(row.sessionId, row.assetId, video); }}
          onRemove={row => setAsking({ remove: () => { void discard(row.sessionId); } })}
        />
      ) : null}
      {reel?.kind === "video" && reel.assetId && stageOf(reel, type).at === "ready" ? <CoverPicker key={reel.key} file={reel} videos={videos} onPick={at => session.setCover(reel.key, at)} /> : null}
      {/* Below everything that is pressed, so nothing moves when it comes and goes. The status line above says it aloud. */}
      {files.some(needsThisPage) ? <p className="np-quiet">{copy.phone.keepOpen}</p> : null}
      {adding ? <AddDialog type={type} room={room} onAdd={add} onClose={() => setAdding(false)} /> : null}
      {asking ? <RemoveQuestion onRemove={asking.remove} onClose={() => setAsking(null)} /> : null}
    </section>
  );
}
