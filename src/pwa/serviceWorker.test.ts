// @vitest-environment node
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

// Runs the public/sw.js that ships, in a sandbox with a fake worker scope and cache.
const ORIGIN = 'https://status.example'
const source = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')

/** What the network answers: the content type stands in for the body, so a saved answer can be told from the old copy. */
const answer = (type: string) => ({ ok: true, type: 'basic', headers: { get: () => type }, clone() { return `fetched ${type}` } })

function load(saved: string[] = [], network = answer('text/plain')) {
  const listeners = new Map<string, (event: Record<string, unknown>) => void>()
  const store = new Map(saved.map(path => [path, `saved ${path}`]))
  const path = (key: string | { url: string }) => typeof key === 'string' ? key : new URL(key.url).pathname
  const cache = {
    match: async (key: string | { url: string }) => store.get(path(key)),
    put: async (key: { url: string }, value: string) => { store.set(path(key), value) },
    keys: async () => [],
    addAll: async (requests: { url: string }[]) => { for (const request of requests) store.set(request.url, `fetched ${request.url}`) },
  }
  // In a worker a relative address is resolved against the worker's own; the plain path is enough to tell the files apart.
  class WorkerRequest { constructor(public url: string) {} }
  const self = { location: { origin: ORIGIN }, addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => listeners.set(type, listener) }
  vm.runInNewContext(source, { self, caches: { open: async () => cache }, fetch: async () => network, Request: WorkerRequest, Response, URL })
  return { listeners, store }
}

describe('public/sw.js', () => {
  it('leaves /build.json to the network', () => {
    const respondWith = vi.fn()
    const request = { method: 'GET', mode: 'cors', url: `${ORIGIN}/build.json`, headers: { has: () => false } }
    load().listeners.get('fetch')!({ request, respondWith, waitUntil: vi.fn() })
    expect(respondWith).not.toHaveBeenCalled()
  })

  const SCRIPT = '/assets/index-1a2b.js'
  it.each([
    ['a script', SCRIPT, 'text/javascript', [], 'fetched text/javascript'],
    ['HTML in place of a script', SCRIPT, 'text/html; charset=utf-8', [], undefined],
    ['HTML in place of a saved script', SCRIPT, 'text/html; charset=utf-8', [SCRIPT], `saved ${SCRIPT}`],
    ['the offline page, which is a shell file', '/offline.html', 'text/html', [], 'fetched text/html'],
  ] as const)('after an answer with %s, the right copy is saved', async (_name, file, type, saved, kept) => {
    const network = answer(type)
    const worker = load([...saved], network)
    const request = { method: 'GET', mode: 'no-cors', url: `${ORIGIN}${file}`, headers: { has: () => false } }
    let answered: Promise<unknown> = Promise.resolve()
    let revalidated: Promise<unknown> = Promise.resolve()
    worker.listeners.get('fetch')!({ request, respondWith: (work: Promise<unknown>) => { answered = work }, waitUntil: (work: Promise<unknown>) => { revalidated = work } })
    // The page gets the saved copy when there is one, otherwise the network's answer, saved or not.
    expect(await answered).toBe(saved.length ? `saved ${file}` : network)
    await revalidated
    expect(worker.store.get(file)).toBe(kept)
  })

  it.each([
    ['keeps a saved page, which matches the saved files', ['/'], 'saved /'],
    ['saves the page when there is none', [], 'fetched /'],
  ])('on install %s', async (_name, saved, page) => {
    const worker = load(saved)
    let installed: Promise<unknown> = Promise.resolve()
    worker.listeners.get('install')!({ waitUntil: (work: Promise<unknown>) => { installed = work } })
    await installed
    expect(worker.store.get('/')).toBe(page)
    expect(worker.store.get('/offline.html')).toBe('fetched /offline.html')
  })
})
