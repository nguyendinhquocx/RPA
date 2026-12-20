'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { posix: path } = require('node:path')
const { createMacroFileOps, createBrowserMacroTrash } = require('../../src/services/ai/macro_agent/macro_file_ops')
const { JOURNAL_KEY, getJournalUnknownOps } = require('../../src/services/storage/trash/file_trash')
const { withMacroFileLock } = require('../../src/services/storage/macro_file_lock')

function makeStorage(backend, seed = {}, options = {}) {
  const root = backend === 'browser' ? '/macros' : '/home/macro'
  const files = new Map(Object.entries(seed).map(([id, value]) => [id, structuredClone(value)]))
  const dirs = new Set([''])
  for (const id of files.keys()) {
    const parts = id.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const logicalName = (id) => {
    const base = id.split('/').pop()
    if (backend === 'browser') return base.replace(/\.[^.]+$/, '')
    return base.replace(/\.json$/i, '')
  }
  const toId = (p) => String(p).replace(/\\/g, '/').replace(/^\/macros\/?/, '').replace(/^\/home\/macro\/?/, '').replace(/^\//, '')
  const fullPath = (id) => `${root}/${id}`
  const addFolder = (folder) => {
    const parts = String(folder || '').split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const storage = {
    files, dirs, root,
    isWin32Path: () => backend === 'xfile' && !!options.win32,
    getPathLib: () => path,
    dirPath: (dir) => dir === '/' ? root : `${root}/${String(dir).replace(/^\//, '')}`,
    filePath: (id) => `${root}/${toId(id)}`,
    relativePath: (id) => toId(id),
    async list(dir = '/') {
      const prefix = dir === '/' ? '' : toId(dir).replace(/\/$/, '')
      if (prefix && !dirs.has(prefix)) throw Object.assign(new Error('folder missing'), { code: 'folder-not-found' })
      const rows = []
      const seen = new Set()
      for (const d of dirs) {
        if (!d || path.dirname(d) !== (prefix || '.')) continue
        const id = d
        const name = d.split('/').pop()
        rows.push({ dir: prefix, name, relativePath: id, fullPath: fullPath(id), size: 0, isFile: false, isDirectory: true, lastModified: new Date(1) })
        seen.add(name)
      }
      for (const id of files.keys()) {
        if (path.dirname(id) !== (prefix || '.')) continue
        const name = logicalName(id)
        rows.push({ dir: prefix, name, relativePath: id, fullPath: fullPath(id), size: Buffer.byteLength(JSON.stringify(files.get(id))), isFile: true, isDirectory: false, lastModified: new Date(2) })
      }
      return rows.sort((a, b) => a.name.localeCompare(b.name))
    },
    async read(id) {
      const key = toId(id)
      if (!files.has(key)) throw new Error(`missing ${key}`)
      const record = files.get(key)
      return { name: logicalName(key), data: structuredClone(record.data || record) }
    },
    async stat(id) {
      const key = toId(id)
      return { size: Buffer.byteLength(JSON.stringify(files.get(key) || {})), lastModified: new Date(2), isFile: files.has(key) }
    },
    async ensureDirectory(folder) { addFolder(toId(folder)); return true },
    async write(filePath, decoded) {
      const logical = String(filePath).replace(/^\//, '')
      const id = backend === 'browser'
        ? (logical.toLowerCase().endsWith('.json') ? logical : `${logical}.json`)
        : logical.toLowerCase().endsWith('.js') || logical.toLowerCase().endsWith('.json') ? logical : `${logical}.json`
      addFolder(path.dirname(id) === '.' ? '' : path.dirname(id))
      files.set(id, { data: structuredClone(decoded.data || decoded) })
    },
    async rename(from, to) {
      const source = toId(from), target = toId(to)
      if (!files.has(source)) throw new Error(`missing source ${source}`)
      if (files.has(target)) throw new Error(`target exists ${target}`)
      addFolder(path.dirname(target) === '.' ? '' : path.dirname(target))
      files.set(target, files.get(source)); files.delete(source)
    },
    async fileExists(id) { return files.has(toId(id)) }
  }
  return storage
}

function makeBrowserPhysical(storage, log = []) {
  return {
    fullPathOf(id) { return `/macros/${id}` },
    async readDecoded(id) { log.push(['read', id]); return storage.read(id) },
    async statEntry(id) { log.push(['stat', id]); return storage.stat(id) },
    async existsExact(id) { log.push(['exists', id]); return storage.files.has(id) },
    async removeExact(id) { log.push(['remove', id]); storage.files.delete(id) },
    async writeDecodedExact(id, value) { log.push(['write', id]); storage.files.set(id, { data: structuredClone(value.data || value) }) },
    async renameExact(from, to) { log.push(['rename', from, to]); const v = storage.files.get(from); if (!v) throw new Error('missing'); storage.files.delete(from); storage.files.set(to, v) }
  }
}

const sha256Hex = async (text) => require('node:crypto').createHash('sha256').update(text).digest('hex')
const script = (value) => ({ data: { script: value, commands: [] } })
const classic = (name, commands = []) => ({ name, data: { commands } })

function makeOps(backend, seed, extra = {}) {
  const storage = makeStorage(backend, seed, extra)
  const physicalLog = []
  const physical = backend === 'browser' ? makeBrowserPhysical(storage, physicalLog) : null
  const removed = []
  const fakeTrash = {
    async putFile(args) { removed.push(args); storage.files.delete(args.originalStorageId); return { trashId: `x-${removed.length}` } },
    async list() { if (extra.failList) throw Object.assign(new Error('pending-native-op'), { code: 'pending-native-op' }); return { items: [], invalidCount: 0 } },
    async getUnknownOps() { return extra.unknownOps || [] },
    async restore() { return { restored: 'ok' } }
  }
  const browserTrash = backend === 'browser'
    ? createBrowserMacroTrash({ storage: extra.localStorage || { async get() { return {} }, async set() {} }, browserPhysical: physical, genId: () => 'trash-item-1', listMacroFiles: async () => (await ops.listPhysicalEntriesUnlocked()).files })
    : null
  const ops = createMacroFileOps({ macroStorage: storage, backend, browserPhysical: physical, trash: backend === 'xfile' ? fakeTrash : null, browserTrash, getNativeUnknownOps: extra.getNativeUnknownOps, sha256Hex, now: () => 100, genId: () => 'new-id', getRootIdentity: () => ({ namespace: 'macros', backend, home: '/home', macroRoot: '/home/macro' }) })
  return { ops, storage, physical, physicalLog, removed, fakeTrash }
}

test('XFile duplicate logical paths require an id; legacy script physical identity and revisions survive', async () => {
  const env = makeOps('xfile', { 'Foo.js': script('plain'), 'Foo.js.json': script('legacy') }, { win32: true })
  const listed = await env.ops.listFiles({})
  assert.equal(listed.files.length, 2)
  assert.equal(listed.files.every(file => file.ambiguous), true)
  await assert.rejects(env.ops.readFile({ path: 'Foo.js' }), { code: 'ambiguous-path' })
  const legacy = await env.ops.readFile({ id: 'Foo.js.json' })
  assert.equal(legacy.path, 'Foo.js')
  assert.equal(legacy.script, 'legacy')
  assert.match(legacy.revision, /^[a-f0-9]{64}$/)
  const updated = await env.ops.updateFile({ id: 'Foo.js.json', expectedRevision: legacy.revision, script: 'short' })
  assert.notEqual(updated.revision, legacy.revision)
  assert.equal((await env.ops.readFile({ id: 'Foo.js' })).script, 'plain')
  await assert.rejects(env.ops.updateFile({ id: 'Foo.js.json', expectedRevision: legacy.revision, script: 'stale' }), { code: 'stale-revision' })
  const moved = await env.ops.renameFile({ id: 'Foo.js.json', newName: 'Moved', expectedRevision: updated.revision })
  assert.equal(moved.id, 'Moved.js.json')
  assert.equal(moved.to, 'Moved.js')
  assert.equal((await env.ops.readFile({ id: moved.id })).script, 'short')
})

test('XFile rename failure after copy reports exact source and target existence', async () => {
  const env = makeOps('xfile', { 'Before.js': script('source') })
  const snapshot = await env.ops.readFile({ path: 'Before.js' })
  env.storage.rename = async (from, to) => {
    const source = String(from)
    const target = String(to)
    env.storage.files.set(target, structuredClone(env.storage.files.get(source)))
    throw new Error('copy succeeded; source remove failed')
  }
  await assert.rejects(env.ops.renameFile({ path: 'Before.js', newName: 'After', expectedRevision: snapshot.revision }), error => {
    assert.equal(error.code, 'rename-failed')
    assert.equal(error.sourceExists, true)
    assert.equal(error.targetExists, true)
    return true
  })
  assert.equal(env.storage.files.has('Before.js'), true)
  assert.equal(env.storage.files.has('After.js'), true)
})

test('rename failure reports a failed target existence probe as unknown, not absent', async () => {
  const env = makeOps('xfile', { 'Before.js': script('source') })
  const snapshot = await env.ops.readFile({ path: 'Before.js' })
  env.storage.rename = async (from, to) => {
    env.storage.files.set(String(to), structuredClone(env.storage.files.get(String(from))))
    throw new Error('source cleanup failed')
  }
  env.storage.fileExists = async id => {
    if (String(id) === 'After.js') throw new Error('target probe denied')
    return env.storage.files.has(String(id))
  }
  await assert.rejects(env.ops.renameFile({ path: 'Before.js', newName: 'After', expectedRevision: snapshot.revision }), error => {
    assert.equal(error.code, 'rename-failed')
    assert.equal(error.sourceExists, true)
    assert.equal(error.targetExists, null)
    assert.equal(error.targetProbeError, 'target probe denied')
    assert.equal(error.sourceProbeError, undefined)
    return true
  })
})

test('create_macro_file writes only inside the requested folder and resolves the physical id after storage write', async () => {
  const env = makeOps('xfile', {})
  await assert.rejects(env.ops.listFiles({ folder: 'missing' }), { code: 'folder-not-found' })
  const created = await env.ops.createFile({ name: 'My New Script.js', script: 'uiv.log(\'ok\')', folder: 'AI Generated/uat_test' })
  assert.equal(created.path, 'AI Generated/uat_test/My New Script.js')
  assert.equal(created.id, 'AI Generated/uat_test/My New Script.js')
  assert.equal((await env.ops.readFile({ id: created.id })).script, "uiv.log('ok')")
  await assert.rejects(env.ops.createFile({ name: 'My New Script', script: 'again', folder: 'AI Generated/uat_test' }), { code: 'already-exists' })
})

test('XFile classic updates refuse; rename recomputes classic revision and deletion uses Trash', async () => {
  const env = makeOps('xfile', { 'Group/Bar.json': classic('Bar', [{ cmd: 'open', target: 'https://example.test' }]) })
  const before = await env.ops.readFile({ path: 'Group/Bar' })
  await assert.rejects(env.ops.updateFile({ path: 'Group/Bar', expectedRevision: before.revision, script: 'not allowed' }), { code: 'classic-read-only' })
  const renamed = await env.ops.renameFile({ id: 'Group/Bar.json', newName: 'Baz', expectedRevision: before.revision })
  assert.equal(renamed.to, 'Group/Baz')
  assert.notEqual(renamed.revision, before.revision)
  const after = await env.ops.readFile({ path: 'Group/Baz' })
  assert.deepEqual(after.commands, before.commands)
  const deleted = await env.ops.deleteFile({ path: 'Group/Baz', expectedRevision: after.revision })
  assert.equal(deleted.trashId, 'x-1')
  assert.equal(env.removed[0].originalStorageId, 'Group/Baz.json')
  assert.equal(env.storage.files.has('Group/Baz.json'), false)
})

test('Browser exact physical ids distinguish Foo.js from legacy Foo.js.json and preserve the neighbor', async () => {
  const env = makeOps('browser', { 'Foo.js': script('raw-ish'), 'Foo.js.json': script('envelope') })
  const listed = await env.ops.listFiles({})
  assert.deepEqual(listed.files.map(x => x.path).sort(), ['Foo', 'Foo.js'])
  assert.equal(listed.files.some(x => x.ambiguous), false)
  const foo = await env.ops.readFile({ path: 'Foo' })
  const legacy = await env.ops.readFile({ path: 'Foo.js' })
  assert.equal(foo.id, 'Foo.js')
  assert.equal(legacy.id, 'Foo.js.json')
  const updated = await env.ops.updateFile({ id: foo.id, expectedRevision: foo.revision, script: 'much shorter' })
  assert.equal(updated.id, 'Foo.js')
  assert.equal(env.storage.files.get('Foo.js.json').data.script, 'envelope')
  await env.ops.renameFile({ id: 'Foo.js', newName: 'Bar', expectedRevision: updated.revision })
  assert.equal(env.storage.files.has('Bar.js'), true)
  assert.equal(env.storage.files.has('Foo.js.json'), true)
  assert.equal(env.physicalLog.every(row => row[1] !== undefined), true)
})

test('Browser logical collisions and case sensitivity are exact; Trash refuses quota and restores by id', async () => {
  const localData = { rpa_macro_trash_v1: { version: 1, items: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`old-${i}`, { trashId: `old-${i}`, state: 'clean', payload: {} }])) } }
  const localStorage = { async get(key) { return { [key]: localData[key] } }, async set(patch) { Object.assign(localData, patch) } }
  const env = makeOps('browser', { 'Foo.json': classic('Foo'), 'Foo.js': script('foo'), 'Foo.js.json': script('legacy'), 'foo.js.json': script('lower') }, { localStorage })
  await assert.rejects(env.ops.readFile({ path: 'Foo' }), { code: 'ambiguous-path' })
  assert.equal((await env.ops.readFile({ id: 'Foo.json' })).kind, 'classic')
  assert.equal((await env.ops.readFile({ path: 'Foo.js' })).script, 'legacy')
  assert.notEqual((await env.ops.readFile({ path: 'Foo.js' })).id, (await env.ops.readFile({ path: 'foo.js' })).id)
  const big = await env.ops.readFile({ id: 'Foo.js.json' })
  await assert.rejects(env.ops.deleteFile({ id: 'Foo.js.json', expectedRevision: big.revision }), { code: 'trash-full' })
  assert.equal(env.storage.files.has('Foo.js.json'), true)

  // A normal payload round-trips through exact physical id, leaving case-neighbor untouched.
  const smallData = {}
  const smallStorage = { async get(key) { return { [key]: smallData[key] } }, async set(patch) { Object.assign(smallData, patch) } }
  const smallEnv = makeOps('browser', { 'Foo.js': script('upper'), 'foo.js': script('lower') }, { localStorage: smallStorage })
  const snapshot = await smallEnv.ops.readFile({ id: 'Foo.js' })
  const deleted = await smallEnv.ops.deleteFile({ id: snapshot.id, expectedRevision: snapshot.revision })
  assert.equal(smallEnv.storage.files.has('Foo.js'), false)
  assert.equal(smallEnv.storage.files.get('foo.js').data.script, 'lower')
  const restored = await smallEnv.ops.restoreTrash({ trashId: deleted.trashId })
  assert.equal(restored.restored, 'Foo')
  assert.equal(smallEnv.storage.files.get('Foo.js').data.script, 'upper')
})

test('outer macro lock serializes competing revision writers; listTrash keeps journal evidence on native FS failure', async () => {
  const env = makeOps('xfile', { 'write.js': script('start') }, { failList: true, unknownOps: [{ opId: 'op', state: 'failed-unknown' }] })
  const initial = await env.ops.readFile({ path: 'write.js' })
  const outcomes = await Promise.allSettled([
    env.ops.updateFile({ path: 'write.js', script: 'writer one', expectedRevision: initial.revision }),
    env.ops.updateFile({ path: 'write.js', script: 'writer two', expectedRevision: initial.revision })
  ])
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1)
  assert.equal(outcomes.filter(x => x.status === 'rejected' && x.reason.code === 'stale-revision').length, 1)
  const trash = await env.ops.listTrash()
  assert.equal(trash.fsStatus, 'unavailable')
  assert.equal(trash.fsError, 'pending-native-op')
  assert.equal(trash.unknownOps[0].state, 'failed-unknown')

  const journalOnly = makeOps('xfile', {}, { unknownOps: [{ opId: 'still-uncertain', state: 'prepared' }] })
  const visible = await journalOnly.ops.listTrash()
  assert.equal(visible.fsStatus, 'ok')
  assert.equal(visible.unknownOps[0].opId, 'still-uncertain')
})

