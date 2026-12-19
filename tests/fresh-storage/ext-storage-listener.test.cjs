'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')

test('local adapter ignores sync and session events and forwards local changes', () => {
  let listener
  const ext = { storage: { local: {}, onChanged: { addListener (fn) { listener = fn } } } }
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/storage/ext_storage.js'), 'utf8')
  const compiled = babel.transformSync(source, { babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  const mod = { exports: {} }
  const context = { module: mod, exports: mod.exports, require (name) { if (name === '../web_extension') return ext; throw new Error('unexpected import') } }
  vm.runInNewContext(compiled, context)
  const received = []
  mod.exports.default.addListener(changes => received.push(JSON.parse(JSON.stringify(changes))))
  listener({ config: { newValue: 'sync' } }, 'sync')
  listener({ config: { newValue: 'session' } }, 'session')
  assert.equal(received.length, 0)
  listener({ config: { newValue: 'local' } }, 'local')
  assert.deepEqual(received, [[{ key: 'config', newValue: 'local' }]])
})
