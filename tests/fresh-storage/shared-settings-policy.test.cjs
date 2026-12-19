'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')

function load (invoke, store) {
  const src = fs.readFileSync(path.join(__dirname, '../../src/services/shared_settings/index.ts'), 'utf8')
  const code = babel.transformSync(src, { filename: 'index.ts', babelrc: false, configFile: false, presets: ['@babel/preset-typescript'], plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  const module = { exports: {} }
  const imports = {
    '@/services/xmodules2/native': { getXModule2API: () => ({ invoke }) },
    '@/services/xmodules/xfile': { getXFile: () => ({ getCachedConfig: () => ({ rootDir: '/fixture' }) }) },
    '@/services/xmodules2/routing': { probeXModules2: async () => true },
    '@/common/storage': {
      default: {
        get: async key => store[key] === undefined ? undefined : structuredClone(store[key]),
        set: async (key, value) => { store[key] = structuredClone(value); return true }
      },
      __esModule: true
    },
    '@/services/storage/fresh/runtime': {
      changeStorageMode: async (to, opts) => {
        store.__destCalls.push([to, structuredClone(opts)])
        if (store.__destFail) throw new Error('probe failed')
        store.config.storageMode = to
        return { status: 'recovered' }
      }
    }
  }
  vm.runInNewContext(code, { module, exports: module.exports, require: key => { if (!(key in imports)) throw new Error('unexpected import ' + key); return imports[key] }, console, setTimeout, clearTimeout })
  return module.exports
}

function host (holder) {
  const calls = []
  const invoke = async (method, args) => {
    calls.push(method)
    if (method === 'get_settings_paths') {
      return {
        homeDir: '/fixture', settingsPath: '/fixture/settings.json', keysPath: '/fixture/keys.json',
        settingsMtime: holder.settingsMtime ?? null, keysMtime: holder.keysMtime ?? null
      }
    }
    if (method === 'file_exists') {
      if (holder.mode === 'error') throw new Error('permission denied')
      if (holder.mode === 'error-object') return { exists: false, errorCode: 5 }
      return holder.mode === 'existing' && args.path.endsWith('settings.json')
    }
    if (method === 'read_all_text') return JSON.stringify(holder.settings)
    throw new Error('unexpected mutation: ' + method)
  }
  return { calls, invoke }
}

function fixture (holder, config) {
  const store = { config: structuredClone(config), xfile: { rootDir: '/fixture' }, __destCalls: [] }
  const h = host(holder)
  const module = load(h.invoke, store)
  let patch
  const updateConfig = p => { patch = p; Object.assign(store.config, structuredClone(p)) }
  return { store, h, module, updateConfig, getPatch: () => patch, resetPatch: () => { patch = undefined } }
}

test('missing files and read errors never seed or write shared settings', async () => {
  for (const mode of ['missing', 'error', 'error-object']) {
    const f = fixture({ mode, settings: { ocrLanguage: 'eng' } }, { storageMode: 'browser' })
    const result = await f.module.pullSharedSettings(f.store.config, f.updateConfig)
    assert.equal(result.direction, 'none')
    assert.equal(f.getPatch(), undefined)
    assert.equal(f.h.calls.some(x => /write|create|delete/.test(x)), false)
    if (mode === 'error' || mode === 'error-object') assert.ok(result.errors.some(error => /read failed/.test(error)))
    await f.module.pushSharedSettings({ storageMode: 'browser' })
    assert.equal(f.h.calls.some(x => /write|create|delete/.test(x)), false)
  }
})

test('automatic pull with unknown mtime does not overwrite existing local config', async () => {
  const f = fixture(
    { mode: 'existing', settings: { storageMode: 'xfile', macroDir: 'other', ocrLanguage: 'eng' }, settingsMtime: null },
    { storageMode: 'browser', macroDir: 'current', ocrLanguage: 'vie' }
  )
  const result = await f.module.pullSharedSettings(f.store.config, f.updateConfig)
  assert.equal(result.direction, 'none')
  assert.equal(f.getPatch(), undefined)
  assert.ok(result.skipped.includes('storageMode'))
  assert.ok(result.skipped.includes('macroDir'))
  assert.equal(f.store.__destCalls.length, 0)
})

test('newer file pulls other settings, records baseline, then local edits win over later automatic pulls', async () => {
  const holder = { mode: 'existing', settings: { storageMode: 'xfile', macroDir: 'other', ocrLanguage: 'eng' }, settingsMtime: 5000, keysMtime: 5000 }
  const f = fixture(holder, { storageMode: 'browser', macroDir: 'current', ocrLanguage: 'vie' })
  const first = await f.module.pullSharedSettings(f.store.config, f.updateConfig)
  assert.equal(first.direction, 'pulled')
  assert.equal(f.getPatch().ocrLanguage, 'eng')
  assert.equal('storageMode' in f.getPatch(), false)
  assert.ok(f.store.rpa_shared_settings_base_v1)

  // User edits locally after the baseline was recorded.
  f.store.config.ocrEngine = 2
  holder.settings = { storageMode: 'xfile', ocrLanguage: 'deu' }
  holder.settingsMtime = 9000
  f.resetPatch()
  const second = await f.module.pullSharedSettings(f.store.config, f.updateConfig)
  assert.equal(second.direction, 'none')
  assert.equal(f.getPatch(), undefined)
  assert.ok(second.errors.some(e => /Local settings changed/.test(e)))

  // Explicit Sync is the user's deliberate pull: destination goes through
  // the journal (mocked here) and the other keys apply.
  const third = await f.module.pullSharedSettings(f.store.config, f.updateConfig, { explicit: true })
  assert.equal(third.direction, 'pulled')
  assert.equal(f.getPatch().ocrLanguage, 'deu')
  assert.equal(f.store.__destCalls.length, 1)
  assert.equal(f.store.__destCalls[0][0], 'xfile')
  assert.equal(f.store.__destCalls[0][1].source, 'explicit-sync')
})

test('explicit destination rejection skips only destination and still applies other keys', async () => {
  const holder = { mode: 'existing', settings: { storageMode: 'xfile', ocrLanguage: 'eng' }, settingsMtime: 5000 }
  const f = fixture(holder, { storageMode: 'browser', ocrLanguage: 'vie' })
  f.store.__destFail = true
  const result = await f.module.pullSharedSettings(f.store.config, f.updateConfig, { explicit: true })
  assert.equal(result.direction, 'pulled')
  assert.equal(f.getPatch().ocrLanguage, 'eng')
  assert.ok(result.skipped.includes('storageMode'))
  assert.ok(result.errors.some(e => /destination sync rejected/.test(e)))
})
