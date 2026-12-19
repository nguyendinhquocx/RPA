'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { inspectFilesystem, inspectIndexedDB } = require('../../src/services/storage/fresh/evidence-collector.js')

function directory (batches) {
  return { isDirectory: true, createReader () { let i = 0; return { readEntries (ok) { ok(batches[i++] || []) } } } }
}
const file = { isFile: true, isDirectory: false }

test('filesystem scanner recursively inspects every batch and fails closed on files', async () => {
  assert.equal(await inspectFilesystem(directory([[directory([[]])], []])), 'empty')
  assert.equal(await inspectFilesystem(directory([[directory([[file], []])], []])), 'nonempty')
  assert.equal(await inspectFilesystem(directory([[], [file]])), 'empty') // API terminates at first empty batch
  assert.equal(await inspectFilesystem(directory([[{ isFile: false, isDirectory: false }], []])), 'unknown')
})

test('filesystem scanner fails closed on read failure and excessive nesting', async () => {
  const bad = { isDirectory: true, createReader () { return { readEntries (ok, error) { error(new Error('denied')) } } } }
  assert.equal(await inspectFilesystem(bad), 'unknown')
  let deep = directory([[]])
  for (let i = 0; i < 70; i++) deep = directory([[deep], []])
  assert.equal(await inspectFilesystem(deep), 'unknown')
})

test('IndexedDB scanner never opens DB and treats any existing DB or unavailable API as unknown', async () => {
  assert.equal(await inspectIndexedDB({ databases: async () => [] }), 'empty')
  assert.equal(await inspectIndexedDB({ databases: async () => [{ name: 'legacy' }], open () { throw new Error('must not open') } }), 'unknown')
  assert.equal(await inspectIndexedDB({ databases: async () => { throw new Error('denied') } }), 'unknown')
  assert.equal(await inspectIndexedDB({}), 'unknown')
})
