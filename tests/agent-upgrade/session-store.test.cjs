'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const core = require('../../src/containers/sidepanel/components/ai_chat/session_core.js')

function memoryDb () {
  const makeTable = () => {
    const rows = new Map()
    return {
      rows,
      async get (id) { const value = rows.get(id); return value == null ? undefined : structuredClone(value) },
      async put (value) { rows.set(value.id, structuredClone(value)) },
      async delete (id) { rows.delete(id) },
      async toArray () { return [...rows.values()].map(value => structuredClone(value)) }
    }
  }
  const db = { session_meta: makeTable(), session_payloads: makeTable() }
  db.transaction = async (_mode, _meta, _payload, callback) => callback()
  return db
}

function storage () {
  const values = {}
  return {
    values,
    async get (key) { return { [key]: structuredClone(values[key]) } },
    async set (patch) { Object.assign(values, structuredClone(patch)) }
  }
}

const payload = { version: 3, savedProviderKey: 'provider|model|url', uiItems: [{ sender: 'You', message: 'Question' }], serviceMessages: [], images: {} }

test('session repository export emits stable md/json content and unique same-second names', async () => {
  const exports = []
  const db = memoryDb()
  const store = core.createSessionStore({
    db,
    storage: storage(),
    now: () => 1700000000000,
    random: () => 0.5,
    saveExport: async record => { exports.push(record); return { kind: 'download', filename: record.filename } },
    logger: { warn () {} }
  })
  await store.putSession({
    meta: { id: 's_export', title: 'Provider pin', originProviderKey: 'origin-key', providerKey: 'saved-key' },
    payload
  })
  const md = await store.exportSession('s_export', 'md')
  const json = await store.exportSession('s_export', 'json')
  const mdAgain = await store.exportSession('s_export', 'md')
  assert.equal(md.kind, 'download')
  assert.equal(json.kind, 'download')
  assert.match(exports[0].content, /Provider lúc tạo: origin-key/)
  assert.match(exports[1].content, /"savedProviderKey": "provider\\|model\\|url"/)
  assert.notEqual(md.filename, mdAgain.filename)
  assert.ok(exports.every(item => /-[a-z0-9-]+-(provider-pin|provider-pin)\.(md|json)$/.test(item.filename)))
  assert.equal((await store.getMeta('s_export')).originProviderKey, 'origin-key')
  await store.updateMeta('s_export', { originProviderKey: 'rewritten' })
  assert.equal((await store.getMeta('s_export')).originProviderKey, 'origin-key')
})

test('production Dexie adapter declares two tables and exposes required session APIs', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/containers/sidepanel/components/ai_chat/session_store.ts'), 'utf8')
  assert.match(source, /super\(DB_NAME\)/)
  assert.match(source, /session_meta: 'id, lastActiveAt'/)
  assert.match(source, /session_payloads: 'id'/)
  for (const api of ['getRecord', 'putSession', 'updateMeta', 'allocateOrder', 'writeCheckpoint', 'saveSettled', 'deleteSession', 'listSessionsPage', 'migrateLegacyIfNeeded', 'exportSession']) {
    assert.match(source, new RegExp(`export const ${api}\\b`))
  }
  assert.match(source, /getNativeFileSystemAPI\(\)/)
  assert.match(source, /FileSaver\.saveAs/)
})
