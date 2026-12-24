import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useConvex, useMutation, useQueries, type RequestForQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft, Undo2 } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { useStore } from "zustand";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { FieldValues } from "../../../../convex/lib/mediaFill";
import { chicagoDateString } from "../../../../shared/chicago-time";
import type { StaffRole } from "../access";
import { openCompose } from "../compose/incoming";
import { messageFor } from "../errors";
import { useWide } from "../library/LibraryBrowser";
import type { useToasts } from "../Toasts";
import { useNow } from "../useNow";
import { Artwork } from "./Artwork";
import { graphics as copy } from "./copy";
import { DetailsPanel } from "./DetailsPanel";
import { drawsNothing, fitProblem, gapOf, missingOn, nextEvent, usesEvent, usesPostingDate, valuesFor, type Details, type Into } from "./fill";
import { Layers } from "./Layers";
import { LeaveQuestion } from "./LeaveQuestion";
import { addLayer, changeLayer, isPicture, mayDesign, moveLayer, pictureUses, removeLayer, type Work } from "./model";
import { createPictures } from "./pictures";
import { PicturePicker } from "./PicturePicker";
import { Properties } from "./Properties";
import { SaveNew } from "./SaveNew";
import { makeFailedWords, makeGraphic, pictureWork } from "./server";
import { createSession, type Source } from "./session";
import { tabAfter } from "./tabs";

/** The post the graphic goes back to, and what it already says about the event, the sponsor and the day. */
export type ForPost = Into & Details & { postId: Id<"posts"> };

type Panel = "layers" | "edit" | "details";
const PANELS: readonly Panel[] = ["layers", "edit", "details"];

type Props = { source: Source; work: Work; role: StaffRole; post: ForPost | null; all: string; show: ReturnType<typeof useToasts>["show"]; onMade: (id: string) => void };

