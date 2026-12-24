// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real register.ts and appUpdate.ts, run against a fake browser: a page with a build stamp, a worker container that can fire
// controllerchange, a registration whose update() is counted, and a server that answers /build.json.
const RUNNING = 'aaaaaaaaaaaa'
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

const json = (body: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify(body), { status }))
const served = (build: string) => json({ build })
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

type Worker = { postMessage: ReturnType<typeof vi.fn> }
const reload = vi.fn()
const server = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()

async function start({ stamp = RUNNING, waiting = null as Worker | null, register = 'ok' as 'ok' | 'never' | 'fails' } = {}) {
  const registration = Object.assign(new EventTarget(), { waiting, installing: null, update: vi.fn(async () => undefined) })
  const container = Object.assign(new EventTarget(), {
    controller: {},
    register: vi.fn(() => register === 'ok' ? Promise.resolve(registration) : register === 'fails' ? Promise.reject(new Error('no')) : new Promise(() => {})),
  })
  const doc = Object.assign(new EventTarget(), { readyState: 'complete', visibilityState: 'visible', querySelector: () => ({ getAttribute: () => stamp }) })
  const win = Object.assign(new EventTarget(), { location: { reload }, setTimeout, clearTimeout })
  vi.stubEnv('PROD', true)
  vi.stubGlobal('navigator', { serviceWorker: container })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  vi.stubGlobal('fetch', server)
  const { registerServiceWorker } = await import('./register')
  const { watchForNewBuild, refreshToNewBuild } = await import('./appUpdate')
  const onNewBuild = vi.fn()
  const onCurrent = vi.fn()
  registerServiceWorker(() => {})
  watchForNewBuild(onNewBuild, onCurrent)
  await settle()
  const comeBack = async (event: 'focus' | 'online' | 'visibilitychange' = 'focus') => {
    (event === 'visibilitychange' ? doc : win).dispatchEvent(new Event(event))
    await settle()
  }
  return { registration, container, doc, onNewBuild, onCurrent, comeBack, refreshToNewBuild }
}
/** Lets the promises of a check finish; no real or fake time passes. */
const settle = () => vi.advanceTimersByTimeAsync(0)
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-23T12:00:00Z'))
  reload.mockReset()
  server.mockReset()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('checking for a new build', () => {
  it.each([
    ['the same build', served(RUNNING), false],
    ['another build', served('bbbbbbbbbbbb'), true],
    ['index.html in place of the file', () => Promise.resolve(new Response('<!doctype html><title>Venom Status</title>')), false],
    ['JSON without a build', json({ version: 2 }), false],
    ['an empty build', served(''), false],
    ['JSON null', json(null), false],
    ['a server error', json({ build: 'bbbbbbbbbbbb' }, 503), false],
  ] as const)('the server answers with %s: message = %s', async (_name, answer, message) => {
    server.mockImplementation(answer)
    const page = await start()
    expect(server).toHaveBeenCalledWith('/build.json', expect.objectContaining({ cache: 'no-store' }))
    expect(page.onNewBuild).toHaveBeenCalledTimes(message ? 1 : 0)
    expect(page.registration.update).toHaveBeenCalledTimes(message ? 1 : 0)
  })

  it('tries again on the next return when there was no connection', async () => {
    server.mockImplementationOnce(offline).mockImplementation(served('bbbbbbbbbbbb'))
    const page = await start()
    expect(page.onNewBuild).not.toHaveBeenCalled()
    await page.comeBack('online')
    expect(page.onNewBuild).toHaveBeenCalledOnce()
  })

  it.each([
    ['no connection, and the person came back during the check', 'offline', true, 2],
    ['no connection and no return during the check', 'offline', false, 1],
    ['an answer, although the person came back during the check', 'answered', true, 1],
  ] as const)('after %s', async (_name, outcome, returned, checks) => {
    let finish = () => {}
    server.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'offline' ? reject(new TypeError('Failed to fetch')) : resolve(new Response(JSON.stringify({ build: RUNNING })))
    })).mockImplementation(offline)
    const page = await start()
    if (returned) {
      await page.comeBack('focus')
      await page.comeBack('online')
    }
    finish()
    await settle()
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(server).toHaveBeenCalledTimes(checks)
  })

  it.each([
    ['this build again (a rollback)', served(RUNNING), 1],
    ['index.html in place of the file', () => Promise.resolve(new Response('<!doctype html>')), 0],
    ['no connection', offline, 0],
  ] as const)('after the message, an answer of %s withdraws it %s times', async (_name, answer, withdrawn) => {
    server.mockImplementationOnce(served('bbbbbbbbbbbb')).mockImplementation(answer)
    const page = await start()
    expect(page.onCurrent).not.toHaveBeenCalled()
    later(HOUR)
    await page.comeBack()
    expect(server).toHaveBeenCalledTimes(2)
    expect(page.onCurrent).toHaveBeenCalledTimes(withdrawn)
  })

  it('asks at most once an hour, only while the page is in front, and shows the message again after that', async () => {
    server.mockImplementation(served('bbbbbbbbbbbb'))
    const page = await start()
    later(30 * MINUTE)
    await page.comeBack('focus')
    await page.comeBack('online')
    expect(server).toHaveBeenCalledTimes(1)
    later(31 * MINUTE)
    page.doc.visibilityState = 'hidden'
    await page.comeBack('visibilitychange')
    await page.comeBack('online')
    expect(server).toHaveBeenCalledTimes(1)
    page.doc.visibilityState = 'visible'
    await page.comeBack('visibilitychange')
    await page.comeBack('focus')
    expect(server).toHaveBeenCalledTimes(2)
    expect(page.onNewBuild).toHaveBeenCalledTimes(2)
  })

  it('runs one check at a time and gives up on an answer that never comes', async () => {
    server.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))))
      .mockImplementation(served('bbbbbbbbbbbb'))
    const page = await start()
    await page.comeBack()
    expect(server).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000) // gives up, then makes the check the return asked for
    expect(server).toHaveBeenCalledTimes(2)
    expect(page.onNewBuild).toHaveBeenCalledOnce()
  })

  it('does nothing on a page without a stamp', async () => {
    const page = await start({ stamp: '' })
    await page.comeBack()
    expect(server).not.toHaveBeenCalled()
  })

  it('says nothing on an up-to-date page with a new worker waiting, and never reloads when another tab lets it take over', async () => {
    server.mockImplementation(served(RUNNING))
    const waiting = { postMessage: vi.fn() }
    const page = await start({ waiting })
    page.registration.dispatchEvent(new Event('updatefound'))
    page.container.dispatchEvent(new Event('controllerchange'))
    later(2 * HOUR)
    await page.comeBack()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(page.onNewBuild).not.toHaveBeenCalled()
    expect(waiting.postMessage).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('Refresh', () => {
  beforeEach(() => { server.mockImplementation(served('bbbbbbbbbbbb')) })

  it('lets a waiting worker take over, then reloads once', async () => {
    const waiting = { postMessage: vi.fn() }
    const page = await start({ waiting })
    void page.refreshToNewBuild()
    void page.refreshToNewBuild() // a second tap
    await settle()
    expect(waiting.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SKIP_WAITING' })
    expect(reload).not.toHaveBeenCalled()
    page.container.dispatchEvent(new Event('controllerchange'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reload).toHaveBeenCalledOnce()
  })

  it.each([
    ['no worker is waiting (another tab already activated it)', { register: 'ok' }, 0],
    ['registration failed', { register: 'fails' }, 0],
    ['registration never answers', { register: 'never' }, 4000],
    ['the waiting worker never takes over', { waiting: { postMessage: vi.fn() } }, 4000],
  ] as const)('reloads once when %s', async (_name, options, wait) => {
    const page = await start(options)
    void page.refreshToNewBuild()
    if (wait) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(reload).not.toHaveBeenCalled()
    }
    await vi.advanceTimersByTimeAsync(wait ? 1 : 0)
    expect(reload).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(10_000)
    page.container.dispatchEvent(new Event('controllerchange'))
    expect(reload).toHaveBeenCalledOnce()
  })
})
