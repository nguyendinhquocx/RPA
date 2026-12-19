'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createBrowserEscape } = require('../../src/services/storage/fresh/browser-escape.js')
const { createJournalRecovery, TX_KEY } = require('../../src/services/storage/fresh/journal-recovery.js')
const { fifoLocks } = require('./fifo-locks.cjs')
const { createNativeMutation } = require('../../src/services/storage/fresh/native-mutation.js')
const Q = 'rpa_xfile_quarantine_v1'
const oldConfig = { storageMode: 'xfile', theme: 'dark', macroDir: 'macro' }
const oldXfile = { rootDir: '/fixture/old' }
const home = () => ({ schema: 1, txId: 'home-1', token: 'home-token', kind: 'home-save', phase: 'native-uncertain', startedAt: 1,
  keys: {
    config: { before: { present: true, value: oldConfig }, target: { present: true, value: { ...oldConfig, macroDir: 'new-macro' } } },
    xfile: { before: { present: true, value: oldXfile }, target: { present: true, value: { rootDir: '/fixture/new' } } }
  }
})
function fixture (crashAfter = Infinity) {
  const state = { [TX_KEY]: structuredClone(home()), config: structuredClone(oldConfig), xfile: structuredClone(oldXfile) }
  const locks = fifoLocks()
  let count = 0
  const crash = () => { if (++count === crashAfter) throw new Error('crash after write') }
  const storage = {
    async get (key) { return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async set (key, value) { state[key] = structuredClone(value); crash() },
    async remove (key) { delete state[key]; crash() }
  }
  return { state, locks, storage }
}

test('home uncertainty can escape to Browser; old journal is quarantined without touching XFile', async () => {
  const f = fixture()
  await createBrowserEscape(f).escapeHome()
  assert.equal(f.state.config.storageMode, 'browser')
  assert.deepEqual(f.state.xfile, oldXfile)
  assert.deepEqual(f.state[Q].homeJournal, home())
  assert.equal(TX_KEY in f.state, false)
})

test('restart after each escape write preserves Home evidence and reaches Browser', async () => {
  for (let n = 1; n <= 4; n++) {
    const f = fixture(n)
    await assert.rejects(createBrowserEscape(f).escapeHome(), /crash after write/)
    const resumed = fixture()
    for (const k of Object.keys(resumed.state)) delete resumed.state[k]
    Object.assign(resumed.state, structuredClone(f.state))
    await createJournalRecovery(resumed).recover()
    assert.equal(resumed.state.config.storageMode, 'browser')
    assert.deepEqual(resumed.state.xfile, oldXfile)
    assert.deepEqual(resumed.state[Q].homeJournal, home())
    assert.equal(TX_KEY in resumed.state, false)
  }
})

test('escape works from Browser mode and preserves a pending native marker', async () => {
  const f = fixture()
  f.state.config.storageMode = 'browser'
  f.state[TX_KEY].keys.config.before.value.storageMode = 'browser'
  f.state.rpa_storage_native_ops_v1 = { existing: { ownerToken: 'existing' } }
  const pending = structuredClone(f.state.rpa_storage_native_ops_v1)
  await createBrowserEscape(f).escapeHome()
  assert.equal(f.state.config.storageMode, 'browser')
  assert.deepEqual(f.state.rpa_storage_native_ops_v1, pending)
  assert.deepEqual(f.state.xfile, oldXfile)
})

test('fresh authority is switched to Browser with user source and recovered at each crash boundary', async () => {
  for (let boundary = 1; boundary <= 5; boundary++) {
    const f = fixture(boundary)
    f.state.rpa_storage_authority_v1 = { state: 'decided', decision: 'xfile', source: 'fresh-auto', profileFresh: true, token: 'fresh-token', decidedAt: 1 }
    await assert.rejects(createBrowserEscape(f).escapeHome(), /crash after write/)
    const resumed = fixture()
    for (const k of Object.keys(resumed.state)) delete resumed.state[k]
    Object.assign(resumed.state, structuredClone(f.state))
    await createJournalRecovery(resumed).recover()
    assert.equal(resumed.state.config.storageMode, 'browser')
    assert.equal(resumed.state.rpa_storage_authority_v1.decision, 'browser')
    assert.equal(resumed.state.rpa_storage_authority_v1.source, 'user')
    assert.equal(resumed.state.rpa_storage_authority_v1.token, 'fresh-token')
    assert.deepEqual(resumed.state[Q].homeJournal, home())
    assert.deepEqual(resumed.state.xfile, oldXfile)
  }
})

test('recovery rejects escape journal that omits an existing authority', async () => {
  const f = fixture(1)
  f.state.rpa_storage_authority_v1 = { state: 'decided', decision: 'xfile', source: 'fresh-auto', profileFresh: true, token: 'fresh-token', decidedAt: 1 }
  await assert.rejects(createBrowserEscape(f).escapeHome(), /crash after write/)
  delete f.state[TX_KEY].keys.rpa_storage_authority_v1
  const before = structuredClone(f.state)
  const resumed = fixture()
  for (const k of Object.keys(resumed.state)) delete resumed.state[k]
  Object.assign(resumed.state, before)
  await assert.rejects(createJournalRecovery(resumed).recover(), /journal conflict/)
  assert.deepEqual(resumed.state, before)
})

test('malformed authority and failed replacement do not overwrite original journal', async () => {
  const f = fixture()
  f.state.rpa_storage_authority_v1 = { state: 'decided', decision: 'xfile' }
  const before = structuredClone(f.state)
  await assert.rejects(createBrowserEscape(f).escapeHome(), /invalid authority/)
  assert.deepEqual(f.state, before)
  delete f.state.rpa_storage_authority_v1
  const old = structuredClone(f.state)
  f.storage.set = async () => { throw new Error('failed before replacement') }
  await assert.rejects(createBrowserEscape(f).escapeHome(), /failed before replacement/)
  assert.deepEqual(f.state, old)
})

test('native write queued during journal replacement cannot run before or after escape apply', async () => {
  const f = fixture()
  let signalReplacement
  const replaced = new Promise(resolve => { signalReplacement = resolve })
  let resume
  const paused = new Promise(resolve => { resume = resolve })
  const originalSet = f.storage.set
  f.storage.set = async (key, value) => {
    await originalSet(key, value)
    if (key === TX_KEY) { signalReplacement(); await paused }
  }
  const escape = createBrowserEscape(f).escapeHome()
  await replaced
  let invoked = false
  const marker = { kind: 'write', destinationSnapshot: { mode: 'xfile', rootDir: '/fixture/old' }, targetPath: '/fixture/old/a' }
  const writer = createNativeMutation(f).write(marker, async () => { invoked = true; return true }, 100).then(() => 'ok', error => error.message)
  resume()
  await escape
  assert.match(await writer, /storage-blocked/)
  assert.equal(invoked, false)
  assert.equal(f.state.config.storageMode, 'browser')
})

test('escape refuses inconsistent Home before-state without replacing original journal', async () => {
  const f = fixture()
  f.state.config.theme = 'modified'
  const before = structuredClone(f.state)
  await assert.rejects(createBrowserEscape(f).escapeHome(), /journal conflict/)
  assert.deepEqual(f.state, before)
})