test('XFile listTrash reports fsStatus unavailable when the journal is malformed', async () => {
  const env = makeOps('xfile', {}, {
    getNativeUnknownOps: async () => { const e = new Error('malformed journal'); e.code = 'trash-journal-malformed'; throw e }
  })
  const listed = await env.ops.listTrash()
  assert.equal(listed.fsStatus, 'unavailable')
  assert.equal(listed.fsError, 'trash-journal-malformed')
  assert.equal(listed.unknownOps[0].error, 'trash-journal-malformed')
})

test('existing editor writer waits for the macro-file revision writer lock and then completes without nesting', async () => {
  const env = makeOps('xfile', { 'write.js': script('start') })
  const initial = await env.ops.readFile({ path: 'write.js' })
  let enteredWrite
  let allowWrite
  const writeEntered = new Promise(resolve => { enteredWrite = resolve })
  const writeGate = new Promise(resolve => { allowWrite = resolve })
  const originalWrite = env.storage.write.bind(env.storage)
  env.storage.write = async (id, value) => {
    if (value && value.data && value.data.script === 'tool-write') {
      enteredWrite()
      await writeGate
    }
    return originalWrite(id, value)
  }

  const fileToolWrite = env.ops.updateFile({ path: 'write.js', expectedRevision: initial.revision, script: 'tool-write' })
  await writeEntered
  let editorWriterStarted = false
  const editorWriter = withMacroFileLock(async () => {
    editorWriterStarted = true
    await originalWrite('write.js', script('editor-write'))
  })
  await Promise.resolve()
  assert.equal(editorWriterStarted, false)
  allowWrite()
  await Promise.all([fileToolWrite, editorWriter])
  assert.equal(editorWriterStarted, true)
  assert.equal((await env.ops.readFile({ path: 'write.js' })).script, 'editor-write')

  // Public lock wrapper is entered once; its unlocked body runs directly,
  // avoiding a non-reentrant Web Lock reacquisition.
  let bodyRan = false
  await withMacroFileLock(async () => { bodyRan = true })
  assert.equal(bodyRan, true)
})

