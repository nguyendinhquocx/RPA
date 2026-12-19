'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')
const { fifoLocks } = require('./fifo-locks.cjs')

test('Browser seed cannot enter between ordinary writer remove and write', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/services/storage/std/browser_filesystem_storage.ts'), 'utf8')
  const code = babel.transformSync(source, { filename: 'storage.ts', babelrc: false, configFile: false, presets: ['@babel/preset-typescript'], plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  let releaseRemove
  let signalRemoved
  const removed = new Promise(resolve => { signalRemoved = resolve })
  const values = new Map([['/macros/demo.json', 'old-user']])
  const fakeFs = {
    getDirectory: async () => ({}), ensureDirectory: async () => ({}),
    removeFile: async key => { values.delete(key); signalRemoved(); await new Promise(resolve => { releaseRemove = resolve }) },
    writeFile: async (key, value) => { values.set(key, value) },
    writeFileIfAbsent: async (key, value) => { if (values.has(key)) return false; values.set(key, value); return true }
  }
  class StandardStorage {
    constructor () { this.encode = x => x }
    getPathLib () { return path.posix }
    emitListChanged () {}
    emitFilesChanged () {}
    // Old implementation calls this.remove: provide it to reproduce old race.
    async remove (file) { return fakeFs.removeFile('/macros/' + file) }
  }
  const mocks = {
    '@/common/lib/path': path.posix,
    './standard_storage': { StandardStorage },
    '@/common/utils': { sanitizeFileName: x => x },
    '@/common/dom_utils': { isFirefox: () => false },
    '@/common/web_extension': {},
    '@/common/ts_utils': { singletonGetterByKey: () => () => {} },
    '@/services/storage/common/filesystem_delegate/delegate': { getBrowserFileSystem: () => fakeFs }
  }
  const mod = { exports: {} }
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require: key => { if (!(key in mocks)) throw new Error(key); return mocks[key] }, navigator: { locks: fifoLocks() }, Promise })
  const BrowserStorage = mod.exports.BrowserFileSystemStandardStorage
  const storage = new BrowserStorage({ baseDir: 'macros', extensions: ['json'] })
  const user = storage.__write('demo.json', 'new-user')
  await removed
  const seed = storage.writeIfAbsent('demo.json', 'demo')
  releaseRemove()
  await user
  assert.equal(await seed, false)
  assert.equal(values.get('/macros/demo.json'), 'new-user')
})
