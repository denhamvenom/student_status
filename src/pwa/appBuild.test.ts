// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stampBuild } from '../../appBuild'

const FILES: Record<string, string> = {
  'index.html': '<!doctype html><meta name="app-build" content=""/><script src="/assets/index-1a2b.js"></script>',
  'assets/index-1a2b.js': 'one',
  'sw.js': 'worker',
  'offline.html': '<p>offline</p>',
  '_headers': '/*\n',
}

const made: string[] = []
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function output(files: Record<string, string> = FILES) {
  const dir = mkdtempSync(join(tmpdir(), 'app-build-'))
  made.push(dir)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

describe('stampBuild', () => {
  it('gives index.html and build.json the same id', () => {
    const dir = output()
    const id = stampBuild(dir)
    expect(id).toMatch(/^[0-9a-f]{12}$/)
    expect(JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8'))).toEqual({ build: id })
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain(`<meta name="app-build" content="${id}"/>`)
  })

  it.each<[string, Record<string, string>, boolean]>([
    ['nothing changed, in another folder', {}, true],
    ['the hosting headers changed', { '_headers': '/*\n  X-Frame-Options: DENY\n' }, true],
    ['a source map appeared', { 'assets/index-1a2b.js.map': '{}' }, true],
    ['a script changed', { 'assets/index-1a2b.js': 'two' }, false],
    ['the entry page changed', { 'index.html': `${FILES['index.html']}<title>x</title>` }, false],
    ['the service worker changed', { 'sw.js': 'worker 2' }, false],
    ['a file was added', { 'icons/icon.png': 'png' }, false],
  ])('%s: same id = %s', (_name, change, same) => {
    const before = stampBuild(output())
    const after = stampBuild(output({ ...FILES, ...change }))
    expect(after === before).toBe(same)
  })

  it('fails when index.html has no place for the id', () => {
    expect(() => stampBuild(output({ 'index.html': '<!doctype html><title>x</title>' }))).toThrow('app-build')
  })
})
