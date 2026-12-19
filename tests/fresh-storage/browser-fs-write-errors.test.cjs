'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')
const { fifoLocks } = require('./fifo-locks.cjs')

test('createWriter failure rejects and releases Browser filesystem lock', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/filesystem.js'), 'utf8')
  const code = babel.transformSync(source, { babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  let fail = true
  const root = { getFile (name, options, ok) { ok({ toURL: () => 'fixture', createWriter (success, error) {
    if (fail) { if (error) error(new Error('writer unavailable')); return }
    const writer = { write () { writer.onwriteend() } }; success(writer)
  } }) } }
  const locks = fifoLocks()
  const self = { navigator: { locks }, webkitRequestFileSystem (type, size, ok) { ok({ root }) } }
  const mod = { exports: {} }
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: () => ({}), self, window: { TEMPORARY: 0 }, console, Promise })
  const api = mod.exports.default
  const first = api.writeFile('/demo', 'a').then(() => 'resolved', e => e.message)
  assert.equal(await Promise.race([first, new Promise(resolve => setTimeout(() => resolve('timeout'), 50))]), 'writer unavailable')
  fail = false
  assert.equal(await Promise.race([api.writeFile('/demo', 'b'), new Promise(resolve => setTimeout(() => resolve('timeout'), 50))]), 'fixture')
})

test('synchronous createWriter throw inside async entry callback rejects', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/filesystem.js'), 'utf8')
  const code = babel.transformSync(source, { babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  const root = { getFile (name, options, ok) { setTimeout(() => ok({ createWriter () { throw new Error('writer threw') } }), 0) } }
  const self = { navigator: { locks: fifoLocks() }, webkitRequestFileSystem (type, size, ok) { ok({ root }) } }
  const mod = { exports: {} }
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: () => ({}), self, window: { TEMPORARY: 0 }, console, Promise })
  await assert.rejects(mod.exports.default.writeFile('/demo', 'a'), /writer threw/)
})
