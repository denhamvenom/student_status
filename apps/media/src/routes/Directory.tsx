import { useState, type FormEvent } from "react";
import { useOutletContext } from "react-router";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { BadgeCheck, Copy, Star } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { DIRECTORY_CATEGORIES, type DirectoryCategory } from "../../../../convex/lib/mediaFields";
import type { Member } from "../accessRefusal";
import { EmptyState } from "../components";
import { dialogs, directory as copy } from "../copy";
import { Dialog } from "../Dialog";
import { orgArgs } from "../drafts";
import { messageFor } from "../errors";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useToasts } from "../Toasts";
import { useDebounced } from "../useDebounced";

type Org = FunctionReturnType<typeof api.media.directory.search>[number];
type Category = DirectoryCategory | "all";
type DialogState = { kind: "closed" } | { kind: "sheet"; org: Org } | { kind: "form"; org: Org | null };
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
      <button type="button" className="dir-star" aria-pressed={org.favorite} aria-label={org.favorite ? copy.removeFavorite(org.name) : copy.addFavorite(org.name)} disabled={pending} onClick={onStar}>
        <Star aria-hidden="true" strokeWidth={1.75} className={org.favorite ? "on" : undefined} />
      </button>
      <button type="button" className="dir-main" onClick={onOpen}>
        <span className="dir-n">
          <strong>{org.name}</strong>
          <small>{kindLine(org)}</small>
          {org.verified ? <small className="vmark"><BadgeCheck aria-hidden="true" strokeWidth={1.75} />{copy.verified}</small> : null}
        </span>
        <span className="dir-h">{handles(org)}</span>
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

