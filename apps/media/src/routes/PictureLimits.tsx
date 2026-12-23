import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { dialogs, pictureLimits as copy, roles } from "../copy";
import { Dialog, type DialogHandle } from "../Dialog";
import { messageFor } from "../errors";
import { draftOfLimits, LIMIT_FIELDS, LIMIT_RANGES, limitsInWords, readLimits, STANDARD_LIMITS, type LimitDraft, type LimitField, type LimitProblems } from "../pictureLimits";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useToasts } from "../Toasts";

type Person = FunctionReturnType<typeof api.media.library.pictureLimits>["page"][number];
type FormState = { status: "idle" } | { status: "invalid"; problems: LimitProblems } | { status: "saving" } | { status: "error"; message: string };

/** The server gives at most this many grants a page. */
const PAGE_SIZE = 50;

const labels: Record<LimitField, string> = { picturesPerHour: copy.perHour, megabytesPerDay: copy.perDay };

function LimitsForm({ person, handle, onSaved }: { person: Person; handle: DialogHandle; onSaved: () => void }) {
  const { close, attemptClose, setDirty } = handle;
  const save = useMutation(api.media.library.setPictureLimits);
  const [state, setState] = useState<FormState>({ status: "idle" });
  const initial = useRef(draftOfLimits(person)).current;
  const [draft, setDraft] = useState<LimitDraft>(initial);
  const busy = state.status === "saving";
  const dirty = LIMIT_FIELDS.some(field => draft[field] !== initial[field]);
  useEffect(() => { setDirty(dirty); }, [dirty, setDirty]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const result = readLimits(draft);
    if (!result.ok) {
      setState({ status: "invalid", problems: result.problems });
      const first = LIMIT_FIELDS.find(field => result.problems[field]);
      if (first) event.currentTarget.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus();
      return;
    }
    setState({ status: "saving" });
    try {
      // The revision read when the form opened: a change someone else saved since then is refused, not written over.
      await save({ userId: person.userId, ...result.args, expectedRevision: person.revision });
      close();
      onSaved();
    } catch (error) {
      setState({ status: "error", message: messageFor(error, copy.saveFailed) });
    }
  }

  function field(name: LimitField, first: boolean) {
    const { min, max } = LIMIT_RANGES[name];
    const problem = state.status === "invalid" ? state.problems[name] : undefined;
    const id = `pl-${name}`;
    return (
      <div className="field">
        <label htmlFor={id}>{labels[name]}</label>
        <input
          id={id} name={name} className="inp" type="number" inputMode="numeric" min={min} max={max} step={1} autoComplete="off"
          value={draft[name]} onChange={event => { const text = event.target.value; setDraft(current => ({ ...current, [name]: text })); }}
          aria-invalid={problem !== undefined} aria-describedby={problem ? `${id}-hint ${id}-problem` : `${id}-hint`} {...(first ? { "data-autofocus": true } : {})}
        />
        <span id={`${id}-hint`}>{copy.range(min, max)}</span>
        {problem ? <p id={`${id}-problem`} className="form-error" role="alert">{problem}</p> : null}
      </div>
    );
  }

  return (
    <form className="tform" onSubmit={event => { void submit(event); }} noValidate>
      {field("picturesPerHour", true)}
      {field("megabytesPerDay", false)}
      <div className="row">
        <button type="button" className="btn sm" disabled={busy} onClick={() => { setDraft(draftOfLimits({ picturesPerHour: null, megabytesPerDay: null })); setState({ status: "idle" }); }}>{copy.useStandard}</button>
      </div>
      <p className="muted">{copy.startsNow}</p>
      {state.status === "error" ? <p className="form-error" role="alert">{state.message}</p> : null}
      <div className="row actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? dialogs.saving : dialogs.save}</button>
        <button type="button" className="btn" onClick={attemptClose}>{dialogs.cancel}</button>
      </div>
    </form>
  );
}

function LimitsList() {
  const { results, status, loadMore } = usePaginatedQuery(api.media.library.pictureLimits, {}, { initialNumItems: PAGE_SIZE });
  const [open, setOpen] = useState<Person | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const { show, region } = useToasts();

  if (status === "LoadingFirstPage") return <RowsSkeleton rows={3} />;
  return (
    <>
      {results.length > 0 ? (
        <ul className="limits-list">
          {results.map(person => (
            <li key={person.userId}>
              <span className="limits-who">
                <strong>{person.name}</strong>
                <span className="muted">{roles[person.role]} · {limitsInWords(person)}</span>
              </span>
              <button type="button" className="btn sm" aria-label={copy.changeFor(person.name)} onClick={event => { opener.current = event.currentTarget; setOpen(person); }}>{copy.change}</button>
            </li>
          ))}
        </ul>
      ) : null}
      {/* A page can come back short or empty while more remain, so nobody is called missing until the list has ended. */}
      {results.length === 0 && status === "Exhausted" ? <div className="qempty limits-empty"><p><strong>{copy.empty}</strong><span className="muted">{copy.emptyNote}</span></p></div> : null}
      {status === "CanLoadMore" ? <div className="more"><button type="button" className="btn" onClick={() => loadMore(PAGE_SIZE)}>{copy.showMore}</button></div> : null}
      {open ? (
        <Dialog title={open.name} onClose={() => { setOpen(null); opener.current?.focus(); }}>
          {handle => <LimitsForm person={open} handle={handle} onSaved={() => show(copy.saved(open.name))} />}
        </Dialog>
      ) : null}
      {region}
    </>
  );
}

/** Each person's saved-picture limits. Settings mounts this for an Admin only: the query behind it refuses everyone else. */
export function PictureLimits() {
  return (
    <section className="limits" aria-labelledby="limits-heading">
      <h2 id="limits-heading">{copy.heading}</h2>
      <p className="muted">{copy.intro(STANDARD_LIMITS.picturesPerHour, STANDARD_LIMITS.megabytesPerDay)}</p>
      <p className="muted">{copy.coaches}</p>
      <ScreenBoundary message={copy.loadFailed}><LimitsList /></ScreenBoundary>
    </section>
  );
}
