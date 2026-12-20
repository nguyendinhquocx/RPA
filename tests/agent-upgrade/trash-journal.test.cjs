'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path').posix
const { createFileTrash, JOURNAL_KEY, rootMatches, getJournalUnknownOps } = require('../../src/services/storage/trash/file_trash')

function makeStorage() {
  const data = {}
  return {
    data,
    async get(key) { return { [key]: data[key] } },
    async set(patch) { Object.assign(data, patch) }
  }
}

function makeFs() {
  const dirs = new Set(['/'])
  const files = new Map()
  const normalize = (p) => path.normalize(p)
  const ensure = (dir) => {
    dir = normalize(dir)
    if (dirs.has(dir)) return
    const parent = path.dirname(dir)
    if (parent !== dir) ensure(parent)
    dirs.add(dir)
  }
  return {
    dirs, files,
    async ensureDir({ path: p }) { ensure(p); return true },
    async directoryExists({ path: p }) { return dirs.has(normalize(p)) },
    async fileExists({ path: p }) { return files.has(normalize(p)) },
    async writeAllText({ path: p, content }) { ensure(path.dirname(normalize(p))); files.set(normalize(p), String(content)); return true },
    async readAllText({ path: p }) { const key = normalize(p); if (!files.has(key)) throw new Error('missing file'); return { errorCode: 0, content: files.get(key) } },
    async getEntries({ path: p }) {
      const dir = normalize(p)
      if (!dirs.has(dir)) throw new Error('missing directory')
      const names = new Map()
      for (const d of dirs) {
        if (d === dir || path.dirname(d) !== dir) continue
        names.set(path.basename(d), { name: path.basename(d), isDirectory: true })
      }
      for (const f of files.keys()) if (path.dirname(f) === dir) names.set(path.basename(f), { name: path.basename(f), isDirectory: false })
      return { errorCode: 0, entries: [...names.values()] }
    },
    async moveFile({ sourcePath, targetPath }) {
      const source = normalize(sourcePath), target = normalize(targetPath)
      if (!files.has(source)) throw new Error(`missing source ${source}`)
      if (files.has(target)) throw new Error(`target exists ${target}`)
      if (!dirs.has(path.dirname(target))) throw new Error(`missing target dir ${path.dirname(target)}`)
      files.set(target, files.get(source)); files.delete(source); return true
    },
    async removeDirectory({ path: p }) {
      const dir = normalize(p)
      if ([...dirs].some(d => d !== dir && path.dirname(d) === dir) || [...files.keys()].some(f => path.dirname(f) === dir)) return false
      dirs.delete(dir); return true
    },
    async deleteFile({ path: p }) { files.delete(normalize(p)); return true }
  }
}

function makeTrash({ storage = makeStorage(), fs = makeFs(), currentIdentity, genId, listMacroFiles, now } = {}) {
  let identity = currentIdentity || { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }
  const trash = createFileTrash({ storage, fs, path, join: path.join.bind(path), sep: '/', resolveRootIdentity: (ns) => ns === 'skills'
    ? { namespace: 'skills', backend: 'xfile', home: identity.home, macroRoot: identity.macroRoot }
    : identity, genId: genId || (() => 'trash-0001'), listMacroFiles, now: now || (() => 1000) })
  return { trash, storage, fs, setIdentity(value) { identity = value } }
}

