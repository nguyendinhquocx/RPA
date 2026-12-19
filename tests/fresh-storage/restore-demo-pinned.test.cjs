'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const parser = require('@babel/parser')

test('Restore Demo uses captured macro, CSV and vision stores after mode changes while waiting', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/actions/index.js'), 'utf8')
  const ast = parser.parse(source, { sourceType: 'module', plugins: ['jsx'] })
  const exp = ast.program.body.find(x => x.type === 'ExportNamedDeclaration' && x.declaration && x.declaration.id && x.declaration.id.name === 'restoreDemoMacros')
  assert.ok(exp)
  let mode = 'browser'
  let release
  let entered
  const waiting = new Promise(resolve => { entered = resolve })
  const hold = new Promise(resolve => { release = resolve })
  const calls = []
  const make = (type, target) => ({ type, target, getPathLib: () => path.posix, removeDirectory: async () => {} })
  const manager = { getMacroStorage: () => make(mode, 'macro'), getCSVStorage: () => make(mode, 'csv'), getVisionStorage: () => make(mode, 'vision') }
  const context = {
    getStorageManager: () => manager, withPreinstallLock: async (s, fn) => { entered(); await hold; return fn() },
    log: () => {}, PREINSTALL_CSV_LIST: [], PREINSTALL_VISION_LIST: [], PREINSTALL_ROOT_FOLDER: 'demo', PREINSTALL_CLASSIC_ROOT_FOLDER: 'classic',
    config: { preinstall: { macroFolder: '/' } }, JS_PREINSTALL: {}, CLASSIC_PREINSTALL: {},
    writePreinstallMacroSet: (set, store) => { calls.push(store); return Promise.resolve() },
    installPreinstallCsvs: (dispatch, store) => { calls.push(store); return Promise.resolve() },
    installPreinstallVisionImages: (dispatch, store) => { calls.push(store); return Promise.resolve() },
    Promise
  }
  vm.runInNewContext(source.slice(exp.declaration.start, exp.declaration.end), context)
  const running = context.restoreDemoMacros('js')(() => {})
  await waiting
  mode = 'xfile'
  release()
  await running
  assert.deepEqual(calls.map(s => [s.type, s.target]), [['browser', 'macro'], ['browser', 'csv'], ['browser', 'vision']])
})