export function Editor({ source: from, work: start, role, post: postNow, all, show, onMade }: Props) {
  const convex = useConvex();
  const navigate = useNavigate();
  const save = useMutation(api.media.graphicTemplates.save);
  const now = useNow();
  const wide = useWide();
  const reasonId = useId();
  const designs = mayDesign(role);
  // As it was when the graphic was opened: a change to the post elsewhere does not move what is on the screen.
  const [post] = useState(postNow);
  const [{ session, work: server, pictures }] = useState(() => {
    const work = pictureWork(convex);
    return { session: createSession(from, start), work, pictures: createPictures(work) };
  });
  const { source, work, past, selected: selectedId } = useStore(session.store);
  const { views } = useStore(pictures.store);
  const { layers, aspect } = work;
  const selected = layers.find(layer => layer.id === selectedId) ?? null;

  const [openedAt] = useState(() => Date.now());
  const [picked, setPicked] = useState<Partial<Details>>(() => (post ? { event: post.event, sponsor: post.sponsor, ...(post.date ? { date: post.date } : {}) } : {}));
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
  useEffect(() => { window.scrollTo(0, 0); return () => running.current?.abort(); }, []);

  // Without a post, the next event is the likely one, until the person says otherwise.
  const guesses = !post && picked.event === undefined && usesEvent(layers);
  const query = useMemo((): RequestForQueries => (guesses ? { events: { query: api.media.events.forMedia, args: { now: openedAt } } } : {}), [guesses, openedAt]);
  const { events } = useQueries(query) as { events?: FunctionReturnType<typeof api.media.events.forMedia> | Error };
  const guess = events && !(events instanceof Error) ? nextEvent(events, now) : null;
  const details: Details = {
    event: picked.event !== undefined ? picked.event : guess && { eventId: guess._id, name: guess.name, startsAt: guess.startsAt, destination: guess.destination, locationType: guess.locationType, allDay: guess.allDay },
    sponsor: picked.sponsor ?? null, date: picked.date ?? chicagoDateString(openedAt),
  };
  // The clock moves all the time, the words hardly ever: the same words are the same object, so nothing is drawn again.
  const valuesNow = JSON.stringify(valuesFor(details, now));
  const values = useMemo(() => JSON.parse(valuesNow) as FieldValues, [valuesNow]);
  const graphic = useMemo(() => ({ aspect, layers, values }), [aspect, layers, values]);

  const gone = (assetId: string) => views.get(assetId)?.status === "gone";
  const gaps = layers.flatMap(layer => { const gap = layer.hidden ? null : gapOf(layer, values, details, gone); return gap ? [{ layer, gap }] : []; });
  // Asked for in the order of the list, the top layer first.
  const first = gaps.at(-1);
  const fit = fitProblem(aspect, post);
  const reason = fit ?? first?.gap.words ?? null;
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
  function choose(row: "event" | "sponsor") {
    openPanel("details");
    setChooser(row);
    // After the panel is there.
    window.setTimeout(() => { const button = document.getElementById(`np-${row}`); button?.focus({ preventScroll: true }); button?.scrollIntoView({ block: "nearest" }); }, 0);
  }
  /** Goes to where the first thing is put right. */
  function fix() {
    if (fit) { openPanel("details"); return; }
    if (!first) return;
    session.select(first.layer.id);
    if (first.gap.fix === "event" || first.gap.fix === "sponsor") choose(first.gap.fix);
    else {
      openPanel("edit");
      window.setTimeout(() => (document.getElementById("gt-words") ?? document.querySelector<HTMLElement>("#gt-panel-edit .gt-group .btn"))?.focus(), 0);
    }
  }

  async function use() {
    if (running.current) return;
    if (reason) { fix(); return; }
    const stop = running.current = new AbortController();
    setMaking({ status: "making" });
    try {
      const made = await makeGraphic(convex, server, graphic, source, stop.signal);
      if (stop.signal.aborted) return;
      // Handed over: leaving for New post is not leaving without saving.
      session.saved(source, session.store.getState().work);
      openCompose(navigate, { graphic: made }, post?.postId);
    } catch (error) {
      if (stop.signal.aborted) return;
      running.current = null;
      setMaking({ status: "failed", message: makeFailedWords(server, error) });
    }
  }

  async function saveTemplate(name: string, team: Source["team"]) {
    const sent = session.store.getState().work;
    const { templateId, versionId, revision } = await save({ ...(team ? { templateId: team.templateId, expectedRevision: team.revision } : {}), name, aspect: sent.aspect, layers: [...sent.layers] });
    session.saved({ name: name.trim().replace(/\s+/g, " "), team: { templateId, versionId, revision } }, sent);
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
        {source.team ? <button type="button" className="btn" aria-disabled={saving.busy || !changed} title={changed ? undefined : copy.noChanges} onClick={() => { void saveOver(); }}>{saving.busy ? copy.saving : copy.save}</button> : null}
        <button type="button" className="btn" onClick={() => setDialog("save")}>{copy.saveNew}</button>
      </div>
      {saving.message ? <p className="form-error" role="alert">{saving.message}</p> : null}
    </div>
  ) : null;

  const failed = making.status === "failed" ? making.message : null;
  const useButton = <button type="button" className="btn primary" aria-disabled={busy || reason !== null} aria-describedby={reason && !busy ? reasonId : undefined} onClick={() => { void use(); }}>{busy ? copy.preparing : copy.use}</button>;
  const why = busy ? null : failed && !reason ? <p id={reasonId} className="form-error gt-why" role="alert">{failed}</p> : reason ? <p id={reasonId} className="gt-why">{reason}</p> : null;

  const change = (next: Work, movement?: string) => session.change(next, movement);
  const panels: Record<Panel, React.ReactNode> = {
    layers: (
      <Layers
        layers={layers} selected={selected} designs={designs} missing={missing} pictureName={assetId => views.get(assetId)?.name ?? null}
        onSelect={id => { session.select(id); if (!wide) openPanel("edit"); }}
        onHide={layer => change(changeLayer(work, layer.id, now => ({ ...now, hidden: !now.hidden })))}
        onLock={layer => change(changeLayer(work, layer.id, now => ({ ...now, locked: !now.locked })))}
        onAdd={kind => { const added = addLayer(work, kind, selectedId); change(added.work); session.select(added.id); if (!wide) openPanel("edit"); }}
        onMove={(layer, by) => change(moveLayer(work, layer.id, by))}
        onRemove={layer => { change(removeLayer(work, layer.id)); session.select(null); }}
      />
    ),
    edit: (
      <Properties
        layer={selected} designs={designs} gap={gaps.find(({ layer }) => layer === selected)?.gap ?? null} missing={selected && !selected.hidden ? missingOn(selected, values) : null} views={views}
        onChange={(next, movement) => change(changeLayer(work, next.id, () => next), movement)} onSettle={session.settle}
        onReplace={() => setDialog("picture")} onTryAgain={pictures.retry} onChoose={choose}
      />
    ),
    details: (
      <DetailsPanel
        details={details} now={now} aspect={aspect} asksDate={usesPostingDate(layers)} open={chooser} onOpen={setChooser}
        onChange={next => setPicked(current => ({ ...current, ...next }))} onAspect={next => { if (next !== aspect) change({ ...work, aspect: next }); }}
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
        <button type="button" className="btn" aria-disabled={past.length === 0 || busy} onClick={() => { if (!busy) session.undo(); }}><Undo2 aria-hidden="true" strokeWidth={1.75} />{copy.undo}</button>
        {wide ? <>{templateButtons}<div className="gt-use">{why}{useButton}</div></> : null}
      </div>
      <div className="gt-work">
        <div ref={stage} className="gt-stage" inert={busy}>
          <Artwork
            name={source.name} graphic={graphic} pictures={pictures.open} picturesNow={views} selected={selected} movable={selected !== null && !selected.locked} empty={empty}
            onSelect={session.select} onMove={(next, movement) => change(changeLayer(work, next.id, () => next), movement)} onSettle={session.settle}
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
        <PicturePicker use={selected.kind} work={server} onClose={() => setDialog(null)} onTaken={assetId => session.change(changeLayer(session.store.getState().work, selected.id, layer => (isPicture(layer) ? { ...layer, assetId } : layer)))} />
      ) : null}
      {dialog === "save" ? <SaveNew suggestion={source.team ? "" : source.name} onClose={() => setDialog(null)} onSave={async name => { onMade(await saveTemplate(name, null)); }} /> : null}
      <LeaveQuestion session={session} />
    </div>
  );
}
