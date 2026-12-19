'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const babel = require('@babel/core')

function load (root) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/filesystem.js'), 'utf8')
  const code = babel.transformSync(source, { babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  const mod = { exports: {} }
  const api = { root }
  const self = { webkitRequestFileSystem (type, size, done) { done(api) } }
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require (name) { if (name === 'idb.filesystem.js') return {}; throw new Error(name) }, self, window: { TEMPORARY: 0 }, console, Promise })
  return mod.exports.default
}
const err = (name, code) => ({ name, code, message: name })
function root (fileError, dirError) {
  return {
    getFile (name, options, ok, fail) { fileError ? fail(fileError) : ok({}) },
    getDirectory (name, options, ok, fail) { dirError ? fail(dirError) : ok({}) }
  }
}

test('stat rejects permission errors rather than treating them as absence', async () => {
  const api = load(root(err('SecurityError', 2), err('SecurityError', 2)))
  await assert.rejects(api.existsStat('/item'), e => e.name === 'SecurityError')
})

test('Firefox polyfill Not found shape is absent, including a missing parent', async () => {
  const missing = err('Not found', 1)
  const api = load(root(missing, missing))
  const item = await api.existsStat('/item')
  assert.equal(item.isFile, false)
  assert.equal(item.isDirectory, false)
  const nested = await api.existsStat('/missing-parent/item')
  assert.equal(nested.isFile, false)
  assert.equal(nested.isDirectory, false)
  await assert.rejects(load(root(err('SecurityError', 1), err('SecurityError', 1))).existsStat('/item'))
})

test('stat distinguishes actual files, directories and definitive absence', async () => {
  const missing = err('NotFoundError', 8)
  const mismatch = err('TypeMismatchError', 11)
  for (const [fileError, dirError, isFile, isDirectory] of [[null, mismatch, true, false], [mismatch, null, false, true], [missing, missing, false, false]]) {
    const result = await load(root(fileError, dirError)).existsStat('/item')
    assert.equal(result.isFile, isFile)
    assert.equal(result.isDirectory, isDirectory)
  }
})