test('malformed Trash journals fail closed without prune or mutation overwriting evidence', async () => {
  const malformedValues = [
    { version: 2, ops: {} },
    { version: 1, ops: [] },
    'corrupt journal'
  ]
  for (const malformed of malformedValues) {
    const storage = makeStorage()
    storage.data[JOURNAL_KEY] = malformed
    let writes = 0
    const originalSet = storage.set.bind(storage)
    storage.set = async patch => { writes++; return originalSet(patch) }
    const env = makeTrash({ storage, genId: () => 'must-not-write' })
    env.fs.dirs.add('/home'); env.fs.dirs.add('/home/macro')
    env.fs.files.set('/home/macro/source.js', 'source')
    const before = JSON.stringify(storage.data[JOURNAL_KEY])

    await assert.rejects(env.trash.pruneCleanOps(), { code: 'trash-journal-malformed' })
    await assert.rejects(env.trash.putFile({
      namespace: 'macros', sourcePath: '/home/macro/source.js',
      rootIdentity: { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' },
      originalPath: 'source.js', originalStorageId: 'source.js', kind: 'js'
    }), { code: 'trash-journal-malformed' })
    await assert.rejects(env.trash.restore('missing'), { code: 'trash-journal-malformed' })
    await assert.rejects(getJournalUnknownOps(storage), { code: 'trash-journal-malformed' })
    assert.equal(writes, 0)
    assert.equal(JSON.stringify(storage.data[JOURNAL_KEY]), before)
    assert.equal(env.fs.files.get('/home/macro/source.js'), 'source')
  }
})

test('absent and valid empty Trash journals retain normal empty behavior', async () => {
  const absent = makeTrash()
  assert.deepEqual(await getJournalUnknownOps(absent.storage), [])
  assert.deepEqual(await absent.trash.readJournal(), { version: 1, ops: {} })
  assert.deepEqual(absent.storage.data[JOURNAL_KEY], { version: 1, ops: {} })

  const clean = makeTrash()
  clean.storage.data[JOURNAL_KEY] = { version: 1, ops: {} }
  const before = JSON.stringify(clean.storage.data[JOURNAL_KEY])
  assert.deepEqual(await getJournalUnknownOps(clean.storage), [])
  assert.deepEqual(await clean.trash.readJournal(), { version: 1, ops: {} })
  assert.equal(JSON.stringify(clean.storage.data[JOURNAL_KEY]), before)
})

test('file Trash persists physical ids and restores XFile collision entries after a fresh instance', async () => {
  const env = makeTrash({ genId: (() => { let i = 0; return () => `trash-${++i}` })() })
  const { fs, storage } = env
  const root = '/home/macro'
  fs.dirs.add(root); fs.dirs.add('/home')
  fs.files.set(`${root}/Foo.js`, 'plain script bytes')
  fs.files.set(`${root}/Foo.js.json`, '{"Script":"legacy"}')
  const listing = async () => [
    ...(fs.files.has(`${root}/Foo.js`) ? [{ id: 'Foo.js', path: 'Foo.js' }] : []),
    ...(fs.files.has(`${root}/Foo.js.json`) ? [{ id: 'Foo.js.json', path: 'Foo.js' }] : [])
  ]
  const first = makeTrash({ storage, fs, genId: (() => { let i = 0; return () => `collision-${++i}` })(), listMacroFiles: listing })
  const one = await first.trash.putFile({ namespace: 'macros', sourcePath: `${root}/Foo.js`, rootIdentity: { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: root }, originalPath: 'Foo.js', originalStorageId: 'Foo.js', kind: 'js' })
  const two = await first.trash.putFile({ namespace: 'macros', sourcePath: `${root}/Foo.js.json`, rootIdentity: { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: root }, originalPath: 'Foo.js', originalStorageId: 'Foo.js.json', kind: 'js' })
  assert.equal(fs.files.has(`${root}/Foo.js`), false)

  const reloaded = createFileTrash({ storage, fs, path, join: path.join.bind(path), sep: '/', resolveRootIdentity: () => ({ namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: root }), listMacroFiles: listing, genId: () => 'unused' })
  const listed = await reloaded.list('macros')
  assert.deepEqual(listed.items.map(x => x.originalStorageId).sort(), ['Foo.js', 'Foo.js.json'])
  assert.equal(JSON.parse(fs.files.get(`/home/.rpa-trash/macros/${one.trashId}/meta.json`)).originalStorageId, 'Foo.js')
  await reloaded.restore(one.trashId)
  await reloaded.restore(two.trashId)
  assert.equal(fs.files.get(`${root}/Foo.js`), 'plain script bytes')
  assert.equal(fs.files.get(`${root}/Foo.js.json`), '{"Script":"legacy"}')
  assert.equal(storage.data[JOURNAL_KEY].ops && Object.keys(storage.data[JOURNAL_KEY].ops).length, 0)
})

test('restore by trash id succeeds for an item beyond the 100-row list cap', async () => {
  let nextId = 0
  let clock = 1000
  const env = makeTrash({ genId: () => `page-${++nextId}`, now: () => ++clock })
  const { fs, trash } = env
  fs.dirs.add('/home'); fs.dirs.add('/home/macro')
  const identity = { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }
  let oldestId
  for (let index = 0; index < 101; index++) {
    const storageId = `file-${String(index).padStart(3, '0')}.js`
    const sourcePath = `/home/macro/${storageId}`
    fs.files.set(sourcePath, `content-${index}`)
    const saved = await trash.putFile({ namespace: 'macros', sourcePath, rootIdentity: identity, originalPath: storageId, originalStorageId: storageId, kind: 'js' })
    if (index === 0) oldestId = saved.trashId
  }
  const listing = await trash.list('macros')
  assert.equal(listing.total, 101)
  assert.equal(listing.items.length, 100)
  assert.equal(listing.items.some(item => item.trashId === oldestId), false)
  assert.deepEqual(await trash.restore(oldestId), { restored: 'file-000.js' })
  assert.equal(fs.files.get('/home/macro/file-000.js'), 'content-0')
})

test('tree restore looks up metadata directly beyond the 100-row list cap', async () => {
  let nextId = 0
  let clock = 2000
  const env = makeTrash({ genId: () => `tree-page-${++nextId}`, now: () => ++clock, currentIdentity: { namespace: 'skills', backend: 'xfile', home: '/home', macroRoot: '/home/macro' } })
  const { fs, trash } = env
  fs.dirs.add('/home'); fs.dirs.add('/home/skills')
  let oldestId
  for (let index = 0; index < 101; index++) {
    const name = `tree-${String(index).padStart(3, '0')}`
    const sourceDir = `/home/skills/${name}`
    fs.dirs.add(sourceDir)
    fs.files.set(`${sourceDir}/entry.txt`, `content-${index}`)
    const saved = await trash.putTree({
      namespace: 'skills', sourceDir, originalPath: `skills/${name}`,
      rootIdentity: { namespace: 'skills', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }
    })
    if (index === 0) oldestId = saved.trashId
  }

  const listing = await trash.list('skills')
  assert.equal(listing.total, 101)
  assert.equal(listing.items.length, 100)
  assert.equal(listing.items.some(item => item.trashId === oldestId), false)
  assert.deepEqual(await trash.restoreTree(oldestId), { restored: 'skills/tree-000' })
  assert.equal(fs.files.get('/home/skills/tree-000/entry.txt'), 'content-0')
  await assert.rejects(trash.restoreTree('tree-does-not-exist'), { code: 'not-found' })
})

test('restoreTree passes its home guard into clean-op prune cleanup before native delete', async () => {
  const env = makeTrash({ currentIdentity: { namespace: 'skills', backend: 'xfile', home: '/home', macroRoot: '/home/macro' } })
  const residueDir = '/home/.rpa-trash/skills/old-root-residue'
  const residuePath = `${residueDir}/meta.json`
  await env.fs.ensureDir({ path: residueDir })
  env.fs.files.set(residuePath, 'keep until root is verified')
  env.storage.data[JOURNAL_KEY] = { version: 1, ops: {
    old: { opId: 'old', namespace: 'skills', trashId: 'old-root-residue', kind: 'tree', state: 'restored', trashDir: residueDir }
  } }
  let nativeDeletes = 0
  const originalDelete = env.fs.deleteFile.bind(env.fs)
  env.fs.deleteFile = async args => { nativeDeletes++; return originalDelete(args) }
  const guardError = Object.assign(new Error('home-changed'), { code: 'home-changed' })

  await assert.rejects(env.trash.restoreTree('missing-tree', { guard: () => { throw guardError } }), { code: 'home-changed' })
  assert.equal(nativeDeletes, 0)
  assert.equal(env.fs.files.get(residuePath), 'keep until root is verified')
  // The rejected cleanup must not forget the op: journal keeps it for a later retry.
  assert.equal(env.storage.data[JOURNAL_KEY].ops.old.state, 'restored')
  await env.trash.pruneCleanOps(async () => true)
  assert.equal(env.storage.data[JOURNAL_KEY].ops.old, undefined)
  assert.equal(env.fs.files.has(residuePath), false)
})

test('guarded prune propagates native cleanup failure and keeps the journal op for retry', async () => {
  const env = makeTrash({ currentIdentity: { namespace: 'skills', backend: 'xfile', home: '/home', macroRoot: '/home/macro' } })
  const residueDir = '/home/.rpa-trash/skills/native-failure-residue'
  const residuePath = `${residueDir}/meta.json`
  await env.fs.ensureDir({ path: residueDir })
  env.fs.files.set(residuePath, 'residue')
  env.storage.data[JOURNAL_KEY] = { version: 1, ops: { old: { opId: 'old', namespace: 'skills', trashId: 'native-failure-residue', kind: 'tree', state: 'restored', trashDir: residueDir } } }
  const originalDelete = env.fs.deleteFile.bind(env.fs)
  let failDelete = true
  env.fs.deleteFile = async args => { if (failDelete) throw new Error('native-delete-failed'); return originalDelete(args) }
  await assert.rejects(env.trash.pruneCleanOps(async () => true), /native-delete-failed/)
  assert.equal(env.storage.data[JOURNAL_KEY].ops.old.state, 'restored')
  assert.equal(env.fs.files.get(residuePath), 'residue')
  failDelete = false
  await env.trash.pruneCleanOps(async () => true)
  assert.equal(env.storage.data[JOURNAL_KEY].ops.old, undefined)
  assert.equal(env.fs.files.has(residuePath), false)
})

test('guarded prune treats a false native delete result as failure and keeps the journal op', async () => {
  const env = makeTrash({ currentIdentity: { namespace: 'skills', backend: 'xfile', home: '/home', macroRoot: '/home/macro' } })
  const residueDir = '/home/.rpa-trash/skills/false-delete-residue'
  const residuePath = `${residueDir}/meta.json`
  await env.fs.ensureDir({ path: residueDir })
  env.fs.files.set(residuePath, 'residue')
  env.storage.data[JOURNAL_KEY] = { version: 1, ops: { old: { opId: 'old', namespace: 'skills', trashId: 'false-delete-residue', kind: 'tree', state: 'restored', trashDir: residueDir } } }
  const originalDelete = env.fs.deleteFile.bind(env.fs)
  let returnFalse = true
  env.fs.deleteFile = async args => { if (returnFalse) return false; return originalDelete(args) }
  await assert.rejects(env.trash.pruneCleanOps(async () => true), { code: 'native-operation-failed' })
  assert.equal(env.storage.data[JOURNAL_KEY].ops.old.state, 'restored')
  assert.equal(env.fs.files.get(residuePath), 'residue')
  returnFalse = false
  await env.trash.pruneCleanOps(async () => true)
  assert.equal(env.storage.data[JOURNAL_KEY].ops.old, undefined)
  assert.equal(env.fs.files.has(residuePath), false)
})

test('unresolved journal op blocks restore; clean committed residue is pruned without deleting its Trash item', async () => {
  const env = makeTrash({ genId: (() => { let i = 0; return () => `uncertain-${++i}` })() })
  const { trash, fs, storage } = env
  fs.dirs.add('/home'); fs.dirs.add('/home/macro')
  fs.files.set('/home/macro/a.js', 'A')
  let failMove = true
  const originalMove = fs.moveFile.bind(fs)
  fs.moveFile = async (args) => { if (failMove) throw new Error('native-timeout'); return originalMove(args) }
  await assert.rejects(trash.putFile({ namespace: 'macros', sourcePath: '/home/macro/a.js', rootIdentity: { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }, originalPath: 'a.js', originalStorageId: 'a.js', kind: 'js' }), /native-timeout/)
  assert.equal((await trash.getUnknownOps())[0].state, 'failed-unknown')
  await assert.rejects(trash.restore('uncertain-1'), { code: 'trash-uncertain' })

  // A committed entry can remain if the process dies before removing it.
  const env2 = makeTrash({ genId: () => 'committed-1' })
  env2.fs.dirs.add('/home'); env2.fs.dirs.add('/home/macro')
  env2.fs.files.set('/home/macro/b.js', 'B')
  const storage2 = env2.storage
  const originalSet = storage2.set.bind(storage2)
  let refuseJournalDelete = true
  storage2.set = async (patch) => {
    const next = patch[JOURNAL_KEY]
    if (refuseJournalDelete && next && Object.keys(next.ops || {}).length === 0 && storage2.data[JOURNAL_KEY]?.ops?.['op_committed-1']?.state === 'committed') {
      refuseJournalDelete = false
      throw new Error('simulated crash after commit')
    }
    return originalSet(patch)
  }
  const item = await env2.trash.putFile({ namespace: 'macros', sourcePath: '/home/macro/b.js', rootIdentity: { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }, originalPath: 'b.js', originalStorageId: 'b.js', kind: 'js' })
  assert.deepEqual(await env2.trash.getUnknownOps(), [])
  assert.equal((await env2.trash.list('macros')).items.some(x => x.trashId === item.trashId), true)
  await env2.trash.restore(item.trashId)
  assert.equal(env2.fs.files.get('/home/macro/b.js'), 'B')
})

test('tree Trash survives reload, root identity is namespace-scoped, and guard failure leaves partial state without cleanup', async () => {
  const storage = makeStorage(), fs = makeFs()
  const home = '/home'
  fs.dirs.add(home); fs.dirs.add('/home/skills'); fs.dirs.add('/home/skills/pack'); fs.dirs.add('/home/skills/pack/nested')
  fs.files.set('/home/skills/pack/a.txt', 'A')
  fs.files.set('/home/skills/pack/nested/b.txt', 'B')
  let id = 0
  const env = makeTrash({ storage, fs, currentIdentity: { namespace: 'skills', backend: 'xfile', home, macroRoot: '/home/macro' }, genId: () => `tree-${++id}` })
  const result = await env.trash.putTree({ namespace: 'skills', sourceDir: '/home/skills/pack', originalPath: 'skills/pack', rootIdentity: { namespace: 'skills', backend: 'xfile', home, macroRoot: '/home/macro' } })
  assert.equal(await fs.directoryExists({ path: '/home/skills/pack' }), false)
  const reload = createFileTrash({ storage, fs, path, join: path.join.bind(path), sep: '/', resolveRootIdentity: () => ({ namespace: 'skills', backend: 'xfile', home, macroRoot: '/home/another-macro' }), genId: () => 'unused' })
  const list = await reload.list('skills')
  assert.equal(list.items[0].trashId, result.trashId)
  await reload.restoreTree(result.trashId)
  assert.equal(fs.files.get('/home/skills/pack/a.txt'), 'A')
  assert.equal(fs.files.get('/home/skills/pack/nested/b.txt'), 'B')

  const identity = { namespace: 'skills', backend: 'xfile', home, macroRoot: '/home/macro' }
  assert.equal(rootMatches(identity, { ...identity, macroRoot: '/home/elsewhere' }, 'skills'), true)
  assert.equal(rootMatches(identity, { ...identity, home: '/other' }, 'skills'), false)
  assert.equal(rootMatches({ ...identity, namespace: 'macros' }, identity, 'skills'), false)

  // Crash after the tree has been verified and committed, but before journal
  // deletion: pruning must keep the payload so restore remains possible.
  const cleanStorage = makeStorage(), cleanFs = makeFs()
  cleanFs.dirs.add('/home'); cleanFs.dirs.add('/home/skills'); cleanFs.dirs.add('/home/skills/clean')
  cleanFs.files.set('/home/skills/clean/only.txt', 'retained')
  const cleanIdentity = { namespace: 'skills', backend: 'xfile', home, macroRoot: '/home/macro' }
  const cleanEnv = makeTrash({ storage: cleanStorage, fs: cleanFs, currentIdentity: cleanIdentity, genId: () => 'tree-committed' })
  const realSet = cleanStorage.set.bind(cleanStorage)
  let crashAfterCommit = true
  cleanStorage.set = async (patch) => {
    const next = patch[JOURNAL_KEY]
    if (crashAfterCommit && next && Object.keys(next.ops || {}).length === 0 && cleanStorage.data[JOURNAL_KEY]?.ops?.['op_tree-committed']?.state === 'committed') {
      crashAfterCommit = false
      throw new Error('simulated post-commit crash')
    }
    return realSet(patch)
  }
  const cleanItem = await cleanEnv.trash.putTree({ namespace: 'skills', sourceDir: '/home/skills/clean', originalPath: 'skills/clean', rootIdentity: cleanIdentity })
  assert.deepEqual(await cleanEnv.trash.getUnknownOps(), [])
  assert.equal((await cleanEnv.trash.list('skills')).items.some(item => item.trashId === cleanItem.trashId), true)
  await cleanEnv.trash.restoreTree(cleanItem.trashId)
  assert.equal(cleanFs.files.get('/home/skills/clean/only.txt'), 'retained')

  fs.dirs.add('/home/skills/partial')
  fs.files.set('/home/skills/partial/one.txt', 'one')
  fs.files.set('/home/skills/partial/two.txt', 'two')
  let guards = 0
  await assert.rejects(env.trash.putTree({ namespace: 'skills', sourceDir: '/home/skills/partial', originalPath: 'skills/partial', rootIdentity: identity, guard: () => { if (++guards === 6) throw Object.assign(new Error('home-changed'), { code: 'home-changed' }) } }), /home-changed/)
  const unknown = await env.trash.getUnknownOps()
  assert.equal(unknown.some(op => op.state === 'failed-unknown'), true)
  assert.equal(await fs.fileExists({ path: '/home/skills/partial/one.txt' }), false)
  assert.equal(await fs.directoryExists({ path: '/home/.rpa-trash/skills/tree-2' }), true)
  await assert.rejects(env.trash.restoreTree('tree-2'), { code: 'trash-uncertain' })
})

test('putTree rechecks its guard immediately before writing metadata after mkdir', async () => {
  const env = makeTrash({ genId: () => 'guarded-tree' })
  const { fs, trash } = env
  fs.dirs.add('/home'); fs.dirs.add('/home/skills'); fs.dirs.add('/home/skills/guarded')
  fs.files.set('/home/skills/guarded/entry.txt', 'keep')
  const identity = { namespace: 'skills', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }
  let checks = 0
  await assert.rejects(trash.putTree({ namespace: 'skills', sourceDir: '/home/skills/guarded', originalPath: 'skills/guarded', rootIdentity: identity, guard: () => {
    checks++
    if (checks === 2) throw Object.assign(new Error('home-changed'), { code: 'home-changed' })
  } }), { code: 'home-changed' })
  assert.equal(checks, 2)
  assert.equal(fs.files.has('/home/.rpa-trash/skills/guarded-tree/meta.json'), false)
  assert.equal(fs.files.has('/home/skills/guarded/entry.txt'), true)
})

test('macro-root identity changes reject restore while still listing the retained Trash item', async () => {
  const env = makeTrash({ genId: () => 'root-change-1' })
  env.fs.dirs.add('/home'); env.fs.dirs.add('/home/macro'); env.fs.files.set('/home/macro/a.js', 'A')
  const original = { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }
  const item = await env.trash.putFile({ namespace: 'macros', sourcePath: '/home/macro/a.js', rootIdentity: original, originalPath: 'a.js', originalStorageId: 'a.js', kind: 'js' })
  env.setIdentity({ ...original, macroRoot: '/home/new-macro' })
  assert.equal((await env.trash.list('macros')).items.some(row => row.trashId === item.trashId), true)
  await assert.rejects(env.trash.restore(item.trashId), { code: 'trash-root-mismatch' })
})

test('restore detects physical conflict and list skips malformed/orphaned entries', async () => {
  const env = makeTrash({ genId: () => 'conflict-1' })
  env.fs.dirs.add('/home'); env.fs.dirs.add('/home/macro'); env.fs.files.set('/home/macro/a.js', 'A')
  const item = await env.trash.putFile({ namespace: 'macros', sourcePath: '/home/macro/a.js', rootIdentity: { namespace: 'macros', backend: 'xfile', home: '/home', macroRoot: '/home/macro' }, originalPath: 'a.js', originalStorageId: 'a.js', kind: 'js' })
  env.fs.files.set('/home/macro/a.js', 'new')
  await assert.rejects(env.trash.restore(item.trashId), { code: 'restore-conflict' })
  // Empty residue dir with no meta.json (completed restore) is skipped, not invalid.
  env.fs.dirs.add('/home/.rpa-trash/macros/orphan-1')
  let listing = await env.trash.list('macros')
  assert.equal(listing.items.length, 1)
  assert.equal(listing.invalidCount, 0)
  // A dir whose meta.json is malformed still counts as invalid.
  env.fs.dirs.add('/home/.rpa-trash/macros/broken-1')
  env.fs.files.set('/home/.rpa-trash/macros/broken-1/meta.json', 'not-json')
  listing = await env.trash.list('macros')
  assert.equal(listing.invalidCount, 1)
  // Payload without metadata is NOT residue: keep it on disk and report invalid.
  env.fs.dirs.add('/home/.rpa-trash/macros/payload-orphan-1')
  env.fs.files.set('/home/.rpa-trash/macros/payload-orphan-1/payload.js', 'precious')
  listing = await env.trash.list('macros')
  assert.equal(listing.invalidCount, 2)
  assert.equal(env.fs.files.get('/home/.rpa-trash/macros/payload-orphan-1/payload.js'), 'precious')
  // Empty dir owned by an in-flight journal op: leave it completely alone.
  env.fs.dirs.add('/home/.rpa-trash/macros/active-1')
  env.storage.data[JOURNAL_KEY] = { version: 1, ops: { 'op-active-1': { opId: 'op-active-1', namespace: 'macros', trashId: 'active-1', kind: 'file', state: 'prepared', trashDir: '/home/.rpa-trash/macros/active-1' } } }
  listing = await env.trash.list('macros')
  assert.equal(listing.invalidCount, 2)
  assert.equal(env.fs.dirs.has('/home/.rpa-trash/macros/active-1'), true)
})

test('list counts a directory invalid when the residue emptiness re-check fails', async () => {
  const env = makeTrash()
  await env.fs.ensureDir({ path: '/home/.rpa-trash/macros/flaky-1' })
  const originalGetEntries = env.fs.getEntries.bind(env.fs)
  let calls = 0
  env.fs.getEntries = async (args) => {
    if (String(args.path).replace(/\\/g, '/').endsWith('/macros/flaky-1')) { calls++; if (calls === 2) throw new Error('readEntries transient failure') }
    return originalGetEntries(args)
  }
  const listing = await env.trash.list('macros')
  assert.equal(listing.items.length, 0)
  assert.equal(listing.invalidCount, 1)
  assert.equal(await env.fs.directoryExists({ path: '/home/.rpa-trash/macros/flaky-1' }), true)
})
