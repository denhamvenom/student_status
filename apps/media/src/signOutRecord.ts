// Which sign-in was last signed out on this device, kept in a database of its own. A phone can end the app about a second after the tap on Sign out, and
// then nothing written to localStorage since the tap is on the disk yet. A "strict" write here gets there in time. Nothing in this file ever throws.

/** Not "venom-media-…" on purpose: the kill switch deletes those, and without the record an interrupted sign-out would come undone. */
export const RECORD_NAME = "venom-sign-out-record";
const STORE = "record";
const KEY = "session";

/** Open from the start of the app until it ends, so that the write at the tap does not have to wait for it. */
let database: IDBDatabase | null = null;
/** Signed out before the database was open. */
let owed: string | null = null;

/** Opens the record and tells `heard` what is in it, or undefined when it is empty or can't be read. A storage that hangs never answers. */
export function openRecord(heard: (session: unknown) => void = () => {}): void {
  try {
    const request = globalThis.indexedDB.open(RECORD_NAME, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => heard(undefined);
    request.onsuccess = () => {
      const opened = database = request.result;
      const forget = () => { if (database === opened) database = null; };
      opened.onclose = forget;
      opened.onversionchange = () => { opened.close(); forget(); }; // someone is deleting it, which an open connection would hold up
      if (owed !== null) recordSignOut(owed);
      try {
        const read = opened.transaction([STORE], "readonly").objectStore(STORE).get(KEY);
        read.onsuccess = () => heard(read.result);
        read.onerror = () => heard(undefined);
      } catch {
        heard(undefined);
      }
    };
  } catch {
    heard(undefined); // blocked, or a browser without it
  }
}

/** Puts this session in the place of the last one. The write is under way when this returns, unless the database was not open yet. */
export function recordSignOut(session: string): void {
  owed = session;
  if (!database) { openRecord(); return; }
  try {
    const transaction = database.transaction([STORE], "readwrite", { durability: "strict" });
    transaction.objectStore(STORE).put(session, KEY);
    owed = null;
    transaction.commit?.(); // now, and not only after this page has heard that the write went well
  } catch {
    // Signing out goes on without the record, as it did before there was one.
  }
}