test('Browser Trash reports native journal uncertainty and refuses restore while an XFile op is prepared', async () => {
  const data = {
    [JOURNAL_KEY]: { version: 1, ops: { op: { opId: 'op', namespace: 'macros', trashId: 'native-trash', kind: 'file', state: 'prepared', originalPath: 'Foo.js' }, malformed: null } },
    rpa_macro_trash_v1: { version: 1, items: { browser: { version: 1, trashId: 'browser', originalStorageId: 'Foo.js', originalPath: 'Foo', name: 'Foo', kind: 'js', deletedAt: 1, payload: script('payload'), state: 'clean' } } }
  }
  const localStorage = { async get(key) { return { [key]: data[key] } }, async set(patch) { Object.assign(data, patch) } }
  const env = makeOps('browser', {}, { localStorage, getNativeUnknownOps: () => getJournalUnknownOps(localStorage) })
  const listed = await env.ops.listTrash()
  assert.equal(listed.fsStatus, 'ok')
  assert.equal(listed.unknownOps.length, 2)
  assert.equal(listed.unknownOps[0].state, 'prepared')
  assert.equal(listed.unknownOps[1].state, 'unknown')
  await assert.rejects(env.ops.restoreTrash({ trashId: 'browser' }), { code: 'trash-uncertain' })
  assert.equal(env.storage.files.has('Foo.js'), false)
  assert.ok(data.rpa_macro_trash_v1.items.browser)
})

