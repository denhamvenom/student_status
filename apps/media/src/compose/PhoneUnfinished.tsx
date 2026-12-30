import { useState, useSyncExternalStore } from "react";
import type { PhoneUploads, UnfinishedUpload } from "../upload/phoneUploads";
import { compose as copy } from "./copy";
import type { PostFile } from "./files";
import { PHONE_VIDEO_TYPES, PickButton } from "./PhoneButtons";

// Videos the server still holds that no tile of this post stands for. They are listed because two of them stop new video uploads.

/** What went wrong with each, by session. */
export type UploadProblems = Readonly<Record<string, string>>;

type Props = {
  phone: PhoneUploads;
  files: readonly PostFile[];
  problems: UploadProblems;
  /** The sessions being removed now. */
  removing: ReadonlySet<string>;
  /** At the press of Choose video: false, with the reason said on the row, when the post has no room. */
  mayChoose: (upload: UnfinishedUpload) => boolean;
  onResume: (upload: UnfinishedUpload, file: File) => void;
  onRemove: (upload: UnfinishedUpload) => void;
  /** The list was read after Try again. */
  onRead: () => void;
};

export function PhoneUnfinished({ phone, files, problems, removing, mayChoose, onResume, onRemove, onRead }: Props) {
  const { unfinished, list } = useSyncExternalStore(phone.subscribe, phone.getSnapshot, phone.getSnapshot);
  const [reading, setReading] = useState(false);
  const rows = unfinished.filter(row => !files.some(file => file.assetId === row.assetId));
  const failed = list === "failed";

  function readAgain() {
    if (reading) return;
    setReading(true);
    // When it fails again the store says so, and the button that was pressed is still there.
    phone.refresh().then(onRead, () => undefined).finally(() => setReading(false));
  }

  // Always here, so that what goes wrong with reading the list is read out.
  return (
    <div className={rows.length > 0 || failed ? "np-unfinished" : undefined}>
      <div className={failed ? "row" : undefined}>
        <span className={failed ? "np-tile-why" : "sr"} role="status">{failed ? copy.phone.listFailed : ""}</span>
        {failed ? <button type="button" className="btn sm" aria-disabled={reading} onClick={readAgain}>{reading ? copy.phone.checking : copy.file.tryAgain}</button> : null}
      </div>
      {rows.length > 0 ? (
        <>
          <h3 className="lbl">{copy.phone.unfinished}</h3>
          <p className="np-quiet">{copy.phone.unfinishedNote}</p>
          <ul>
            {rows.map(row => (
              <li key={row.sessionId}>
                <div className="row">
                  <span className="np-tile-name" title={row.name}>{row.name}</span>
                  {row.completing ? <span className="np-quiet" role="status">{copy.phone.checking}</span> : (
                    <>
                      {row.canResume ? (
                        <PickButton accept={PHONE_VIDEO_TYPES} multiple={false} className="btn sm" label={copy.phone.chooseVideoFor(row.name)} mayOpen={() => mayChoose(row)} onFiles={([file]) => onResume(row, file)}>{copy.phone.chooseVideo}</PickButton>
                      ) : null}
                      <button type="button" className="btn sm" aria-label={removing.has(row.sessionId) ? undefined : copy.file.removeNamed(row.name)} aria-disabled={removing.has(row.sessionId)} onClick={() => { if (!removing.has(row.sessionId)) onRemove(row); }}>{removing.has(row.sessionId) ? copy.phone.removing : copy.file.remove}</button>
                    </>
                  )}
                </div>
                {row.completing ? null : <p className="np-quiet">{row.canResume ? copy.phone.finishRow : copy.phone.cantCarryOn}</p>}
                <p className="np-tile-why" role="status">{problems[row.sessionId] ?? ""}</p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
