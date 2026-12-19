import { useEffect, useRef, useState, type FormEvent } from "react";
import { useOutletContext } from "react-router";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { BadgeCheck, Copy, Star } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { DIRECTORY_CATEGORIES, searchTerms, type DirectoryCategory } from "../../../../convex/lib/mediaFields";
import type { Member } from "../accessRefusal";
import { EmptyState } from "../components";
import { dialogs, directory as copy } from "../copy";
import { Dialog, type DialogHandle } from "../Dialog";
import { orgArgs } from "../drafts";
import { messageFor } from "../errors";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useToasts } from "../Toasts";
import { useDebounced } from "../useDebounced";

type Org = FunctionReturnType<typeof api.media.directory.search>[number];
type Category = DirectoryCategory | "all";
type DialogState = { kind: "closed" } | { kind: "sheet"; org: Org } | { kind: "form"; org: Org | null; category: DirectoryCategory };
type FormState = { status: "idle" } | { status: "saving" } | { status: "error"; message: string };

const FILTERS: readonly Category[] = ["all", ...DIRECTORY_CATEGORIES];
const filterLabel = (category: Category) => (category === "all" ? copy.all : copy.categories[category]);
const handles = (org: Org) => [org.instagramHandle ? `@${org.instagramHandle}` : "", org.facebookPageName ?? ""].filter(Boolean).join(" · ");
const copyValue = (org: Org) => (org.instagramHandle ? `@${org.instagramHandle}` : (org.facebookPageName ?? ""));
const kindLine = (org: Org) => copy.categories[org.category] + (org.frcTeamNumber ? ` · ${org.frcTeamNumber}` : "");
const favoritesFirst = (rows: Org[]) => [...rows].sort((a, b) => Number(b.favorite) - Number(a.favorite));

function OrgRow({ org, pending, onStar, onCopy, onOpen }: { org: Org; pending: boolean; onStar: () => void; onCopy: (value: string) => void; onOpen: () => void }) {
  const value = copyValue(org);
  return (
    <div className="dir-row">
      <button type="button" className="dir-star" aria-pressed={org.favorite} aria-label={copy.favorite(org.name)} disabled={pending} onClick={onStar}>
        <Star aria-hidden="true" strokeWidth={1.75} className={org.favorite ? "on" : undefined} />
      </button>
      <button type="button" className="dir-main" onClick={onOpen}>
        <span className="dir-n"><strong>{org.name}</strong><small>{kindLine(org)}</small></span>
        <span className="dir-h">
          <span className="dir-hv">{handles(org)}</span>
          {org.verified ? <span className="vmark"><BadgeCheck aria-hidden="true" strokeWidth={1.75} />{copy.verified}</span> : null}
        </span>
      </button>
      {value ? (
        <button type="button" className="btn sm iconbtn copybtn" onClick={() => onCopy(value)} aria-label={copy.copyValue(value)} title={copy.copyValue(value)}><Copy aria-hidden="true" strokeWidth={1.75} /></button>
      ) : <span />}
    </div>
  );
}

/** What an Editor sees when they open an entry: the handles to copy. */
function Sheet({ org, onCopy }: { org: Org; onCopy: (value: string) => void }) {
  const line = (label: string, shown: string, value: string) => (
    <div className="ds-row">
      <span className="lbl">{label}</span>
      <strong>{shown || copy.notSet}</strong>
      {value ? <button type="button" className="btn sm" onClick={() => onCopy(value)} aria-label={copy.copyValue(value)}>{copy.copy}</button> : <span />}
    </div>
  );
  return (
    <div className="dsheet">
      <p className="muted">{kindLine(org)}</p>
      {line(copy.instagram, org.instagramHandle ? `@${org.instagramHandle}` : "", org.instagramHandle ? `@${org.instagramHandle}` : "")}
      {line(copy.facebook, org.facebookPageName ?? "", org.facebookPageName ?? "")}
    </div>
  );
}

type Draft = { name: string; category: DirectoryCategory; instagramHandle: string; facebookPageName: string; frcTeamNumber: string; instagramUserId: string; facebookPageId: string };

function draftOf(org: Org | null, category: DirectoryCategory): Draft {
  return { name: org?.name ?? "", category: org?.category ?? category, instagramHandle: org?.instagramHandle ?? "", facebookPageName: org?.facebookPageName ?? "", frcTeamNumber: org?.frcTeamNumber ?? "", instagramUserId: org?.instagramUserId ?? "", facebookPageId: org?.facebookPageId ?? "" };
}

