'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createNativeMutation, OPS_KEY, STORAGE_LOCK } = require('../../src/services/storage/fresh/native-mutation.js')

const { fifoLocks } = require('./fifo-locks.cjs')
function fixture () {
  const state = {}
  const locks = fifoLocks()
  const storage = {
    async get (key) { return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async set (key, value) { state[key] = structuredClone(value) },
    async remove (key) { delete state[key] }
  }
  return { state, locks, storage }
}
const marker = { kind: 'write', destinationSnapshot: { mode: 'xfile', rootDir: '/fixture/home' }, targetPath: '/fixture/test' }
const activeMarker = state => Object.values(state[OPS_KEY])[0]

test('never-returning host times out, keeps marker and releases destination lock; late success cannot clear it', async () => {
  const f = fixture()
  let settleHost
  let sent
  const hostSent = new Promise(resolve => { sent = resolve })
  const op = createNativeMutation(f).write(marker, () => { sent(); return new Promise(resolve => { settleHost = resolve }) }, 30)
  await hostSent
  let switchAcquired = false
  const switchAttempt = f.locks.request(STORAGE_LOCK, { mode: 'exclusive' }, () => { switchAcquired = true })
  await assert.rejects(op, /native-timeout/)
  await switchAttempt
  assert.equal(switchAcquired, true)
  const pending = structuredClone(f.state[OPS_KEY])
  assert.match(activeMarker(f.state).ownerToken, /^[a-f0-9]{32}$/)
  settleHost(true)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(f.state[OPS_KEY], pending)
})

test('successful write clears its marker; rejected host preserves it', async () => {
  const f = fixture()
  const api = createNativeMutation(f)
  assert.equal(await api.write(marker, async () => true, 100), true)
  assert.equal(f.state[OPS_KEY], undefined)
  await assert.rejects(api.write(marker, async () => { throw new Error('connection lost') }, 100), /connection lost/)
  assert.equal(activeMarker(f.state).targetPath, marker.targetPath)
})

test('same token with replaced marker metadata must not be cleared', async () => {
  const f = fixture()
  await assert.rejects(createNativeMutation(f).write(marker, async () => {
    const old = activeMarker(f.state)
    f.state[OPS_KEY][old.ownerToken].targetPath = '/fixture/different'
    return true
  }, 100), /native-marker-changed/)
  assert.equal(activeMarker(f.state).targetPath, '/fixture/different')
})

test('missing destination snapshot or move source is rejected before host invocation', async () => {
  const f = fixture()
  let sent = false
  for (const bad of [{ kind: 'write', targetPath: '/fixture/x' }, { ...marker, kind: 'move' }]) {
    await assert.rejects(createNativeMutation(f).write(bad, async () => { sent = true; return true }, 100), /invalid native mutation/)
  }
  assert.equal(sent, false)
})

test('marker storage error with uncertain outcome never sends host mutation', async () => {
  for (const persistFirst of [false, true]) {
    const f = fixture()
    const original = f.storage.set
    f.storage.set = async (key, value) => { if (persistFirst) await original(key, value); throw new Error('storage error') }
    let invoked = false
    await assert.rejects(createNativeMutation(f).write(marker, async () => { invoked = true; return true }, 100), /storage error/)
    assert.equal(invoked, false)
    assert.equal(f.state[OPS_KEY] !== undefined, persistFirst)
  }
})

test('late host rejection after timeout does not clear marker', async () => {
  const f = fixture()
  let rejectHost
  const op = createNativeMutation(f).write(marker, () => new Promise((resolve, reject) => { rejectHost = reject }), 20)
  await assert.rejects(op, /native-timeout/)
  const pending = structuredClone(f.state[OPS_KEY])
  rejectHost(new Error('late rejection'))
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(f.state[OPS_KEY], pending)
})

test('reader admitted before writer failure waits for resource lock and checks marker before native read', async () => {
  const f = fixture()
  const api = createNativeMutation(f)
  let releaseHost
  let hostSent
  const sent = new Promise(resolve => { hostSent = resolve })
  const writer = api.write(marker, () => { hostSent(); return new Promise((resolve, reject) => { releaseHost = reject }) }, 200)
  await sent
  let readInvoked = false
  const reader = api.read(marker, async () => { readInvoked = true; return 'partial bytes' }, 200)
  releaseHost(new Error('native lost'))
  await assert.rejects(writer, /native lost/)
  await assert.rejects(reader, /pending-native-op/)
  assert.equal(readInvoked, false)
})

test('native read and write reject a Home journal or quarantine before touching host', async () => {
  for (const key of ['rpa_storage_tx_v1', 'rpa_xfile_quarantine_v1']) {
    const f = fixture()
    f.state[key] = { pending: true }
    let invoked = false
    const api = createNativeMutation(f)
    await assert.rejects(api.write(marker, async () => { invoked = true; return true }, 100), /storage-blocked/)
    await assert.rejects(api.read(marker, async () => { invoked = true; return 'bytes' }, 100), /storage-blocked/)
    assert.equal(invoked, false)
  }
})

test('pending marker blocks later native write before callback is invoked', async () => {
  const f = fixture()
  f.state[OPS_KEY] = { old: { ownerToken: 'old' } }
  let sent = false
  await assert.rejects(createNativeMutation(f).write(marker, async () => { sent = true }, 100), /pending-native-op/)
  assert.equal(sent, false)
})
