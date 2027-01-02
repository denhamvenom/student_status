// Which sign-in was last signed out on this device, kept in a database of its own. A phone can end the app about a second after the tap on Sign out. What
// was written to localStorage since the tap is then probably not on the disk yet; a "strict" write here is meant to be. A storage error never leaves this file.

/** Not "venom-media-…" on purpose: the kill switch deletes those, and without the record an interrupted sign-out would come undone. */
export const RECORD_NAME = "venom-sign-out-record";
const STORE = "record";
const KEY = "session";

/** Open from the start of the app until it ends, so that the write at the tap does not have to wait for it. */
let database: IDBDatabase | null = null;
/** A sign-out that is written as soon as the database is open. */
let owed: { session: string; retry: boolean } | null = null;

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
      if (owed) recordSignOut(owed.session, owed.retry);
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

/**
 * Puts this session in the place of the last one. The write is under way when this returns, unless the database was not open yet. A browser can drop the
 * connection while the app is in the background and say so only later, so a write that fails is tried once more on a new one. Nobody waits for it.
 */
export function recordSignOut(session: string, retry = true): void {
  if (!database) {
    owed = { session, retry };
    openRecord();
    return;
  }
  owed = null;
  const used = database;
  const failed = () => {
    if (!retry) return; // signing out goes on without the record, as it did before there was one
    retry = false; // a write can both throw and abort
    used.close();
    if (database === used) database = null;
    recordSignOut(session, false);
  };
  try {
    const transaction = used.transaction([STORE], "readwrite", { durability: "strict" });
    transaction.onabort = failed;
    transaction.objectStore(STORE).put(session, KEY);
    transaction.commit?.(); // now, and not only after this page has heard that the write went well
  } catch {
    failed();
  }
}
