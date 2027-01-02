import { readFileSync } from "node:fs";
import vm from "node:vm";

// A small IndexedDB for the tests: the test setup has none. It keeps the rules the inbox counts on: writing transactions run one after another, one
// ends by itself as soon as nothing is asked of it, and one that fails leaves nothing behind.

const soon = setImmediate; // the real one, also while a test holds the clock

// A hash is worked out on another thread, which can take any number of turns on a busy computer, so `settle` has to know of each one under way.
let hashing = 0;
const digest = crypto.subtle.digest.bind(crypto.subtle);
crypto.subtle.digest = (...given) => {
  hashing++;
  return digest(...given).finally(() => { hashing--; });
};

type Rows = Map<IDBValidKey, unknown>;
type Store = { keyPath: string | null; next: number; rows: Rows };
type Ask = { run: () => unknown; request: Record<string, unknown> };
type Mode = "works" | "missing" | "blocked" | "full" | "hangs";

/** A writing transaction that can't be begun, one that aborts when everything in it went well, and a read that fails. */
type Fault = "throws" | "aborts" | "unreadable";

const copyOf = (value: unknown) => (value !== null && typeof value === "object" ? { ...value } : value);

export function fakeInboxDatabase() {
  const databases = new Map<string, Map<string, Store>>();
  const connections = new Map<string, Set<Record<string, unknown>>>();
  const queues = new Map<string, Promise<void>>();
  let mode: Mode = "works";
  /** Every deletion and write that was asked for, and when a transaction completed, in order. */
  const events: string[] = [];
  /** Every writing transaction that was asked for, with how safely it is to be written. */
  const writing: string[] = [];
  /** The databases of the transactions that were told to commit at once. */
  const commits: string[] = [];
  /** Connections the browser has dropped. */
  const dead = new Set<Record<string, unknown>>();
  const faults = new Map<string, number>();
  const faulty = (name: string, fault: Fault) => {
    const left = faults.get(`${name} ${fault}`) ?? 0;
    if (left > 0) faults.set(`${name} ${fault}`, left - 1);
    return left > 0;
  };
  let release: (() => void)[] = [];
  let hearsRead = () => {};

  function transaction(name: string, storeNames: string[], writes: boolean) {
    const live = databases.get(name)!;
    const draft = new Map(storeNames.map(key => { const { keyPath, next, rows } = live.get(key)!; return [key, { keyPath, next, rows: new Map(rows) }]; }));
    const asks: Ask[] = [];
    let state: "open" | "ended" = "open";
    const tx: Record<string, unknown> = { error: null };
    const call = (target: Record<string, unknown>, handler: string) => { (target[handler] as ((event: object) => void) | undefined)?.({}); };
    const end = (handler: "oncomplete" | "onabort") => { state = "ended"; events.push(handler === "oncomplete" ? "completed" : "aborted"); call(tx, handler); };
    const ask = (run: () => unknown) => {
      if (state === "ended") throw new DOMException("ended", "TransactionInactiveError");
      const request: Record<string, unknown> = {};
      asks.push({ run, request });
      return request;
    };
    tx.abort = () => { if (state === "ended") throw new DOMException("ended", "InvalidStateError"); end("onabort"); };
    tx.objectStore = (key: string) => {
      const store = () => draft.get(key)!;
      const write = (value: Record<string, unknown>, outOfLine?: IDBValidKey) => {
        events.push(`${key} write`);
        if (mode === "full") throw new DOMException("full", "QuotaExceededError");
        const { keyPath } = store();
        const at = keyPath === null ? outOfLine! : (value[keyPath] as number | undefined) ?? store().next++;
        store().rows.set(at, keyPath === null ? copyOf(value) : { ...value, [keyPath]: at });
        return at;
      };
      return {
        getAll: () => ask(() => { const all = [...store().rows.values()].map(copyOf); hearsRead(); return all; }),
        get: (at: IDBValidKey) => ask(() => { if (faulty(name, "unreadable")) throw new DOMException("failed", "UnknownError"); return copyOf(store().rows.get(at)); }),
        add: (value: Record<string, unknown>) => ask(() => write(value)),
        put: (value: Record<string, unknown>, at?: IDBValidKey) => ask(() => write(value, at)),
        delete: (at: IDBValidKey) => ask(() => { events.push(`${key} delete`); store().rows.delete(at); }),
        clear: () => ask(() => { events.push(`${key} clear`); store().rows.clear(); }),
      };
    };
    const run = async () => {
      // One turn for what is asked as the transaction is made, then on for as long as answers lead to new questions.
      await new Promise<void>(resolve => { soon(resolve); });
      while (state === "open" && asks.length > 0) {
        for (const { run: act, request } of asks.splice(0)) {
          if (state !== "open") break;
          try {
            request.result = act();
            call(request, "onsuccess");
          } catch (error) {
            request.error = tx.error = error;
            call(request, "onerror");
            if ((state as string) === "open") end("onabort");
          }
        }
        await new Promise<void>(resolve => { soon(resolve); });
      }
      if (state !== "open") return;
      if (writes && faulty(name, "aborts")) { end("onabort"); return; }
      for (const [key, store] of draft) live.set(key, store);
      end("oncomplete");
    };
    return { tx, run };
  }

  const indexedDB = {
    databases: async () => [...databases.keys()].map(name => ({ name })),
    open(name: string) {
      if (mode === "blocked") throw new DOMException("blocked", "SecurityError");
      const request: Record<string, unknown> = {};
      const answer = () => {
        const database: Record<string, unknown> = {
          createObjectStore: (key: string, options?: { keyPath: string }) => { databases.get(name)!.set(key, { keyPath: options?.keyPath ?? null, next: 1, rows: new Map() }); },
          close: () => { connections.get(name)?.delete(database); },
          transaction: (keys: string[], access?: IDBTransactionMode, options?: IDBTransactionOptions) => {
            const writes = access === "readwrite";
            if (writes) writing.push(`${name} ${options?.durability ?? "default"}`);
            if (dead.has(database) || (writes && faulty(name, "throws"))) throw new DOMException("closing", "InvalidStateError");
            // A draft is read when its turn comes, so it sees what the one before it wrote.
            const before = queues.get(name) ?? Promise.resolve();
            const waiting: [string, string, unknown[], Record<string, unknown>][] = [];
            let real: ReturnType<typeof transaction> | null = null;
            const outer: Record<string, unknown> = {
              get error() { return real?.tx.error ?? null; },
              commit: () => { commits.push(name); },
              abort: () => { if (real) (real.tx.abort as () => void)(); },
              objectStore: (key: string) => new Proxy({}, {
                get: (_target, method: string) => (...args: unknown[]) => {
                  if (real) return (real.tx.objectStore as (key: string) => Record<string, (...args: unknown[]) => unknown>)(key)[method](...args);
                  const request: Record<string, unknown> = {};
                  waiting.push([key, method, args, request]);
                  return request;
                },
              }),
            };
            queues.set(name, before.then(async () => {
              real = transaction(name, keys, writes);
              real.tx.oncomplete = () => { (outer.oncomplete as (() => void) | undefined)?.(); };
              real.tx.onabort = () => { (outer.onabort as (() => void) | undefined)?.(); };
              for (const [key, method, args, early] of waiting) {
                const inner = (real.tx.objectStore as (key: string) => Record<string, (...args: unknown[]) => Record<string, unknown>>)(key)[method](...args);
                inner.onsuccess = () => { early.result = inner.result; (early.onsuccess as (() => void) | undefined)?.(); };
                inner.onerror = () => { early.error = inner.error; (early.onerror as (() => void) | undefined)?.(); };
              }
              await real.run();
            }));
            return outer;
          },
        };
        request.result = database;
        connections.set(name, (connections.get(name) ?? new Set()).add(database));
        if (!databases.has(name)) { databases.set(name, new Map()); (request.onupgradeneeded as () => void)(); }
        (request.onsuccess as () => void)();
      };
      if (mode === "hangs") release.push(answer); else soon(answer);
      return request;
    },
    deleteDatabase(name: string) {
      const request: Record<string, unknown> = {};
      soon(() => {
        for (const connection of [...(connections.get(name) ?? [])]) (connection.onversionchange as (() => void) | undefined)?.();
        if (connections.get(name)?.size) { (request.onblocked as (() => void) | undefined)?.(); return; }
        databases.delete(name);
        (request.onsuccess as (() => void) | undefined)?.();
      });
      return request;
    },
  };

  return {
    events,
    writing,
    commits,
    /** The browser drops every open connection to a database. The page hears of it now, or has not yet. */
    drop(name: string, { heard }: { heard: boolean }) {
      for (const connection of connections.get(name) ?? []) {
        dead.add(connection);
        if (heard) (connection.onclose as (() => void) | undefined)?.();
      }
      connections.delete(name);
    },
    /** The next so many tries on a database go wrong like this. */
    fails(name: string, fault: Fault, times: number) { faults.set(`${name} ${fault}`, times); },
    /** What one store of one database holds under a key. */
    held: (name: string, store: string, key: string) => databases.get(name)?.get(store)?.rows.get(key),
    names: () => [...databases.keys()],
    /** Connections that are open. While there is one the database can't be deleted. */
    open: () => [...connections.values()].reduce((sum, open) => sum + open.size, 0),
    /** "missing" is a browser with no IndexedDB, "blocked" one that throws, "full" one that can write nothing, and "hangs" one that does not answer until `letGo`. */
    becomes(next: Mode) { mode = next; },
    letGo() { mode = "works"; for (const answer of release) answer(); release = []; },
    get indexedDB() { return (mode === "missing" ? undefined : indexedDB) as unknown as IDBFactory; },
    rows: <T = Record<string, unknown>>(store: "files" | "facts") => [...(databases.get("venom-media-share")?.get(store)?.rows.values() ?? [])] as T[],
    fact: <T = unknown>(key: string) => databases.get("venom-media-share")?.get("facts")?.rows.get(key) as T | undefined,
    /** Runs as a list of files is read, before whoever asked has the answer. */
    onRead(run: () => void) { hearsRead = run; },
    /** Long enough for everything that was begun to have ended. */
    async settle() { for (let quiet = 0; quiet < 40; quiet = hashing > 0 ? 0 : quiet + 1) await new Promise<void>(resolve => { soon(resolve); }); },
  };
}
export type FakeInbox = ReturnType<typeof fakeInboxDatabase>;

