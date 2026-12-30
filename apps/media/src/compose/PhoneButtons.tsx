import { useRef, type ReactNode, type Ref } from "react";
import { useQuery } from "convex/react";
import { Smartphone } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { compose as copy } from "./copy";

// The buttons that open the phone's own picker. No `capture`, so the person chooses from what is on the phone as well as taking something new.

export const PHONE_TYPES = "image/jpeg,image/png,video/mp4,video/quicktime";
export const PHONE_VIDEO_TYPES = "video/mp4,video/quicktime";

/** What was chosen. The input is emptied, so choosing the same file again is a change too. */
export function takeChosen(input: Pick<HTMLInputElement, "files" | "value">): File[] {
  const chosen = Array.from(input.files ?? []);
  input.value = "";
  return chosen;
}

type PickProps = {
  accept: string; multiple: boolean; onFiles: (files: File[]) => void; children: ReactNode;
  className?: string; label?: string; hidden?: boolean; ref?: Ref<HTMLButtonElement>;
  /** Asked at the press, before the picker opens. */
  mayOpen?: () => boolean;
};

export function PickButton({ accept, multiple, onFiles, children, className = "btn", label, hidden = false, mayOpen, ref }: PickProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button ref={ref} type="button" className={hidden ? `${className} np-unseen` : className} aria-label={label} onClick={() => { if (mayOpen?.() !== false) input.current?.click(); }}>{children}</button>
      <input ref={input} type="file" accept={accept} multiple={multiple} hidden onChange={event => { const chosen = takeChosen(event.currentTarget); if (chosen.length > 0) onFiles(chosen); }} />
    </>
  );
}

/** "Add from phone", for those the team lets upload. While that is not known its place is kept, so nothing moves when it appears. */
export function AddFromPhone({ accept = PHONE_TYPES, multiple, replace = false, onFiles }: { accept?: string; multiple: boolean; replace?: boolean; onFiles: (files: File[]) => void }) {
  const answer = useQuery(api.media.uploads.allowed, {});
  if (answer && !answer.allowed) return null;
  return (
    <PickButton accept={accept} multiple={multiple} onFiles={onFiles} hidden={!answer}>
      <Smartphone aria-hidden="true" strokeWidth={1.75} />{replace ? copy.phone.replace : copy.phone.add}
    </PickButton>
  );
}
