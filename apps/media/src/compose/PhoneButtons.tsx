import { useRef, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import { Monitor, Smartphone } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { NoConnection } from "../connection";
import { compose as copy } from "./copy";

// The buttons that open the device's own picker. No `capture`, so the person chooses from what is on the phone as well as taking something new.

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
  className?: string; label?: string; waiting?: boolean; ref?: Ref<HTMLButtonElement>;
  /** Asked at the press, before the picker opens. */
  mayOpen?: () => boolean;
};

export function PickButton({ accept, multiple, onFiles, children, className = "btn", label, waiting = false, mayOpen, ref }: PickProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button ref={ref} type="button" className={className} aria-label={label} aria-disabled={waiting || undefined} onClick={() => { if (!waiting && mayOpen?.() !== false) input.current?.click(); }}>{children}</button>
      <input ref={input} type="file" accept={accept} multiple={multiple} hidden onChange={event => { const chosen = takeChosen(event.currentTarget); if (chosen.length > 0) onFiles(chosen); }} />
    </>
  );
}

// A finger or a mouse, asked as the styles ask it.
const TOUCH = "(pointer: coarse)";
function watchPointer(onChange: () => void) {
  const query = window.matchMedia(TOUCH);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
/** With no window to ask, as when a test draws the words alone, it is the phone. */
const useTouch = () => useSyncExternalStore(watchPointer, () => window.matchMedia(TOUCH).matches, () => true);

// The same object always: a new one would ask again on every render.
const ALLOWED: RequestForQueries = { allowed: { query: api.media.uploads.allowed, args: {} } };

/** Whether the team lets this person upload, or undefined while that is being asked. Not `useQuery`, which throws: this must not take a whole screen with it. When asking fails the way stays open: the server decides again at every upload. */
export function usePhoneUploadsAllowed(): boolean | undefined {
  const { allowed } = useQueries(ALLOWED) as { allowed?: { allowed: boolean } | Error };
  return allowed instanceof Error ? true : allowed?.allowed;
}

type AddProps = { accept?: string; multiple: boolean; says?: "add" | "replace" | "newPost"; onFiles: (files: File[]) => void };

/** "Add from phone", or "from computer" with a mouse, for those the team lets upload. While that is not known it says so and can't be pressed. */
export function AddFromPhone({ accept = PHONE_TYPES, multiple, says = "add", onFiles }: AddProps) {
  const allowed = usePhoneUploadsAllowed();
  const touch = useTouch();
  if (allowed === false) return null;
  const Icon = touch ? Smartphone : Monitor;
  const waiting = allowed === undefined;
  return (
    <>
      <PickButton accept={accept} multiple={multiple} onFiles={onFiles} waiting={waiting}>
        <Icon aria-hidden="true" strokeWidth={1.75} />{waiting ? copy.phone.checking : (touch ? copy.phone : copy.phone.computer)[says]}
      </PickButton>
      {waiting ? <NoConnection /> : null}
    </>
  );
}