/** What an MP4 starts with. */
const VIDEO_START = "\0\0\0\x18ftypisom";

/** A file that says it is this large. The bytes are not made, but a video starts as one does. */
export function sized(name: string, type: string, size: number, starts = type.startsWith("video/") ? VIDEO_START : "x"): File {
  const file = new File([starts], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

const ORIGIN = "https://media.example";
const WORKER = new URL("../../public/sw.js", import.meta.url);

/** The real worker, as it ships, over the stand-in database. `now` is its clock. */
export function shareWorker(inbox: FakeInbox, now: () => number = Date.now) {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>();
  const caches = { keys: async () => [], open: async () => ({}), delete: async () => true };
  const self = { location: { origin: ORIGIN }, addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => listeners.set(type, listener), skipWaiting() {}, clients: { claim: async () => undefined } };
  const context = vm.createContext({ self, caches, fetch: () => Promise.reject(new Error("no network")), Request, Response, URL, Date: { now }, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer), get indexedDB() { return inbox.indexedDB; } });
  vm.runInContext(readFileSync(WORKER, "utf8"), context);
  return {
    /** One of the worker's own constants. */
    value: <T>(name: string) => vm.runInContext(name, context) as T,
    /** What the worker answers to a request, or null when it leaves it to the browser. `fields` are what the form holds. */
    async post(form: { files?: unknown[] } | Error, { url = `${ORIGIN}/share`, method = "POST", mode = "navigate" } = {}) {
      const read: string[] = [];
      let answer: Promise<Response> | null = null;
      const field = (kind: string) => (name: string) => { read.push(`${kind} ${name}`); return name === "files" && !(form instanceof Error) ? form.files ?? [] : ["words"]; };
      const request = {
        method, mode, url, headers: new Headers(),
        formData: async () => { if (form instanceof Error) throw form; return { getAll: field("getAll"), get: field("get"), entries: field("entries"), [Symbol.iterator]: field("iterate") }; },
      };
      listeners.get("fetch")!({ request, respondWith: (given: Promise<Response>) => { answer = given; } });
      const response = await (answer as Promise<Response> | null);
      return response ? { status: response.status, to: response.headers.get("location")?.replace(ORIGIN, "") ?? null, read } : null;
    },
    async activate() {
      let over: Promise<unknown> = Promise.resolve();
      listeners.get("activate")!({ waitUntil: (work: Promise<unknown>) => { over = work; } });
      await over;
    },
  };
}
