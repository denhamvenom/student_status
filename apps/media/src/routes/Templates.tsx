import { useRef, useState, type FormEvent } from "react";
import { Link, useOutletContext } from "react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Plus } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { formatHashtags, splitCaption } from "../../../../convex/lib/mediaFields";
import type { Member } from "../accessRefusal";
import { ChipField, InsertField, type ChipFieldHandle } from "../ChipField";
import { EmptyState } from "../components";
import { dialogs, fieldNames, templates as copy } from "../copy";
import { Dialog } from "../Dialog";
import { templateArgs, type TemplateProblem } from "../drafts";
import { messageFor } from "../errors";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useToasts } from "../Toasts";

type Template = FunctionReturnType<typeof api.media.templates.list>[number];
type DialogState = { kind: "closed" } | { kind: "form"; template: Template | null };

/** Stored text shown the way a person reads it: each field is a small named chip, never the raw placeholder. */
function CaptionText({ text }: { text: string }) {
  return <>{splitCaption(text).map((part, index) => (part.kind === "field" ? <span key={index} className="ph">{fieldNames[part.field]}</span> : part.text))}</>;
}

function Preview({ template, canEdit, onEdit, className }: { template: Template; canEdit: boolean; onEdit: () => void; className: string }) {
  return (
    <div className={`tp-prev ${className}`}>
      <div className="tp-ph"><h3>{template.name}</h3></div>
      <p className="tp-text"><CaptionText text={template.body} /></p>
      {template.facebook ? <p className="tp-text"><span className="lbl">{copy.facebookLabel}</span> <CaptionText text={template.facebook} /></p> : null}
      {template.hashtags.length > 0 ? <p className="tp-tags">{formatHashtags(template.hashtags)}</p> : null}
      <div className="row tp-acts">
        <Link className="btn primary" to={`/compose?tpl=${template._id}`}>{copy.useInPost}</Link>
        {canEdit ? <button type="button" className="btn" onClick={onEdit}>{copy.edit}</button> : null}
      </div>
    </div>
  );
}

type FormState = { status: "idle" } | { status: "saving" } | { status: "error"; message: string };

const problemMessage = { name: copy.nameMissing, body: copy.bodyMissing, hashtags: copy.hashtagsInvalid } as const satisfies Record<TemplateProblem, string>;

function TemplateForm({ template, close, onSaved, onArchived }: { template: Template | null; close: () => void; onSaved: (id: Id<"captionTemplates">) => void; onArchived: (name: string) => void }) {
  const save = useMutation(api.media.templates.save);
  const archive = useMutation(api.media.templates.archive);
  const [name, setName] = useState(template?.name ?? "");
  const [body, setBody] = useState(template?.body ?? "");
  const [facebook, setFacebook] = useState(template?.facebook ?? "");
  const [hashtags, setHashtags] = useState(template ? formatHashtags(template.hashtags) : "");
  const [state, setState] = useState<FormState>({ status: "idle" });
  const instagramBox = useRef<ChipFieldHandle>(null);
  const facebookBox = useRef<ChipFieldHandle>(null);
  const busy = state.status === "saving";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const result = templateArgs({ name, body, facebook, hashtags });
    if (!result.ok) { setState({ status: "error", message: problemMessage[result.problem] }); return; }
    setState({ status: "saving" });
    try {
      const id = await save({ ...(template ? { templateId: template._id, expectedRevision: template.revision } : {}), ...result.args });
      onSaved(id);
      close();
    } catch (error) {
      setState({ status: "error", message: messageFor(error, copy.saveFailed) });
    }
  }

  async function remove() {
    if (!template || busy) return;
    setState({ status: "saving" });
    try {
      await archive({ templateId: template._id, expectedRevision: template.revision });
      onArchived(template.name);
      close();
    } catch (error) {
      setState({ status: "error", message: messageFor(error, copy.saveFailed) });
    }
  }

  return (
    <form className="tform" onSubmit={event => { void submit(event); }} noValidate>
      <div className="field">
        <label htmlFor="tf-name">{copy.name}</label>
        <input id="tf-name" className="inp" data-autofocus value={name} onChange={event => setName(event.target.value)} autoComplete="off" maxLength={60} />
      </div>
      <div className="field">
        <div className="fhead"><span id="tf-ig-label" className="lbl">{copy.instagramText}</span><InsertField onPick={field => instagramBox.current?.insert(field)} /></div>
        <ChipField id="tf-ig" labelId="tf-ig-label" initial={body} placeholder={copy.captionPlaceholder} onChange={setBody} ref={instagramBox} />
      </div>
      <div className="field">
        <div className="fhead"><span id="tf-fb-label" className="lbl">{copy.facebookText}</span><InsertField onPick={field => facebookBox.current?.insert(field)} /></div>
        <ChipField id="tf-fb" labelId="tf-fb-label" initial={facebook} placeholder={copy.facebookPlaceholder} onChange={setFacebook} ref={facebookBox} />
      </div>
      <div className="field">
        <label htmlFor="tf-tags">{copy.hashtags}</label>
        <input id="tf-tags" className="inp" value={hashtags} onChange={event => setHashtags(event.target.value)} placeholder={copy.hashtagsPlaceholder} autoComplete="off" />
      </div>
      {state.status === "error" ? <p className="form-error" role="alert">{state.message}</p> : null}
      <div className="row">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? dialogs.saving : copy.saveTemplate}</button>
        <button type="button" className="btn" onClick={close}>{dialogs.cancel}</button>
        {template ? <button type="button" className="btn quiet-danger" onClick={() => { void remove(); }} disabled={busy}>{copy.archive}</button> : null}
      </div>
    </form>
  );
}

