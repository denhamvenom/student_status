import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useConvex, useMutation, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft, Undo2 } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { useStore } from "zustand";
import { api } from "../../../../convex/_generated/api";
import type { FieldValues } from "../../../../convex/lib/mediaFill";
import { chicagoDateString } from "../../../../shared/chicago-time";
import type { StaffRole } from "../access";
import { compose } from "../compose/copy";
import { openCompose } from "../compose/incoming";
import { messageFor } from "../errors";
import { useWide } from "../library/LibraryBrowser";
import type { useToasts } from "../Toasts";
import { useNow } from "../useNow";
import { Artwork } from "./Artwork";
import { graphics as copy } from "./copy";
import { DetailsPanel } from "./DetailsPanel";
import { countsFrom, drawsNothing, eventGone, fitProblem, fixedInPost, gapOf, guessEvent, missingOn, usesPostingDate, valuesFor, type Details } from "./fill";
import type { ForPost } from "./forPost";
import { Layers } from "./Layers";
import { LeaveQuestion } from "./LeaveQuestion";
import { addLayer, changeLayer, hasVisible, isPicture, mayDesign, mayMove, moveLayer, pictureUses, relocked, removeLayer, type Work } from "./model";
import { createPictures } from "./pictures";
import { PicturePicker } from "./PicturePicker";
import { Properties } from "./Properties";
import { SaveNew } from "./SaveNew";
import { makeFailedWords, makeGraphic, pictureWork } from "./server";
import { createSession, type Source } from "./session";
import { tabAfter } from "./tabs";

type Panel = "layers" | "edit" | "details";
const PANELS: readonly Panel[] = ["layers", "edit", "details"];

/** `post` is the post as it is now: null for none, or one that can't take a graphic anymore; undefined while that can't be read. */
type Props = { source: Source; work: Work; unlocked: ReadonlySet<number>; role: StaffRole; post: ForPost | null | undefined; all: string; show: ReturnType<typeof useToasts>["show"]; onMade: (id: string) => void };

