'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createConfigStore, CONFIG_LOCK } = require('../../src/services/storage/fresh/config-store.js')

function fixture () {
  let state = { config: { theme: 'light' } }
  let tail = Promise.resolve()
  const writes = []
  const locks = {
    request (name, options, fn) {
      assert.equal(name, CONFIG_LOCK)
      assert.equal(options.mode, 'exclusive')
      const next = tail.then(fn)
      tail = next.catch(() => {})
      return next
    }
  }
  const storage = {
    async get (key) { return structuredClone(state[key]) },
    async set (key, value) { writes.push(key); state[key] = structuredClone(value) }
  }
  return { locks, storage, writes, state: () => structuredClone(state) }
}

test('concurrent action patches merge against latest stored config', async () => {
  const f = fixture()
  const store = createConfigStore({ ...f, checkGate: async () => 'ready' })
  await Promise.all([store.patchConfig({ theme: 'dark' }), store.patchConfig({ language: 'vi' })])
  assert.deepEqual(f.state().config, { theme: 'dark', language: 'vi' })
})

test('missing locks fail closed without reading or writing', async () => {
  let touched = false
  const store = createConfigStore({ locks: null, storage: { get: async () => { touched = true }, set: async () => { touched = true } }, checkGate: async () => 'ready' })
  await assert.rejects(store.patchConfig({ theme: 'dark' }), /unsupported-lock/)
  assert.equal(touched, false)
})

test('ordinary patches cannot change destination or mutate input', async () => {
  const f = fixture()
  const store = createConfigStore({ ...f, checkGate: async () => 'ready' })
  for (const patch of [{ storageMode: 'xfile' }, { macroDir: 'elsewhere' }, { rootDir: 'elsewhere' }]) {
    await assert.rejects(store.patchConfig(patch), /destination/)
  }
  assert.deepEqual(f.writes, [])
  const patch = Object.freeze({ theme: 'dark' })
  await store.patchConfig(patch)
  assert.deepEqual(patch, { theme: 'dark' })
})

test('waiting for a gate occurs outside config lock and retries latest state', async () => {
  const f = fixture()
  let blocked = true
  let signalWait
  const waiting = new Promise(resolve => { signalWait = resolve })
  let unblock
  const ready = new Promise(resolve => { unblock = resolve })
  const store = createConfigStore({ ...f, checkGate: async () => blocked ? 'wait' : 'ready', sleep: async () => { signalWait(); await ready } })
  const patch = store.patchConfig({ theme: 'dark' })
  await waiting
  await f.locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => f.storage.set('config', { theme: 'light', fromOtherContext: true }))
  blocked = false
  unblock()
  await patch
  assert.deepEqual(f.state().config, { theme: 'dark', fromOtherContext: true })
})

test('a gate becoming ready before the wait is subscribed does not lose wakeup', async () => {
  const f = fixture()
  let blocked = true
  let polls = 0
  const store = createConfigStore({ ...f, checkGate: async () => blocked ? 'wait' : 'ready', sleep: async () => { polls++; blocked = false } })
  await store.patchConfig({ theme: 'dark' })
  assert.equal(polls, 1)
  assert.equal(f.state().config.theme, 'dark')
})

test('storage error propagates without claiming the patch succeeded', async () => {
  const f = fixture()
  f.storage.set = async () => { throw new Error('quota') }
  const store = createConfigStore({ ...f, checkGate: async () => 'ready' })
  await assert.rejects(store.patchConfig({ theme: 'dark' }), /quota/)
  assert.deepEqual(f.state().config, { theme: 'light' })
})
