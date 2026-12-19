'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const parser = require('@babel/parser')

test('automatic preinstall and per-mode seed skip XFile before touching host', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/index.js'), 'utf8')
  const ast = parser.parse(source, { sourceType: 'module', plugins: ['jsx'] })
  const names = ['tryPreinstall', 'ensureStorageModeSeeded']
  const functions = ast.program.body.filter(node => node.type === 'FunctionDeclaration' && names.includes(node.id.name))
  assert.equal(functions.length, 2)
  let nativeTouched = false
  const context = {
    StorageStrategyType: { XFile: 'xfile', Browser: 'browser' },
    getStorageManager: () => ({ getCurrentStrategyType: () => 'xfile' }),
    getXFile: () => { nativeTouched = true; throw new Error('unexpected native call') },
    Promise
  }
  vm.runInNewContext(functions.map(node => source.slice(node.start, node.end)).join('\n'), context)
  await context.tryPreinstall()
  await context.ensureStorageModeSeeded('xfile')
  assert.equal(nativeTouched, false)
})

test('seed action refuses stores without write-if-absent capability', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/actions/index.js'), 'utf8')
  const ast = parser.parse(source, { sourceType: 'module', plugins: ['jsx'] })
  const exp = ast.program.body.find(x => x.type === 'ExportNamedDeclaration' && x.declaration && x.declaration.id && x.declaration.id.name === 'seedDefaultMacrosIfMissing')
  assert.ok(exp)
  const storage = { write: () => { throw new Error('must not call overwrite') } }
  const context = { getStorageManager: () => ({ getMacroStorage: () => storage, getCSVStorage: () => storage, getVisionStorage: () => storage }), Promise }
  vm.runInNewContext(source.slice(exp.declaration.start, exp.declaration.end), context)
  await assert.rejects(context.seedDefaultMacrosIfMissing()(x => x), /safe Browser seeding unavailable/)
})

test('Browser preinstall keeps captured Browser stores if mode changes during async read', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/index.js'), 'utf8')
  const ast = parser.parse(source, { sourceType: 'module', plugins: ['jsx'] })
  const names = ['tryPreinstall', 'installFreshMacroSet']
  const functions = ast.program.body.filter(node => node.type === 'FunctionDeclaration' && names.includes(node.id.name))
  assert.equal(functions.length, 2)
  let mode = 'browser'
  let captured
  const manager = {
    getCurrentStrategyType: () => mode,
    getStorageForTarget: (target, type) => ({ target, type })
  }
  const context = {
    StorageStrategyType: { XFile: 'xfile', Browser: 'browser' },
    StorageTarget: { Macro: 'macro', CSV: 'csv', Vision: 'vision' },
    getStorageManager: () => manager,
    storage: { get: async () => { mode = 'xfile'; return undefined } },
    globalConfig: { preinstall: { version: 'fixture' } },
    hasUnmigratedLegacySeedMode: () => false,
    seedDefaultMacrosIfMissing: stores => { captured = stores; return 'seed-action' },
    store: { dispatch: () => Promise.resolve() },
    updatePreinstallInfo: async () => {},
    Promise
  }
  vm.runInNewContext(functions.map(node => source.slice(node.start, node.end)).join('\n'), context)
  await context.tryPreinstall()
  assert.equal(mode, 'xfile')
  assert.equal(captured.macroStorage.type, 'browser')
  assert.equal(captured.csvStorage.type, 'browser')
  assert.equal(captured.visionStorage.type, 'browser')
})