export function Editor({ source: from, work: start, unlocked: unlockedAtFirst, role, post: postNow, all, show, onMade }: Props) {
  const convex = useConvex();
  const navigate = useNavigate();
  const save = useMutation(api.media.graphicTemplates.save);
  const now = useNow();
  const wide = useWide();
  const reasonId = useId(), unchangedId = useId();
  const designs = mayDesign(role);
  // The event, sponsor and day as they were when the graphic was opened: a change to the post elsewhere does not move what is on the screen.
  const [post] = useState(postNow ?? null);
  /** What the post can take is always what it can take now. */
  const into = postNow === undefined ? post : postNow;
  const [{ session, work: server, pictures }] = useState(() => {
    const work = pictureWork(convex);
    return { session: createSession(from, start, post ? { event: post.event, sponsor: post.sponsor, ...(post.date ? { date: post.date } : {}) } : {}), work, pictures: createPictures(work) };
  });
  const { source, work, picked, past, selected: selectedId } = useStore(session.store);
  const { views } = useStore(pictures.store);
  const { layers, aspect } = work;
  const selected = layers.find(layer => layer.id === selectedId) ?? null;

  const [openedAt] = useState(() => Date.now());
  const [shownAtFirst] = useState(() => new Set(start.layers.filter(layer => !layer.hidden).map(layer => layer.id)));
  /** Layers without the template's lock, only because they are empty. */
  const unlocked = useRef(new Set(unlockedAtFirst));
  const here = useRef(false);
  const [chooser, setChooser] = useState<"event" | "sponsor" | null>(null);
  const [sheet, setSheet] = useState<{ panel: Panel; open: boolean }>({ panel: "layers", open: false });
  const [dialog, setDialog] = useState<"picture" | "save" | null>(null);
  const [making, setMaking] = useState<{ status: "idle" } | { status: "making" } | { status: "failed"; message: string }>({ status: "idle" });
  const [saving, setSaving] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const stage = useRef<HTMLDivElement>(null);
  const running = useRef<AbortController | null>(null);
  const busy = making.status === "making";

  useEffect(() => { pictures.start(); return () => pictures.stop(); }, [pictures]);
  useEffect(() => { pictures.want(pictureUses(layers)); }, [pictures, layers]);
  useEffect(() => { window.scrollTo(0, 0); here.current = true; return () => { here.current = false; running.current?.abort(); }; }, []);

  // For a guess, and to see when the event in use is canceled.
  const guesses = !post && guessEvent(layers, picked, [], openedAt) !== undefined;
  const asksEvents = guesses || Boolean(picked.event);
  const query = useMemo((): RequestForQueries => (asksEvents ? { events: { query: api.media.events.forMedia, args: { now: openedAt } } } : {}), [asksEvents, openedAt]);
  const answer = (useQueries(query) as { events?: FunctionReturnType<typeof api.media.events.forMedia> | Error }).events;
  const events = answer instanceof Error ? undefined : answer;
  useEffect(() => {
    if (!guesses || !events) return;
    const guess = guessEvent(layers, picked, events, Date.now());
    if (guess !== undefined) session.guess(guess);
  }, [guesses, events, layers, picked, session]);
  const details: Details = { event: picked.event ?? null, sponsor: picked.sponsor ?? null, date: picked.date ?? chicagoDateString(openedAt), plannedAt: post?.plannedAt ?? null };
  const away = details.event !== null && eventGone(details.event, events, openedAt);
  // The clock moves all the time, the words hardly ever: the same words are the same object, so nothing is drawn again.
  const valuesNow = JSON.stringify(valuesFor(details, now));
  const values = useMemo(() => JSON.parse(valuesNow) as FieldValues, [valuesNow]);
  const graphic = useMemo(() => ({ aspect, layers, values }), [aspect, layers, values]);

  const gone = (assetId: string) => views.get(assetId)?.status === "gone";
  const gaps = layers.flatMap(layer => { const gap = layer.hidden ? null : gapOf(layer, values, details, gone, away); return gap ? [{ layer, gap }] : []; });
  // Asked for in the order of the list, the top layer first.
  const first = gaps.at(-1);
  const fit = fitProblem(aspect, into);
  const reason = fit ?? first?.gap.words ?? (hasVisible(layers) ? null : copy.noneVisible);
  const missing = new Map(gaps.map(({ layer, gap }) => [layer.id, missingOn(layer, values) ?? gap.words]));
  const empty = new Map(gaps.flatMap(({ layer }) => (drawsNothing(layer, values) ? [[layer.id, missingOn(layer, values) ?? layer.name] as const] : [])));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof Element && event.target.closest("[contenteditable], textarea, dialog, input:not([type=range])");
      if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || typing || running.current) return;
      event.preventDefault();
      session.undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session]);

  // On a phone the open sheet covers half the screen: the drawing goes to the top of the other half.
  useEffect(() => { if (!wide && sheet.open) stage.current?.scrollIntoView({ block: "start" }); }, [wide, sheet.open]);

  function openPanel(panel: Panel) { setSheet({ panel, open: true }); }
  function choose(row: "event" | "sponsor" | "date") {
    openPanel("details");
    if (row !== "date") setChooser(row);
    // After the panel is there.
    window.setTimeout(() => { const button = document.getElementById(row === "date" ? "gt-date" : `np-${row}`); button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: "nearest" }); }, 0);
  }
  /** Goes to where the first thing is put right. */
  function fix() {
    if (fit && into && fixedInPost(into)) { void navigate(`/compose?post=${into.postId}`); return; }
    if (fit) { openPanel("details"); window.setTimeout(() => { const shape = document.querySelector<HTMLElement>(".gt-shapes button"); shape?.focus({ preventScroll: true }); shape?.scrollIntoView({ block: "nearest" }); }, 0); return; }
    if (!first) { openPanel("layers"); return; }
    session.select(first.layer.id);
    if (first.gap.fix === "event" || first.gap.fix === "sponsor" || first.gap.fix === "date") choose(first.gap.fix);
    else {
      openPanel("edit");
      window.setTimeout(() => (document.getElementById("gt-words") ?? document.querySelector<HTMLElement>("#gt-panel-edit .gt-add, #gt-panel-edit .gt-group .btn"))?.focus(), 0);
    }
  }

  async function use() {
    if (running.current) return;
    if (reason) { fix(); return; }
    const stop = running.current = new AbortController();
    setMaking({ status: "making" });
    try {
      const made = await makeGraphic(convex, server, graphic, source, countsFrom(layers, details.date, now), stop.signal);
      if (stop.signal.aborted) return;
      // Handed over: leaving for New post is not leaving without saving.
      const last = session.store.getState();
      session.saved(source, last.work, last.picked);
      openCompose(navigate, { graphic: made }, into?.postId);
    } catch (error) {
      if (stop.signal.aborted) return;
      running.current = null;
      setMaking({ status: "failed", message: makeFailedWords(server, error) });
    }
  }

  async function saveTemplate(name: string, team: Source["team"]) {
    const { work: sent, picked: sentPicked } = session.store.getState();
    const { templateId, versionId, revision } = await save({ ...(team ? { templateId: team.templateId, expectedRevision: team.revision } : {}), name, aspect: sent.aspect, layers: relocked(sent.layers, unlocked.current) });
    session.saved({ name: name.trim().replace(/\s+/g, " "), team: { templateId, versionId, revision } }, sent, sentPicked);
    show(copy.saved);
    return templateId;
  }
  const changed = work !== useStore(session.store, state => state.kept);
  async function saveOver() {
    if (saving.busy || !changed || !source.team) return;
    setSaving({ busy: true, message: null });
    try { await saveTemplate(source.name, source.team); setSaving({ busy: false, message: null }); } catch (error) { setSaving({ busy: false, message: messageFor(error, copy.saveFailed) }); }
  }

  const templateButtons = designs ? (
    <div className="gt-saves">
      <div className="row">
        {source.team ? <button type="button" className="btn" aria-disabled={saving.busy || !changed} aria-describedby={changed ? undefined : unchangedId} onClick={() => { void saveOver(); }}>{saving.busy ? copy.saving : copy.save}</button> : null}
        <button type="button" className="btn" onClick={() => setDialog("save")}>{copy.saveNew}</button>
      </div>
      {source.team && !changed ? <p id={unchangedId} className="np-quiet">{copy.noChanges}</p> : null}
      {saving.message ? <p className="form-error" role="alert">{saving.message}</p> : null}
    </div>
  ) : null;

  const failed = making.status === "failed" ? making.message : null;
  const useButton = <button type="button" className="btn primary" aria-disabled={busy || reason !== null} aria-describedby={reason && !busy ? reasonId : undefined} onClick={() => { void use(); }}>{busy ? copy.preparing : copy.use}</button>;
  const why = busy ? null : failed && !reason ? <p id={reasonId} className="form-error gt-why" role="alert">{failed}</p> : reason ? <button type="button" id={reasonId} className="gt-why" onClick={fix}>{reason}</button> : into?.type === "story" && into.holds ? <p className="gt-why">{compose.replacesStory[into.holds]}</p> : null;

  const change = (next: Work, movement?: string) => session.change(next, movement);
  const hide = ({ id }: { id: number }) => change(changeLayer(work, id, layer => ({ ...layer, hidden: !layer.hidden })));
  const panels: Record<Panel, React.ReactNode> = {
    layers: (
      <Layers
        layers={layers} selected={selected} designs={designs} missing={missing} shownAtFirst={shownAtFirst} pictureName={assetId => views.get(assetId)?.name ?? null}
        onSelect={id => { session.select(id); if (!wide) openPanel("edit"); }}
        onHide={hide}
        onLock={layer => { unlocked.current.delete(layer.id); change(changeLayer(work, layer.id, now => ({ ...now, locked: !now.locked }))); }}
        onAdd={kind => { const added = addLayer(work, kind, selectedId); change(added.work); session.select(added.id); if (!wide) openPanel("edit"); }}
        onMove={(layer, by) => change(moveLayer(work, layer.id, by))}
        onRemove={layer => { change(removeLayer(work, layer.id)); session.select(null); }}
      />
    ),
    edit: (
      <Properties
        layer={selected} designs={designs} gap={gaps.find(({ layer }) => layer === selected)?.gap ?? null} missing={selected && !selected.hidden ? missingOn(selected, values) : null} views={views}
        onChange={(next, movement) => { if (selected?.locked && !next.locked) unlocked.current.add(next.id); change(changeLayer(work, next.id, () => next), movement); }} onSettle={session.settle}
        onHide={() => { if (selected) hide(selected); }}
        onReplace={() => setDialog("picture")} onTryAgain={pictures.retry} onChoose={choose}
      />
    ),
    details: (
      <DetailsPanel
        details={details} now={now} aspect={aspect} asksDate={usesPostingDate(layers)} open={chooser} onOpen={setChooser}
        onChange={session.pick} onAspect={next => { if (next !== aspect) change({ ...work, aspect: next }); }}
      >{wide ? null : templateButtons}</DetailsPanel>
    ),
  };

  function onTabKey(event: ReactKeyboardEvent) {
    const next = tabAfter(event.key, PANELS, sheet.panel);
    if (!next) return;
    event.preventDefault();
    setSheet({ panel: next, open: sheet.open });
    document.getElementById(`gt-tab-${next}`)?.focus();
  }

  return (
    <div className={sheet.open && !wide ? "gt-editor gt-sheet-open" : "gt-editor"}>
      <div className="gt-bar">
        <Link className="btn iconbtn" to={all} aria-label={copy.all} title={copy.all}><ArrowLeft aria-hidden="true" strokeWidth={1.75} /></Link>
        <h2>{source.name}</h2>
        <button type="button" className="btn" aria-disabled={past.length === 0 || busy} onClick={() => { if (!busy) session.undo(); }}><Undo2 aria-hidden="true" strokeWidth={1.75} /><span>{copy.undo}</span></button>
        {wide ? <>{templateButtons}<div className="gt-use">{why}{useButton}</div></> : null}
      </div>
      <div className="gt-work">
        <div ref={stage} className="gt-stage" inert={busy}>
          <Artwork
            name={source.name} graphic={graphic} pictures={pictures.open} picturesNow={views} selected={selected} movable={mayMove(selected)} empty={empty}
            onSelect={session.select} onTap={() => { if (!wide) openPanel("edit"); }} onMove={(next, movement) => change(changeLayer(work, next.id, () => next), movement)} onSettle={session.settle}
          />
        </div>
        {wide ? (
          <>
            <div className="gt-side gt-left" inert={busy}><section className="gt-panel" aria-label={copy.panels.details}><div className="gt-head"><h3>{copy.panels.details}</h3></div>{panels.details}</section><section className="gt-panel" aria-label={copy.panels.layers}>{panels.layers}</section></div>
            <section id="gt-panel-edit" className="gt-side gt-right gt-panel" aria-label={copy.panels.edit} inert={busy}>{panels.edit}</section>
          </>
        ) : (
          <div className="gt-sheet">
            <div className="gt-sheet-top">
              <div className="gt-sheet-tabs" role="tablist" aria-label={copy.panels.label}>
                {PANELS.map(panel => (
                  <button key={panel} id={`gt-tab-${panel}`} type="button" role="tab" aria-selected={panel === sheet.panel} aria-expanded={panel === sheet.panel && sheet.open} aria-controls={`gt-panel-${panel}`} tabIndex={panel === sheet.panel ? 0 : -1} onKeyDown={onTabKey} onClick={() => setSheet({ panel, open: panel !== sheet.panel || !sheet.open })}>{copy.panels[panel]}</button>
                ))}
              </div>
              {useButton}
              {why}
            </div>
            <div id={`gt-panel-${sheet.panel}`} className="gt-panel gt-sheet-body" role="tabpanel" aria-labelledby={`gt-tab-${sheet.panel}`} hidden={!sheet.open} inert={busy}>{panels[sheet.panel]}</div>
          </div>
        )}
      </div>
      {dialog === "picture" && selected && isPicture(selected) ? (
        <PicturePicker use={selected.kind} work={server} onClose={() => setDialog(null)} onHide={() => hide(selected)} onTaken={assetId => session.change(changeLayer(session.store.getState().work, selected.id, layer => (isPicture(layer) ? { ...layer, assetId } : layer)))} />
      ) : null}
      {dialog === "save" ? <SaveNew suggestion={source.team ? "" : source.name} onClose={() => setDialog(null)} onSave={async name => { const made = await saveTemplate(name, null); if (here.current) onMade(made); }} /> : null}
      <LeaveQuestion session={session} />
    </div>
  );
}
