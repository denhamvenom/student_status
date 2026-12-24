import { useState, type FormEvent } from "react";
import { MAX_TEMPLATE_NAME } from "../../../../convex/lib/mediaFields";
import { dialogs } from "../copy";
import { Dialog } from "../Dialog";
import { messageFor } from "../errors";
import { graphics as copy } from "./copy";

/** Asks for the name of a new team template. `onSave` rejects with the server's own words. */
export function SaveNew({ suggestion, onSave, onClose }: { suggestion: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(suggestion);
  const [state, setState] = useState<{ saving: boolean; message: string | null }>({ saving: false, message: null });

  async function submit(event: FormEvent, close: () => void) {
    event.preventDefault();
    if (state.saving) return;
    if (!name.trim()) { setState({ saving: false, message: copy.nameMissing }); return; }
    setState({ saving: true, message: null });
    try { await onSave(name); close(); } catch (error) { setState({ saving: false, message: messageFor(error, copy.saveFailed) }); }
  }

  return (
    <Dialog title={copy.saveNew} onClose={onClose}>
      {({ close }) => (
        <form className="tform" noValidate onSubmit={event => { void submit(event, close); }}>
          <div className="field">
            <label htmlFor="gt-template-name">{copy.templateName}</label>
            <input id="gt-template-name" className="inp" data-autofocus value={name} maxLength={MAX_TEMPLATE_NAME} autoComplete="off" onChange={event => setName(event.target.value)} />
          </div>
          {state.message ? <p className="form-error" role="alert">{state.message}</p> : null}
          <div className="row actions">
            <button type="submit" className="btn primary" disabled={state.saving}>{state.saving ? copy.saving : copy.save}</button>
            <button type="button" className="btn" onClick={close}>{dialogs.cancel}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