function OrgForm({ org, category, handle, onSaved, onArchived, onVerified }: { org: Org | null; category: DirectoryCategory; handle: DialogHandle; onSaved: () => void; onArchived: (org: Org, revision: number) => void; onVerified: (name: string, verified: boolean) => void }) {
  const { close, attemptClose, setDirty } = handle;
  const upsert = useMutation(api.media.directory.upsert);
  const archive = useMutation(api.media.directory.archive);
  const verify = useMutation(api.media.directory.verify);
  const [state, setState] = useState<FormState>({ status: "idle" });
  const initial = useRef(draftOf(org, category)).current;
  const [draft, setDraft] = useState<Draft>(initial);
  const busy = state.status === "saving";
  const dirty = (Object.keys(initial) as (keyof Draft)[]).some(key => draft[key] !== initial[key]);
  // The ID fields are behind "More", open from the start when the entry already has one.
  const hasId = initial.instagramUserId !== "" || initial.facebookPageId !== "";
  useEffect(() => { setDirty(dirty); }, [dirty, setDirty]);
  const set = (key: keyof Draft) => (value: string) => setDraft(current => ({ ...current, [key]: value }));

  /** Runs one request and closes on success. A refusal stays on screen as the server's sentence. */
  async function run(request: () => Promise<void>) {
    if (busy) return;
    setState({ status: "saving" });
    try { await request(); close(); } catch (error) { setState({ status: "error", message: messageFor(error, copy.saveFailed) }); }
  }

  const draftArgs = () => orgArgs(draft);

  function submit(event: FormEvent) {
    event.preventDefault();
    const result = draftArgs();
    if (!result.ok) { setState({ status: "error", message: copy.nameMissing }); return; }
    void run(async () => {
      await upsert({ ...(org ? { orgId: org._id, expectedRevision: org.revision } : {}), ...result.args });
      onSaved();
    });
  }

  /**
   * With unsaved changes this is one request that saves and sets the mark together, so a mark is never put on data that was not saved
   * and a refusal leaves everything as it was. With none, it only changes the mark.
   */
  function changeMark(verified: boolean) {
    if (!org) return;
    const result = draftArgs();
    if (dirty && !result.ok) { setState({ status: "error", message: copy.nameMissing }); return; }
    void run(async () => {
      if (dirty && result.ok) await upsert({ orgId: org._id, expectedRevision: org.revision, ...result.args, verified });
      else await verify({ orgId: org._id, expectedRevision: org.revision, verified });
      onVerified(draft.name.trim() || org.name, verified);
    });
  }

  const input = (id: string, label: string, key: keyof Draft, extra: { first?: boolean; placeholder?: string; maxLength?: number } = {}) => (
    <label className="field" htmlFor={id}>{label}<input id={id} className="inp" value={draft[key]} onChange={event => set(key)(event.target.value)} autoComplete="off" {...(extra.first ? { "data-autofocus": true } : {})} placeholder={extra.placeholder} maxLength={extra.maxLength} /></label>
  );

  return (
    <form className="tform" onSubmit={submit} noValidate>
      <p className="muted">{copy.organizationsOnly}</p>
      {input("df-name", copy.fields.name, "name", { first: true, maxLength: 100 })}
      <label className="field" htmlFor="df-category">{copy.fields.category}
        <select id="df-category" className="inp" value={draft.category} onChange={event => set("category")(DIRECTORY_CATEGORIES.find(option => option === event.target.value) ?? draft.category)}>
          {DIRECTORY_CATEGORIES.map(option => <option key={option} value={option}>{copy.categories[option]}</option>)}
        </select>
      </label>
      {input("df-ig", copy.fields.instagramHandle, "instagramHandle", { placeholder: copy.handlePlaceholder })}
      {input("df-fb", copy.fields.facebookPageName, "facebookPageName", { maxLength: 100 })}
      {draft.category === "teams" ? input("df-team", copy.fields.frcTeamNumber, "frcTeamNumber", { maxLength: 5 }) : null}
      <details className="more-fields" open={hasId}>
        <summary>{copy.more}</summary>
        {input("df-igid", copy.fields.instagramUserId, "instagramUserId")}
        {input("df-fbid", copy.fields.facebookPageId, "facebookPageId")}
      </details>
      {org ? (
        <div className="verify-row">
          <span className={org.verified ? "vmark on" : "vmark"}>{org.verified ? <BadgeCheck aria-hidden="true" strokeWidth={1.75} /> : null}{org.verified ? copy.verified : copy.notVerified}</span>
          <button type="button" className="btn sm" disabled={busy} onClick={() => changeMark(!org.verified)}>
            {org.verified ? (dirty ? copy.saveAndUnverify : copy.unverify) : (dirty ? copy.saveAndVerify : copy.verify)}
          </button>
        </div>
      ) : null}
      {state.status === "error" ? <p className="form-error" role="alert">{state.message}</p> : null}
      <div className="row actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? dialogs.saving : dialogs.save}</button>
        <button type="button" className="btn" onClick={attemptClose}>{dialogs.cancel}</button>
        {org ? (
          <div className="danger-slot">
            <button type="button" className="btn quiet-danger" disabled={busy} onClick={() => { void run(async () => { onArchived(org, await archive({ orgId: org._id, expectedRevision: org.revision })); }); }}>{copy.archive}</button>
          </div>
        ) : null}
      </div>
    </form>
  );
}

