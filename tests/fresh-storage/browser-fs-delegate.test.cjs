'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')

function fixture () {
  const source = fs.readFileSync(path.join(__dirname, '../../src/services/storage/common/filesystem_delegate/delegate.ts'), 'utf8')
  const code = babel.transformSync(source, { filename: 'delegate.ts', babelrc: false, configFile: false, presets: ['@babel/preset-typescript'], plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  let handler
  let writes = []
  const fakeFs = {
    async writeFile (p, blob) { writes.push([p, blob.type, [...new Uint8Array(await blob.arrayBuffer())]]); return 'url' },
    async writeFileIfAbsent (p, blob, alternatives) { writes.push([p, blob.type, [...new Uint8Array(await blob.arrayBuffer())], alternatives]); return true }
  }
  const chrome = { runtime: { onMessage: { addListener (fn) { handler = fn } }, sendMessage (message, cb) { handler(message, {}, cb) } } }
  const module = { exports: {} }
  vm.runInNewContext(code, { module, exports: module.exports, require: () => ({ default: fakeFs, __esModule: true }), chrome, Promise, JSON, Blob, Uint8Array, btoa, atob })
  module.exports.handleDelegatedBrowserFileSystemAPI()
  return { api: module.exports.delegateBrowserFileSystemAPI(), getWrites: () => writes }
}

test('filesystem delegate preserves Blob bytes and MIME in normal and create-only writes', async () => {
  const f = fixture()
  const blob = new Blob([new Uint8Array([0, 1, 127, 128, 255])], { type: 'application/octet-stream' })
  assert.equal(await f.api.writeFile('/fixture', blob), 'url')
  assert.equal(await f.api.writeFileIfAbsent('/fixture2', blob, ['/fixture2.json']), true)
  assert.deepEqual(JSON.parse(JSON.stringify(f.getWrites())), [['/fixture', 'application/octet-stream', [0, 1, 127, 128, 255]], ['/fixture2', 'application/octet-stream', [0, 1, 127, 128, 255], ['/fixture2.json']]])
})

test('filesystem delegate rejects non-Blob write payload rather than serializing empty data', async () => {
  const f = fixture()
  await assert.rejects(f.api.writeFile('/fixture', {}), /blob/i)
  assert.equal(f.getWrites().length, 0)
})
