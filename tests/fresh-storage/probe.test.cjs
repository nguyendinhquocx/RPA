'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { probeTargetDir } = require('../../src/services/storage/fresh/probe.js')

function hostFixture () {
  const dirs = new Set(['/fixture'])
  const files = new Map([['/fixture/sentinel', 'keep']])
  const events = []
  return { dirs, files, events, host: {
    async directoryExists (p) { events.push(['stat', p]); return dirs.has(p) },
    async fileExists (p) { events.push(['file-stat', p]); return files.has(p) },
    async createDirectory (p) { events.push(['mkdir', p]); if (dirs.has(p)) return false; dirs.add(p); return true },
    async writeAllText (p, value) { events.push(['write', p]); if (files.has(p)) throw new Error('exists'); files.set(p, value); return true },
    async readAllText (p) { events.push(['read', p]); return files.get(p) },
    async deleteFile (p) { events.push(['delete', p]); return files.delete(p) },
    async list (p) { events.push(['list', p]); return [...dirs, ...files.keys()].filter(x => x.startsWith(p + '/') && !x.slice(p.length + 1).includes('/')).map(x => x.slice(p.length + 1)) },
    async removeDirectory (p) { events.push(['rmdir', p]); return dirs.delete(p) }
  } }
}
const opts = f => ({ targetDir: '/fixture', host: f.host, join: (a, b) => a + '/' + b, guard: async () => true, timeoutMs: 200 })

test('safe probe uses unique temporary child and preserves existing sentinel', async () => {
  const f = hostFixture()
  await probeTargetDir(opts(f))
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
  assert.deepEqual([...f.dirs], ['/fixture'])
  const written = f.events.filter(x => x[0] === 'write')
  assert.equal(written.length, 1)
  assert.match(written[0][1], /^\/fixture\/\.rpa-probe-[0-9a-f]{32}\/token$/)
  assert.equal(f.files.size, 1)
})

test('mkdir-p duplicate-create=true is accepted when token ownership proves the child', async () => {
  // Real-host evidence (owner UAT 2026-12-19): create_directory returns
  // true for an existing path. Ownership comes from the UUID child +
  // token round-trip, not from duplicate-create returning false.
  const f = hostFixture()
  const create = f.host.createDirectory
  f.host.createDirectory = async p => { await create(p); return true }
  await probeTargetDir(opts(f))
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
  assert.deepEqual([...f.dirs], ['/fixture'])
  assert.equal(f.files.size, 1)
})

test('pre-existing alien token file fails closed without writing or deleting', async () => {
  const f = hostFixture()
  const create = f.host.createDirectory
  f.host.createDirectory = async p => {
    const result = await create(p)
    if (p.includes('.rpa-probe-')) f.files.set(p + '/token', 'alien')
    return result
  }
  await assert.rejects(probeTargetDir(opts(f)), /probe-token-not-absent/)
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
  assert.ok([...f.files.values()].includes('alien'))
  assert.equal(f.events.some(x => x[0] === 'write' || x[0] === 'delete' || x[0] === 'rmdir'), false)
})

test('pre-token failure with guard held removes our empty probe child', async () => {
  const f = hostFixture()
  let childStats = 0
  const exists = f.host.directoryExists
  f.host.directoryExists = async p => {
    if (p.includes('.rpa-probe-') && ++childStats === 2) return false // abandon after create
    return exists(p)
  }
  await assert.rejects(probeTargetDir(opts(f)), /probe-child-missing/)
  assert.deepEqual([...f.dirs], ['/fixture'])
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
})

test('timeout on sent mutation emits no subsequent cleanup even after late response', async () => {
  const f = hostFixture()
  let finish
  f.host.createDirectory = async p => { f.events.push(['mkdir', p]); return new Promise(resolve => { finish = resolve }) }
  await assert.rejects(probeTargetDir({ ...opts(f), timeoutMs: 20 }), /probe-timeout/)
  const atTimeout = structuredClone(f.events)
  finish(true)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(f.events, atTimeout)
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
})

test('cleanup success requires strict string listing and independent absent stat', async () => {
  const malformed = hostFixture()
  const list = malformed.host.list
  malformed.host.list = async p => p === '/fixture' ? [{ name: 'unknown', isDirectory: true }] : list(p)
  await assert.rejects(probeTargetDir(opts(malformed)), /probe-cleanup-unverified/)
  assert.equal(malformed.files.get('/fixture/sentinel'), 'keep')
  const lying = hostFixture()
  lying.host.removeDirectory = async p => { lying.events.push(['rmdir', p]); return true }
  await assert.rejects(probeTargetDir(opts(lying)), /probe-cleanup-unverified/)
  assert.equal(lying.files.get('/fixture/sentinel'), 'keep')
})

test('guard lost immediately after create does not issue follow-on mutations', async () => {
  const f = hostFixture()
  let valid = true
  const create = f.host.createDirectory
  f.host.createDirectory = async p => { const result = await create(p); valid = false; return result }
  await assert.rejects(probeTargetDir({ ...opts(f), guard: async () => valid }), /probe-aborted/)
  assert.deepEqual(f.events.map(e => e[0]), ['stat', 'stat', 'mkdir'])
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
})

test('guard loss or mismatched token never deletes probe or sentinel', async () => {
  const f = hostFixture()
  f.host.readAllText = async p => { f.events.push(['read', p]); return 'wrong' }
  await assert.rejects(probeTargetDir(opts(f)), /token-mismatch/)
  assert.equal(f.events.some(x => x[0] === 'delete' || x[0] === 'rmdir'), false)
  assert.equal(f.files.get('/fixture/sentinel'), 'keep')
  const g = hostFixture()
  await assert.rejects(probeTargetDir({ ...opts(g), guard: async () => false }), /probe-aborted/)
  assert.deepEqual(g.events, [])
})