function DirectoryScreen() {
  const member = useOutletContext<Member>();
  const canMaintain = member.role !== "editor";
  const [text, setText] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const [dialog, setDialog] = useState<DialogState>({ kind: "closed" });
  const [starring, setStarring] = useState<ReadonlySet<string>>(new Set());
  const { show, region } = useToasts();
  const toggleFavorite = useMutation(api.media.directory.toggleFavorite);
  const restore = useMutation(api.media.directory.restore);

  const query = useDebounced(searchTerms(text), 200);
  const searching = query.length > 0;
  const scope = category === "all" ? {} : { category };
  const browse = usePaginatedQuery(api.media.directory.list, searching ? "skip" : scope, { initialNumItems: 50 });
  const found = useQuery(api.media.directory.search, searching ? { text: query, ...scope } : "skip");
  const stars = useQuery(api.media.directory.favorites, {});

  let current: Org[] | undefined;
  if (searching) current = found && favoritesFirst(found);
  else if (stars && browse.status !== "LoadingFirstPage") current = [...stars.filter(star => category === "all" || star.category === category), ...browse.results.filter(row => !row.favorite)];

  // While a new search or group loads, the rows already on screen stay, so the list does not flash to a skeleton and back.
  const shown = useRef<Org[] | undefined>(undefined);
  useEffect(() => { if (current !== undefined) shown.current = current; });
  const rows = current ?? shown.current;
  const refreshing = current === undefined && rows !== undefined;

  async function star(org: Org) {
    setStarring(now => new Set(now).add(org._id));
    try { await toggleFavorite({ orgId: org._id }); } catch (error) { show(messageFor(error, copy.favoriteFailed), "error"); }
    finally { setStarring(now => { const next = new Set(now); next.delete(org._id); return next; }); }
  }

  async function copyText(value: string) {
    try { await navigator.clipboard.writeText(value); show(copy.copied(value)); } catch { show(copy.copyFailed, "error"); }
  }

  async function undoArchive(org: Org, revision: number) {
    // No message when it works: the row is back, which is the confirmation.
    try { await restore({ orgId: org._id, expectedRevision: revision }); } catch (error) { show(messageFor(error, copy.saveFailed), "error"); }
  }

  const open = (org: Org) => setDialog(canMaintain ? { kind: "form", org, category: org.category } : { kind: "sheet", org });
  const addEntry = () => setDialog({ kind: "form", org: null, category: category === "all" ? "sponsors" : category });

  let list;
  if (rows === undefined) list = <RowsSkeleton />;
  else if (rows.length === 0) list = <div aria-hidden="true">{searching || category !== "all" ? <div className="qempty"><p><strong>{copy.noMatches}</strong></p></div> : <EmptyState title={copy.empty} />}</div>;
  else list = rows.map(org => <OrgRow key={org._id} org={org} pending={starring.has(org._id)} onStar={() => { void star(org); }} onCopy={value => { void copyText(value); }} onOpen={() => open(org)} />);

  return (
    <>
      <div className="dir-head">
        <input className="inp" type="search" name="dir-q" aria-label={copy.searchLabel} placeholder={copy.searchPlaceholder} autoComplete="off" maxLength={100} value={text} onChange={event => setText(event.target.value)} />
        {canMaintain ? <button type="button" className="btn primary" onClick={addEntry}>{copy.addEntry}</button> : null}
      </div>
      <div className="fchips" role="group" aria-label={copy.typeGroup}>
        {FILTERS.map(option => <button key={option} type="button" className="fchip" aria-pressed={category === option} onClick={() => setCategory(option)}>{filterLabel(option)}</button>)}
      </div>
      <p className="sr" role="status">{rows === undefined || refreshing ? "" : rows.length === 0 ? (searching || category !== "all" ? copy.noMatches : copy.empty) : copy.entryCount(rows.length)}</p>
      <div className="dir-list" aria-busy={refreshing}>{list}</div>
      {!searching && browse.status === "CanLoadMore" ? <div className="more"><button type="button" className="btn" onClick={() => browse.loadMore(50)}>{copy.showMore}</button></div> : null}
      {dialog.kind === "sheet" ? <Dialog title={dialog.org.name} variant="sheet" onClose={() => setDialog({ kind: "closed" })}>{() => <Sheet org={dialog.org} onCopy={value => { void copyText(value); }} />}</Dialog> : null}
      {dialog.kind === "form" ? (
        <Dialog title={dialog.org ? copy.editTitle : copy.addTitle} onClose={() => setDialog({ kind: "closed" })}>
          {handle => <OrgForm org={dialog.org} category={dialog.category} handle={handle} onSaved={() => show(copy.saved)} onArchived={(org, revision) => show(copy.archived(org.name), "ok", { label: dialogs.undo, run: () => { void undoArchive(org, revision); } })} onVerified={(name, verified) => show(verified ? copy.verifiedToast(name) : copy.unverifiedToast(name))} />}
        </Dialog>
      ) : null}
      {region}
    </>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><DirectoryScreen /></ScreenBoundary>;
}
