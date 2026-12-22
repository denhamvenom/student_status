// Test helper: just enough of a DOM for react-dom/client, so a test can keep a tree mounted across answers and presses (state and
// nodes survive, which renderToString cannot show). No DOM library is installed. Call `installMiniDom` before importing
// react-dom/client.

export class MiniNode {
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  nodeValue: string | null = null
  attributes = new Map<string, string>()
  style: Record<string, unknown> = { setProperty: () => {} }
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  constructor(readonly nodeType: number, readonly nodeName: string, public ownerDocument: unknown) {}
  get tagName() { return this.nodeName }
  get firstChild() { return this.childNodes[0] ?? null }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null }
  get nextSibling(): MiniNode | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null }
  get textContent(): string { return this.nodeType === 3 || this.nodeType === 8 ? this.nodeValue ?? '' : this.childNodes.map(child => child.textContent).join('') }
  set textContent(text: string) {
    if (this.nodeType !== 1) { this.nodeValue = text; return }
    this.childNodes.forEach(child => { child.parentNode = null })
    this.childNodes = []
    if (text !== '') { const node = new MiniNode(3, '#text', this.ownerDocument); node.nodeValue = text; this.appendChild(node) }
  }
  appendChild(child: MiniNode) { return this.insertBefore(child, null) }
  insertBefore(child: MiniNode, before: MiniNode | null) {
    child.parentNode?.removeChild(child)
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child: MiniNode) { this.childNodes.splice(this.childNodes.indexOf(child), 1); child.parentNode = null; return child }
  setAttribute(name: string, value: string) { this.attributes.set(name, String(value)) }
  getAttribute(name: string) { return this.attributes.get(name) ?? null }
  removeAttribute(name: string) { this.attributes.delete(name) }
  addEventListener() {}
  removeEventListener() {}
  /** Every element below (and including) this one with the tag. */
  all(tag: string): MiniNode[] { return [...(this.nodeName === tag.toUpperCase() ? [this as MiniNode] : []), ...this.childNodes.flatMap(child => child.all(tag))] }
}

/** Calls the node's React onClick (there is no real event system here). */
export function press(node: MiniNode) {
  const key = Object.keys(node).find(name => name.startsWith('__reactProps'))!
  ;(node as unknown as Record<string, { onClick: () => void }>)[key].onClick()
}

export function installMiniDom() {
  const document = new MiniNode(9, '#document', null) as MiniNode & Record<string, unknown>
  Object.assign(document, {
    visibilityState: 'visible',
    activeElement: null,
    createElement: (tag: string) => new MiniNode(1, tag.toUpperCase(), document),
    createElementNS: (_namespace: string, tag: string) => new MiniNode(1, tag.toUpperCase(), document),
    createTextNode: (text: string) => Object.assign(new MiniNode(3, '#text', document), { nodeValue: text }),
    createComment: (text: string) => Object.assign(new MiniNode(8, '#comment', document), { nodeValue: text }),
  })
  Object.assign(globalThis, { window: globalThis, document, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true })
  return (document.createElement as (tag: string) => MiniNode)('div')
}
