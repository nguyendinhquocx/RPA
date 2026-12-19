'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')

test('extension adapter can read storage.sync and propagate API failure', async () => {
  let fail = false
  const chrome = {
    runtime: {},
    storage: { sync: { get (key, cb) {
      if (fail) { chrome.runtime.lastError = { message: 'sync denied' }; cb(); delete chrome.runtime.lastError }
      else cb({ existing: true })
    } } }
  }
  const mod = { exports: {} }
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/web_extension.js'), 'utf8')
  vm.runInNewContext(source, { module: mod, chrome, process: { env: { NODE_ENV: 'production' } }, self: { navigator: { userAgent: 'Chrome' } }, console })
  const read = mod.exports.storage.sync.get
  assert.equal(typeof read, 'function')
  assert.equal((await read(null)).existing, true)
  fail = true
  await assert.rejects(read(null), error => error.message === 'sync denied')
})
