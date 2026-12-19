'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')
const { fifoLocks } = require('./fifo-locks.cjs')

function load (hasSession = true, shared = { session: {}, local: {}, locks: fifoLocks() }) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/ipc/ipc_cache.ts'), 'utf8')
  const code = babel.transformSync(source, { filename: 'ipc_cache.ts', babelrc: false, configFile: false, presets: ['@babel/preset-typescript'], plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  const { session, local, locks } = shared
  const area = {
    async get (key) { await Promise.resolve(); return { [key]: session[key] === undefined ? undefined : structuredClone(session[key]) } },
    async set (values) { await Promise.resolve(); Object.assign(session, structuredClone(values)) }
  }
  const localStorage = { async get (k) { return local[k] }, async set (k, v) { local[k] = v; return true } }
  const mocks = {
    '../ts_utils': { retry: () => {}, until: () => {}, singletonGetter: fn => fn },
    '../consecutive': {}, './ipc_promise': {}, '../storage': { default: localStorage, __esModule: true },
    '../web_extension': { default: { storage: { session: hasSession ? area : undefined } }, __esModule: true },
    './ipc_bg_cs': { openBgWithCs: () => ({ ipcBg: () => ({}) }) }
  }
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: name => { if (!(name in mocks)) throw new Error(name); return mocks[name] }, navigator: { locks }, Promise, Date, Math, JSON, console })
  return { api: module.exports, session, local }
}

test('IPC cache writes session only and concurrent tab writes do not clobber', async () => {
  const f = load()
  await f.api.ensureIpcSessionId()
  const one = new f.api.IpcCache(), two = new f.api.IpcCache()
  await Promise.all([one.set(1, {}, 101), two.set(2, {}, 202)])
  assert.equal(f.session.ipc_cache['1'].cuid, 101)
  assert.equal(f.session.ipc_cache['2'].cuid, 202)
  assert.deepEqual(f.local, {})
})

test('worker restart keeps live session cache; fresh session does not revive legacy local', async () => {
  const shared = { session: {}, local: { ipc_cache: { 9: { cuid: 999 } } }, locks: fifoLocks() }
  const first = load(true, shared)
  await first.api.ensureIpcSessionId()
  await new first.api.IpcCache().set(1, {}, 101)
  const restarted = load(true, shared)
  assert.equal(await new restarted.api.IpcCache().getCuid(1), 101)
  assert.equal(await new restarted.api.IpcCache().getCuid(9), null)
  const fresh = load(true, { session: {}, local: shared.local, locks: fifoLocks() })
  assert.equal(await new fresh.api.IpcCache().getCuid(9), null)
  assert.equal(shared.local.ipc_cache[9].cuid, 999)
})

test('missing storage.session rejects without falling back to local', async () => {
  const f = load(false)
  await assert.rejects(new f.api.IpcCache().cleanup({}), /session-storage-unavailable/)
  assert.deepEqual(f.local, {})
})
