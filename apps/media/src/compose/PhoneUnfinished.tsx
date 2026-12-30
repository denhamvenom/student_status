import { useSyncExternalStore } from "react";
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
  onResume: (upload: UnfinishedUpload, file: File) => void;
  onRemove: (upload: UnfinishedUpload) => void;
  onReadAgain: () => void;
};

export function PhoneUnfinished({ phone, files, problems, onResume, onRemove, onReadAgain }: Props) {
  const { unfinished, list } = useSyncExternalStore(phone.subscribe, phone.getSnapshot, phone.getSnapshot);
  const rows = unfinished.filter(row => !files.some(file => file.assetId === row.assetId));
  if (rows.length === 0 && list !== "failed") return null;
  return (
    <div className="np-unfinished">
      {list === "failed" ? (
        <div className="np-unfinished-row">
          <span className="np-tile-why" role="status">{copy.phone.listFailed}</span>
          <button type="button" className="btn sm" onClick={onReadAgain}>{copy.file.tryAgain}</button>
        </div>
      ) : null}
      {rows.length > 0 ? (
        <>
          <h3 className="lbl">{copy.phone.unfinished}</h3>
          <p className="np-quiet">{copy.phone.unfinishedNote}</p>
          <ul>
            {rows.map(row => (
              <li key={row.sessionId}>
                <div className="np-unfinished-row">
                  <span className="np-tile-name">{row.name}</span>
                  {row.canResume ? (
                    <PickButton accept={PHONE_VIDEO_TYPES} multiple={false} className="btn sm" label={copy.phone.chooseVideoFor(row.name)} onFiles={([file]) => onResume(row, file)}>{copy.phone.chooseVideo}</PickButton>
                  ) : null}
                  <button type="button" className="btn sm" aria-label={copy.file.removeNamed(row.name)} onClick={() => onRemove(row)}>{copy.file.remove}</button>
                </div>
                {row.canResume ? null : <p className="np-quiet">{copy.phone.cantCarryOn}</p>}
                <p className="np-tile-why" role="status">{problems[row.sessionId] ?? ""}</p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
