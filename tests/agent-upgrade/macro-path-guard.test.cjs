'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const guard = require('../../src/services/ai/macro_agent/macro_path_guard')

test('logical macro paths are validated raw-first and canonicalized only after rejection checks', () => {
  assert.deepEqual(guard.validateLogicalPath('Folder\\My Script.js'), { path: 'Folder/My Script.js', segments: ['Folder', 'My Script.js'] })
  for (const bad of ['/absolute.js', '\\srv\\share', 'C:rel', 'D:\\macro\\x.js', 'a//b', 'a/../b', 'a/./b', 'foo.', 'foo ', 'CON', 'con.js', 'LPT9.txt', 'a:b', 'bad\u0001name', 'name.json']) {
    assert.throws(() => guard.validateLogicalPath(bad), { code: 'invalid-path' }, `rejected ${JSON.stringify(bad)}`)
  }
  assert.equal(guard.validateLogicalPath('nested/Folder', { allowFolder: true }).path, 'nested/Folder')
  assert.equal(guard.validateMacroName('A script.js'), 'A script')
  for (const bad of ['', 'CON', 'foo.', 'foo ', 'foo.json', '../bad', 'bad/name']) assert.throws(() => guard.validateMacroName(bad))
})

test('physical ids retain extensions and root containment is lexical', () => {
  assert.equal(guard.validateStorageId('Folder/Foo.js.json').path, 'Folder/Foo.js.json')
  assert.equal(guard.joinWithinRoot('C:\\work\\macro', 'Folder/Foo.js', '\\'), 'C:\\work\\macro\\Folder\\Foo.js')
  assert.throws(() => guard.joinWithinRoot('/macro', '../escape', '/'))
  assert.equal(guard.normalizeMacroPath('Folder\\Foo.js.json', { caseSensitive: true }), 'Folder/Foo.js.json')
  assert.equal(guard.normalizeMacroPath('Folder\\Foo.js.json', { caseSensitive: false }), 'folder/foo.js.json')
  assert.equal(guard.stableStringify({ z: 1, nested: { y: true, x: 0 }, a: [2, 1] }), '{"a":[2,1],"nested":{"x":0,"y":true},"z":1}')
})