function OrgForm({ org, close, onSaved, onArchived, onVerified }: { org: Org | null; close: () => void; onSaved: () => void; onArchived: (name: string) => void; onVerified: (name: string, verified: boolean) => void }) {
  const upsert = useMutation(api.media.directory.upsert);
  const archive = useMutation(api.media.directory.archive);
  const verify = useMutation(api.media.directory.verify);
  const [state, setState] = useState<FormState>({ status: "idle" });
  const [name, setName] = useState(org?.name ?? "");
  const [category, setCategory] = useState<DirectoryCategory>(org?.category ?? "sponsors");
  const [instagramHandle, setInstagramHandle] = useState(org?.instagramHandle ?? "");
  const [facebookPageName, setFacebookPageName] = useState(org?.facebookPageName ?? "");
  const [frcTeamNumber, setFrcTeamNumber] = useState(org?.frcTeamNumber ?? "");
  const [instagramUserId, setInstagramUserId] = useState(org?.instagramUserId ?? "");
  const [facebookPageId, setFacebookPageId] = useState(org?.facebookPageId ?? "");
  const busy = state.status === "saving";

  /** Runs one request and closes on success. A refusal stays on screen as the server's sentence. */
  async function run(request: () => Promise<void>) {
    if (busy) return;
    setState({ status: "saving" });
    try { await request(); close(); } catch (error) { setState({ status: "error", message: messageFor(error, copy.saveFailed) }); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const result = orgArgs({ name, category, instagramHandle, facebookPageName, frcTeamNumber, instagramUserId, facebookPageId });
    if (!result.ok) { setState({ status: "error", message: copy.nameMissing }); return; }
    void run(async () => {
      await upsert({ ...(org ? { orgId: org._id, expectedRevision: org.revision } : {}), ...result.args });
      onSaved();
    });
  }

  const input = (id: string, label: string, value: string, set: (text: string) => void, extra: { first?: boolean; placeholder?: string; maxLength?: number } = {}) => (
    <label className="field" htmlFor={id}>{label}<input id={id} className="inp" value={value} onChange={event => set(event.target.value)} autoComplete="off" {...(extra.first ? { "data-autofocus": true } : {})} placeholder={extra.placeholder} maxLength={extra.maxLength} /></label>
  );

  return (
    <form className="tform" onSubmit={submit} noValidate>
      {input("df-name", copy.fields.name, name, setName, { first: true, maxLength: 100 })}
      <label className="field" htmlFor="df-category">{copy.fields.category}
        <select id="df-category" className="inp" value={category} onChange={event => setCategory(DIRECTORY_CATEGORIES.find(option => option === event.target.value) ?? category)}>
          {DIRECTORY_CATEGORIES.map(option => <option key={option} value={option}>{copy.categories[option]}</option>)}
        </select>
      </label>
      {input("df-ig", copy.fields.instagramHandle, instagramHandle, setInstagramHandle, { placeholder: copy.handlePlaceholder })}
      {input("df-fb", copy.fields.facebookPageName, facebookPageName, setFacebookPageName, { maxLength: 100 })}
      {input("df-team", copy.fields.frcTeamNumber, frcTeamNumber, setFrcTeamNumber, { maxLength: 5 })}
      {input("df-igid", copy.fields.instagramUserId, instagramUserId, setInstagramUserId)}
      {input("df-fbid", copy.fields.facebookPageId, facebookPageId, setFacebookPageId)}
      {org ? (
        <div className="verify-row">
          <span className={org.verified ? "vmark on" : "vmark"}>{org.verified ? <BadgeCheck aria-hidden="true" strokeWidth={1.75} /> : null}{org.verified ? copy.verified : copy.notVerified}</span>
          <button type="button" className="btn sm" disabled={busy} onClick={() => { void run(async () => { await verify({ orgId: org._id, expectedRevision: org.revision, verified: !org.verified }); onVerified(org.name, !org.verified); }); }}>{org.verified ? copy.unverify : copy.verify}</button>
        </div>
      ) : null}
      {state.status === "error" ? <p className="form-error" role="alert">{state.message}</p> : null}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? dialogs.saving : dialogs.save}</button>
        <button type="button" className="btn" onClick={close}>{dialogs.cancel}</button>
        {org ? <button type="button" className="btn quiet-danger" disabled={busy} onClick={() => { void run(async () => { await archive({ orgId: org._id, expectedRevision: org.revision }); onArchived(org.name); }); }}>{copy.archive}</button> : null}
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

  const query = useDebounced(text.trim().replace(/^@+/, ""), 200);
  const searching = query.length > 0;
  const scope = category === "all" ? {} : { category };
  const browse = usePaginatedQuery(api.media.directory.list, searching ? "skip" : scope, { initialNumItems: 50 });
  const found = useQuery(api.media.directory.search, searching ? { text: query, ...scope } : "skip");
  const stars = useQuery(api.media.directory.favorites, {});

  let rows: Org[] | undefined;
  if (searching) rows = found && favoritesFirst(found);
  else if (stars && browse.status !== "LoadingFirstPage") rows = [...stars.filter(star => category === "all" || star.category === category), ...browse.results.filter(row => !row.favorite)];

  async function star(org: Org) {
    setStarring(current => new Set(current).add(org._id));
    try { await toggleFavorite({ orgId: org._id }); } catch (error) { show(messageFor(error, copy.favoriteFailed), "error"); }
    finally { setStarring(current => { const next = new Set(current); next.delete(org._id); return next; }); }
  }

  async function copyText(value: string) {
    try { await navigator.clipboard.writeText(value); show(copy.copied(value)); } catch { show(copy.copyFailed, "error"); }
  }

  let list;
  if (rows === undefined) list = <RowsSkeleton />;
  else if (rows.length === 0) list = searching || category !== "all" ? <div className="qempty"><p><strong>{copy.noMatches}</strong></p></div> : <EmptyState title={copy.empty} />;
  else list = rows.map(org => <OrgRow key={org._id} org={org} pending={starring.has(org._id)} onStar={() => { void star(org); }} onCopy={value => { void copyText(value); }} onOpen={() => setDialog(canMaintain ? { kind: "form", org } : { kind: "sheet", org })} />);

  return (
    <>
      <div className="dir-head">
        <input className="inp" type="search" name="dir-q" aria-label={copy.searchLabel} placeholder={copy.searchPlaceholder} autoComplete="off" value={text} onChange={event => setText(event.target.value)} />
        {canMaintain ? <button type="button" className="btn primary" onClick={() => setDialog({ kind: "form", org: null })}>{copy.addEntry}</button> : null}
      </div>
      <div className="fchips" role="group" aria-label={copy.typeGroup}>
        {FILTERS.map(option => <button key={option} type="button" className="fchip" aria-pressed={category === option} onClick={() => setCategory(option)}>{filterLabel(option)}</button>)}
      </div>
      <div className="dir-list" aria-live="polite">{list}</div>
      {!searching && browse.status === "CanLoadMore" ? <div className="more"><button type="button" className="btn" onClick={() => browse.loadMore(50)}>{copy.showMore}</button></div> : null}
      {dialog.kind === "sheet" ? <Dialog title={dialog.org.name} variant="sheet" onClose={() => setDialog({ kind: "closed" })}>{() => <Sheet org={dialog.org} onCopy={value => { void copyText(value); }} />}</Dialog> : null}
      {dialog.kind === "form" ? (
        <Dialog title={dialog.org ? copy.editTitle : copy.addTitle} onClose={() => setDialog({ kind: "closed" })}>
          {close => <OrgForm org={dialog.org} close={close} onSaved={() => show(copy.saved)} onArchived={name => show(copy.archived(name))} onVerified={(name, verified) => show(verified ? copy.verifiedToast(name) : copy.unverifiedToast(name))} />}
        </Dialog>
      ) : null}
      {region}
    </>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><DirectoryScreen /></ScreenBoundary>;
}