function TemplatesScreen() {
  const member = useOutletContext<Member>();
  const canEdit = member.role !== "editor";
  const rows = useQuery(api.media.templates.list, {});
  const [selectedId, setSelectedId] = useState<Id<"captionTemplates"> | null>(null);
  const [dialog, setDialog] = useState<DialogState>({ kind: "closed" });
  const { show, region } = useToasts();

  const newButton = canEdit ? <div className="row page-actions end"><button type="button" className="btn" onClick={() => setDialog({ kind: "form", template: null })}><Plus aria-hidden="true" strokeWidth={1.75} />{copy.newTemplate}</button></div> : null;

  let body;
  if (rows === undefined) body = <RowsSkeleton />;
  else if (rows.length === 0) body = <EmptyState title={copy.empty} />;
  else {
    const selected = rows.find(row => row._id === selectedId) ?? rows[0];
    body = (
      <div className="tp-wrap">
        <div className="tp-list" role="list" aria-label={copy.listLabel}>
          {rows.map(row => {
            const on = row._id === selected._id;
            return (
              <div key={row._id} role="listitem">
                <button type="button" className="tp-row" aria-pressed={on} onClick={() => setSelectedId(row._id)}>
                  <span className="tp-n"><strong>{row.name}</strong><small><CaptionText text={row.body.replace(/\s+/g, " ")} /></small></span>
                </button>
                {on ? <Preview template={row} canEdit={canEdit} onEdit={() => setDialog({ kind: "form", template: row })} className="tp-inline" /> : null}
              </div>
            );
          })}
        </div>
        <Preview template={selected} canEdit={canEdit} onEdit={() => setDialog({ kind: "form", template: selected })} className="tp-side" />
      </div>
    );
  }

  return (
    <>
      {newButton}
      {body}
      {dialog.kind === "form" ? (
        <Dialog title={dialog.template ? copy.editTitle : copy.newTitle} onClose={() => setDialog({ kind: "closed" })}>
          {close => <TemplateForm template={dialog.template} close={close} onSaved={id => { setSelectedId(id); show(copy.saved); }} onArchived={name => show(copy.archived(name))} />}
        </Dialog>
      ) : null}
      {region}
    </>
  );
}

export function Component() {
  return <ScreenBoundary message={copy.loadFailed}><TemplatesScreen /></ScreenBoundary>;
}
