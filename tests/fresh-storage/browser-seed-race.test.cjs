'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')
const { fifoLocks } = require('./fifo-locks.cjs')

function fixture (withLocks = true) {
  const files = new Map()
  let releaseUser
  let signalUser
  const userStarted = new Promise(resolve => { signalUser = resolve })
  const root = {
    getFile (name, options, ok, fail) {
      if (options.create && options.exclusive && files.has(name)) return fail({ name: 'InvalidModificationError', code: 9 })
      if (!files.has(name) && !options.create) return fail({ name: 'NotFoundError', code: 8 })
      if (!files.has(name)) files.set(name, '')
      ok({ toURL: () => 'fixture:' + name, createWriter (done) {
        const writer = { write (content) {
          const finish = () => { files.set(name, content); writer.onwriteend() }
          if (content === 'user') { releaseUser = finish; signalUser() } else finish()
        } }
        done(writer)
      } })
    },
    getDirectory (name, options, ok, fail) { fail(files.has(name) ? { name: 'TypeMismatchError', code: 11 } : { name: 'NotFoundError', code: 8 }) }
  }
  const locks = fifoLocks()
  const source = fs.readFileSync(path.join(__dirname, '../../src/common/filesystem.js'), 'utf8')
  const code = babel.transformSync(source, { babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] }).code
  function makeContext () {
    const mod = { exports: {} }
    const self = { navigator: withLocks ? { locks } : {}, webkitRequestFileSystem (type, size, done) { done({ root }) } }
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: () => ({}), self, navigator: self.navigator, window: { TEMPORARY: 0 }, console, Promise })
    return mod.exports.default
  }
  return { files, userStarted, finishUser: () => releaseUser(), first: makeContext(), second: makeContext() }
}

test('Browser seed waits for ordinary writer and never overwrites newly created file', async () => {
  const f = fixture()
  const user = f.first.writeFile('/demo', 'user')
  await f.userStarted
  const seed = f.second.writeFileIfAbsent('/demo', 'demo')
  f.finishUser()
  await user
  assert.equal(await seed, false)
  assert.equal(f.files.get('demo'), 'user')
})

test('legacy twin created by user during seed planning prevents demo creation', async () => {
  const f = fixture()
  const user = f.first.writeFile('/demo.js.json', 'user')
  await f.userStarted
  const seed = f.second.writeFileIfAbsent('/demo.js', 'demo', ['/demo.js.json'])
  f.finishUser()
  await user
  assert.equal(await seed, false)
  assert.equal(f.files.get('demo.js.json'), 'user')
  assert.equal(f.files.has('demo.js'), false)
})

test('Browser seed creates missing file but refuses when Web Locks unavailable', async () => {
  const f = fixture()
  assert.equal(await f.first.writeFileIfAbsent('/demo', 'demo'), true)
  assert.equal(f.files.get('demo'), 'demo')
  assert.equal(await f.second.writeFileIfAbsent('/demo', 'new-demo'), false)
  assert.equal(f.files.get('demo'), 'demo')
  const unsupported = fixture(false)
  await assert.rejects(unsupported.first.writeFileIfAbsent('/demo', 'demo'), /unsupported-lock/)
  assert.equal(unsupported.files.size, 0)
})
