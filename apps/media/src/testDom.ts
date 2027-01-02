// Screens are run by the real react-dom in tests, so clicks, effects and focus happen as in the app. No DOM library is installed, so the little
// of a browser that react-dom needs stands here. It has no layout or styles: what something looks like is checked in the running app.

/** Puts the stand-in `window` and `document` on the global object. Call it from `vi.hoisted`, before react-dom is loaded. */
export function installDom() {
  type Listener = (event: object) => void;
  class FakeNode {
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    nodeValue = "";
    value = "";
    files: File[] | null = null;
    open = false;
    namespaceURI = "http://www.w3.org/1999/xhtml";
    attributes = new Map<string, string>();
    listeners = new Map<string, Set<Listener>>();
    style: Record<string, unknown> = { setProperty: () => {}, removeProperty: () => {} };
    nodeType: number;
    nodeName: string;
    ownerDocument: FakeDocument | null;
    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }
    get tagName() { return this.nodeName; }
    /** What react-dom reads to show a <select>'s value. */
    get options() { return this.childNodes.filter(child => child.nodeName === "OPTION"); }
    get type() { return this.attributes.get("type") ?? ""; }
    set type(value: string) { this.attributes.set("type", value); }
    get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
    get lastChild(): FakeNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
    get nextSibling(): FakeNode | null { const all = this.parentNode?.childNodes; return all ? all[all.indexOf(this) + 1] ?? null : null; }
    get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.filter(child => child.nodeType !== 8).map(child => child.textContent).join(""); }
    set textContent(text: string) {
      for (const child of [...this.childNodes]) this.removeChild(child);
      if (text) this.appendChild((this.ownerDocument as FakeDocument).createTextNode(text));
    }
    contains(other: FakeNode | null): boolean { for (let node = other; node; node = node.parentNode) if (node === this) return true; return false; }
    appendChild(child: FakeNode) { return this.insertBefore(child, null); }
    insertBefore(child: FakeNode, before: FakeNode | null) {
      child.parentNode?.removeChild(child);
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
      child.parentNode = this;
      return child;
    }
    removeChild(child: FakeNode) {
      // As in a browser: focus is lost to the body when what holds it leaves the page.
      const owner = this.ownerDocument;
      if (owner && child.contains(owner.activeElement)) owner.activeElement = owner.body;
      this.childNodes.splice(this.childNodes.indexOf(child), 1);
      child.parentNode = null;
      return child;
    }
    setAttribute(name: string, value: unknown) { this.attributes.set(name, String(value)); }
    setAttributeNS(_namespace: string, name: string, value: unknown) { this.setAttribute(name, value); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    hasAttribute(name: string) { return this.attributes.has(name); }
    removeAttribute(name: string) { this.attributes.delete(name); }
    addEventListener(type: string, listener: Listener) { this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener)); }
    removeEventListener(type: string, listener: Listener) { this.listeners.get(type)?.delete(listener); }
    fire(type: string, more: object = {}) {
      const event = { type, target: this, bubbles: true, timeStamp: Date.now(), preventDefault: () => {}, stopPropagation: () => {}, ...more };
      for (let node: FakeNode | null = this as FakeNode; node; node = node.parentNode) for (const listener of [...(node.listeners.get(type) ?? [])]) listener(event);
    }
    scrollIntoView() {}
    focus(options?: { preventScroll?: boolean }) {
      const owner = this.ownerDocument as FakeDocument;
      owner.lastFocus = options;
      if (owner.activeElement === this) return;
      owner.activeElement = this;
      this.fire("focusin");
    }
    click() { this.fire("click"); }
    showModal() { this.open = true; }
    close() { this.open = false; this.fire("close"); }
    /** `[name]`, `[name="value"]`, `.class` or a tag name, and no more. */
    matches(selector: string): boolean {
      if (this.nodeType !== 1) return false;
      const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
      if (attribute) return this.attributes.has(attribute[1]) && (attribute[2] === undefined || this.attributes.get(attribute[1]) === attribute[2]);
      if (selector.startsWith(".")) return (this.getAttribute("class") ?? "").split(" ").includes(selector.slice(1));
      if (!/^[a-z][a-z0-9]*$/.test(selector)) throw new Error(`The stand-in browser cannot read the selector ${selector}`);
      return this.nodeName === selector.toUpperCase();
    }
    /** One of the above, or several in `:is()`, alone or inside another. */
    querySelector(selector: string): FakeNode | null {
      const inside = /^(\S+) (.+)$/.exec(selector);
      if (inside && !selector.startsWith(":is(")) return this.querySelector(inside[1])?.querySelector(inside[2]) ?? null;
      const any = /^:is\((.+)\)$/.exec(selector)?.[1].split(", ") ?? [selector];
      for (const child of this.childNodes) {
        const found = any.some(one => child.matches(one)) ? child : child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
  }
  class FakeDocument extends FakeNode {
    documentElement: FakeNode;
    body: FakeNode;
    activeElement: FakeNode;
    lastFocus: { preventScroll?: boolean } | undefined;
    defaultView: unknown = null;
    oninput = null;
    constructor() {
      super(9, "#document", null);
      this.documentElement = this.appendChild(this.createElement("html"));
      this.body = this.documentElement.appendChild(this.createElement("body"));
      this.activeElement = this.body;
    }
    createElement(name: string) { return new FakeNode(1, name.toUpperCase(), this); }
    createElementNS(namespace: string, name: string) { const node = new FakeNode(1, name, this); node.namespaceURI = namespace; return node; }
    createTextNode(text: string) { const node = new FakeNode(3, "#text", this); node.nodeValue = text; return node; }
    createComment(text: string) { const node = new FakeNode(8, "#comment", this); node.nodeValue = text; return node; }
  }
  const document = new FakeDocument();
  // No query matches until a test says so.
  const matching = new Set<string>();
  const watchers = new Map<string, Set<() => void>>();
  const matchMedia = (query: string) => ({
    get matches() { return matching.has(query); },
    addEventListener: (_type: string, run: () => void) => { watchers.set(query, (watchers.get(query) ?? new Set()).add(run)); },
    removeEventListener: (_type: string, run: () => void) => { watchers.get(query)?.delete(run); },
  });
  /** Says whether a media query matches from now on, and tells who listens. */
  const media = (query: string, matches: boolean) => {
    if (matches) matching.add(query); else matching.delete(query);
    for (const run of [...(watchers.get(query) ?? [])]) run();
  };
  const window = {
    document, HTMLIFrameElement: class {}, addEventListener: () => {}, removeEventListener: () => {},
    matchMedia,
    // Asked by react-dom when a key is pressed in a text box.
    getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }),
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (id: number) => clearTimeout(id),
    setInterval: (run: () => void, ms: number) => setInterval(run, ms), clearInterval: (id: number) => clearInterval(id),
  };
  document.defaultView = window;
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  return { document, media };
}