test('Browser Trash quota failure leaves the original and existing Trash untouched', async () => {
  const data = { rpa_macro_trash_v1: { version: 1, items: { old: { payload: 'keep', state: 'clean' } } } }
  const storage = { async get(key) { return { [key]: data[key] } }, async set() { throw new Error('quota') } }
  const physical = { async existsExact() { return true }, async removeExact() { throw new Error('must not delete') }, async writeDecodedExact() {}, fullPathOf(id) { return `/macros/${id}` } }
  const trash = createBrowserMacroTrash({ storage, browserPhysical: physical, genId: () => 'new' })
  await assert.rejects(trash.put({ originalStorageId: 'x.js.json', originalPath: 'x.js', name: 'x.js', kind: 'js', payload: script('new') }), { code: 'trash-quota-failed' })
  assert.equal(data.rpa_macro_trash_v1.items.old.payload, 'keep')

  const uncertainData = {}
  const uncertainStorage = { async get(key) { return { [key]: uncertainData[key] } }, async set(patch) { Object.assign(uncertainData, patch) } }
  const uncertainPhysical = { async existsExact() { return true }, async removeExact() { throw new Error('native timeout') }, async writeDecodedExact() {}, fullPathOf(id) { return `/macros/${id}` } }
  const uncertainTrash = createBrowserMacroTrash({ storage: uncertainStorage, browserPhysical: uncertainPhysical, genId: () => 'uncertain' })
  await assert.rejects(uncertainTrash.put({ originalStorageId: 'x.js.json', originalPath: 'x.js', name: 'x.js', kind: 'js', payload: script('safe copy') }), /native timeout/)
  assert.equal(uncertainData.rpa_macro_trash_v1.items.uncertain.state, 'uncertain')
  assert.equal((await uncertainTrash.getUnknownOps())[0].state, 'uncertain')
  await assert.rejects(uncertainTrash.restore('uncertain'), { code: 'trash-uncertain' })
})
