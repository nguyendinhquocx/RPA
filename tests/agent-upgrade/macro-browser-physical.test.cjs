'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createBrowserMacroPhysicalCore } = require('../../src/services/ai/macro_agent/macro_file_ops')

function makeFixture() {
  const files = new Map()
  const dirs = new Set(['/macros'])
  const log = []
  let lockTail = Promise.resolve()
  let active = false
  let lockCount = 0
  const withMutationLock = (fn) => {
    const next = lockTail.then(async () => {
      if (active) throw new Error('non-reentrant browser mutation lock was reacquired')
      active = true; lockCount++
      try { return await fn() } finally { active = false }
    })
    lockTail = next.catch(() => {})
    return next
  }
  const fs = {
    async exists(p) { return files.has(p) },
    async getDirectory(p) { log.push(['mkdir', p]); dirs.add(p); return {} },
    async removeFile(p) { log.push(['remove', p]); files.delete(p) },
    async writeFile(p, blob) { log.push(['write', p]); files.set(p, await blob.text()) },
    async moveFile(from, to) { log.push(['move', from, to]); if (!files.has(from)) throw new Error('missing source'); files.set(to, files.get(from)); files.delete(from) }
  }
  const macroStorage = {
    async read(p) { log.push(['read', p]); return files.get(p) },
    async stat(p) { log.push(['stat', p]); return { relativePath: p.replace('/macros/', '') } }
  }
  const adapter = createBrowserMacroPhysicalCore({ fs, macroStorage, withMutationLock, encodeDecoded: (value) => new Blob([JSON.stringify(value)]) })
  return { adapter, files, dirs, log, get lockCount() { return lockCount } }
}

const within = (promise, ms = 1000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms))
])

test('Browser exact adapter serializes writes and truncates old bytes inside one mutation lock', async () => {
  const fixture = makeFixture()
  fixture.files.set('/macros/Foo.js.json', 'x'.repeat(5000))
  const decoded = { name: 'Foo.js', data: { script: 'short', commands: [] } }
  await within(Promise.all([
    fixture.adapter.writeDecodedExact('Foo.js.json', decoded),
    fixture.adapter.writeDecodedExact('Foo.js.json', decoded)
  ]))
  assert.equal(fixture.lockCount, 2)
  assert.equal(fixture.files.get('/macros/Foo.js.json'), JSON.stringify(decoded))
  assert.equal(fixture.files.get('/macros/Foo.js.json').includes('x'.repeat(20)), false)
  assert.equal(fixture.log.filter(x => x[0] === 'remove').length, 2)
  assert.equal(fixture.log.filter(x => x[0] === 'write').length, 2)
})

test('Browser exact adapter creates absent targets without blind remove and renames exact physical ids', async () => {
  const fixture = makeFixture()
  await fixture.adapter.writeDecodedExact('nested/New.js.json', { data: { script: 'new', commands: [] } })
  assert.equal(fixture.files.has('/macros/nested/New.js.json'), true)
  assert.equal(fixture.log.filter(x => x[0] === 'remove').length, 0)
  await fixture.adapter.renameExact('nested/New.js.json', 'nested/Renamed.js.json')
  assert.equal(fixture.files.has('/macros/nested/New.js.json'), false)
  assert.equal(fixture.files.has('/macros/nested/Renamed.js.json'), true)
  assert.equal(fixture.lockCount, 2)
  assert.deepEqual(fixture.log.filter(x => x[0] === 'move')[0], ['move', '/macros/nested/New.js.json', '/macros/nested/Renamed.js.json'])
})
