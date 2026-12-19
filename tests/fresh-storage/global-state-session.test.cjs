'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')
const { fifoLocks } = require('./fifo-locks.cjs')

function fixture (hasSession = true) {
  const state = {}, local = { background_state: { legacy: true } }
  const area = {
    async get (key) { await Promise.resolve(); return { [key]: state[key] === undefined ? undefined : structuredClone(state[key]) } },
    async set (values) { await Promise.resolve(); Object.assign(state, structuredClone(values)) }
  }
  const ext = { runtime: { id: 'fixture', getURL: () => 'chrome-extension://fixture/' }, storage: { session: hasSession ? area : undefined } }
  const mocks = { '@/common/storage': { default: { get: async key => local[key], set: async (key, value) => { local[key] = value } }, __esModule: true }, '@/common/constant': { APP_STATUS: { NORMAL: 'NORMAL' }, STATE_STORAGE_KEY: 'background_state' }, '@/common/web_extension': { default: ext, __esModule: true } }
  const source = fs.readFileSync(path.join(__dirname, '../../src/ext/common/global_state.ts'), 'utf8')
  const code = babel.transformSync(source, { filename: 'global_state.ts', babelrc: false, configFile: false, presets: ['@babel/preset-typescript'], plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: k => { if (!(k in mocks)) throw new Error(k); return mocks[k] }, navigator: { locks: fifoLocks() }, Promise, JSON, console })
  return { api: module.exports, state, local }
}

test('trusted state writes use session only and concurrent patches preserve both fields', async () => {
  const f = fixture()
  await Promise.all([f.api.updateState({ alpha: 1 }), f.api.updateState({ beta: 2 })])
  assert.equal(f.state.background_state.alpha, 1)
  assert.equal(f.state.background_state.beta, 2)
  assert.deepEqual(f.local.background_state, { legacy: true })
})

test('session unavailable fails closed without changing legacy local', async () => {
  const f = fixture(false)
  await assert.rejects(f.api.updateState({ alpha: 1 }), /session-storage-unavailable/)
  assert.deepEqual(f.local.background_state, { legacy: true })
})

test('content RPC rejects wrong sender, exposes only calibration and atomically claims correct tab', async () => {
  const f = fixture()
  await f.api.updateState(state => ({ ...state, status: 'PLAYING', curent_cmd: 'XClickTextRelative', ocrCalibration: 8, tabIds: { ...state.tabIds, toPlay: 12 } }))
  const handler = f.api.handleContentStateRequest
  assert.deepEqual(JSON.parse(JSON.stringify(await handler({ type: 'RPA_OCR_CONTEXT_GET' }, { id: 'other', tab: { id: 12 }, frameId: 0 }))), { ok: false, code: 'forbidden' })
  assert.equal((await handler({ type: 'RPA_OCR_CONTEXT_GET', tabId: 12 }, { id: 'fixture', tab: { id: 12 }, frameId: 0 })).code, 'forbidden')
  assert.equal((await handler({ type: 'RPA_OCR_CONTEXT_GET' }, { id: 'fixture', tab: { id: 12 }, frameId: -1 })).code, 'forbidden')
  assert.deepEqual(JSON.parse(JSON.stringify(await handler({ type: 'RPA_OCR_CONTEXT_GET' }, { id: 'fixture', tab: { id: 12 }, frameId: 1 }))), { ok: true, calibration: 8 })
  assert.equal((await handler({ type: 'RPA_RELATIVE_CLICK_CLAIM' }, { id: 'fixture', tab: { id: 99 }, frameId: 0 })).matched, false)
  const results = await Promise.all([handler({ type: 'RPA_RELATIVE_CLICK_CLAIM' }, { id: 'fixture', tab: { id: 12 }, frameId: 0 }), handler({ type: 'RPA_RELATIVE_CLICK_CLAIM' }, { id: 'fixture', tab: { id: 12 }, frameId: 1 })])
  assert.equal(results.filter(x => x.matched).length, 1)
  assert.equal(f.state.background_state.curent_cmd, '')
})
