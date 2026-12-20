'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const core = require('../../src/containers/sidepanel/components/ai_chat/session_core.js')

class FakeTable {
  constructor () { this.rows = new Map() }
  async get (id) { const row = this.rows.get(id); return row == null ? undefined : structuredClone(row) }
  async put (row) { this.rows.set(row.id, structuredClone(row)); return row.id }
  async delete (id) { this.rows.delete(id) }
  async toArray () { return [...this.rows.values()].map(row => structuredClone(row)) }
}

function fakeDb () {
  const db = { session_meta: new FakeTable(), session_payloads: new FakeTable(), tail: Promise.resolve() }
  db.transaction = async (_mode, _meta, _payload, fn) => {
    let release
    const gate = new Promise(resolve => { release = resolve })
    const prior = db.tail
    db.tail = prior.catch(() => {}).then(() => gate)
    await prior.catch(() => {})
    const beforeMeta = new Map(db.session_meta.rows)
    const beforePayload = new Map(db.session_payloads.rows)
    try { return await fn() } catch (error) {
      db.session_meta.rows = beforeMeta
      db.session_payloads.rows = beforePayload
      throw error
    } finally { release() }
  }
  return db
}

function fakeStorage (initial = {}) {
  const values = structuredClone(initial)
  return {
    values,
    async get (key) { return { [key]: structuredClone(values[key]) } },
    async set (patch) { for (const [key, value] of Object.entries(patch)) values[key] = structuredClone(value) }
  }
}

function fakeLocks () {
  const tails = new Map()
  return { request (name, fn) {
    const previous = tails.get(name) || Promise.resolve()
    let release
    const gate = new Promise(resolve => { release = resolve })
    tails.set(name, previous.catch(() => {}).then(() => gate))
    return previous.catch(() => {}).then(fn).finally(release)
  } }
}

const payload = (text, savedProviderKey = 'p|m|u') => ({ version: 3, savedProviderKey, uiItems: [{ sender: 'You', message: text }], serviceMessages: [], images: {} })

function makeStore (options = {}) {
  return core.createSessionStore({
    db: options.db || fakeDb(),
    storage: options.storage || fakeStorage(),
    locks: options.locks,
    readLegacy: options.readLegacy,
    clearLegacy: options.clearLegacy,
    saveExport: options.saveExport,
    now: options.now || (() => 1700000000000),
    random: options.random || (() => 0.25),
    logger: { warn () {} }
  })
}

test('title, ids, attachments and interrupted state stay bounded and deterministic', () => {
  assert.equal(core.deriveTitle('  one\n two  '), 'one two')
  assert.equal(core.deriveTitle(''), 'Phiên mới')
  assert.equal(core.deriveTitle('x'.repeat(100)).length, 64)
  assert.equal(core.validateTitle('  A\n B  '), 'A B')
  assert.throws(() => core.validateTitle(' '.repeat(3)), /invalid-title/)
  assert.throws(() => core.validateTitle('x'.repeat(121)), /invalid-title/)
  assert.match(core.makeSessionId({ now: () => 35, random: () => 0.5 }), /^s_z_[0-9a-f]{8}$/)
  assert.match(core.makePendingId({ now: () => 35, random: () => 0.5 }), /^p_z_[0-9a-f]{8}$/)
  const serialized = core.capAttachmentsSerialize([{ status: 'pending' }, { status: 'ready', kind: 'file', name: 'a', size: 4, content: 'text', ignored: 1 }])
  assert.deepEqual(serialized, [{ kind: 'file', name: 'a', size: 4, content: 'text' }])
  const interrupted = core.toInterrupted({ status: 'running', pendingTurn: { pendingId: 'p1' } }, () => 42)
  assert.equal(interrupted.status, 'interrupted')
  assert.equal(interrupted.updatedAt, 42)
  assert.equal(core.toInterrupted(interrupted, () => 43), interrupted)
  assert.equal(core.toInterrupted({ status: 'idle' }).status, 'idle')
})

test('synchronous transition reservation blocks competing actions across a slow checkpoint', async () => {
  const owner = { sessionTransitionReserved: null }
  assert.equal(core.reserveTransition(owner, 'send'), true)
  let finishCheckpoint
  const checkpoint = new Promise(resolve => { finishCheckpoint = resolve })
  const sendSetup = (async () => { await checkpoint; core.releaseTransition(owner, 'send') })()
  assert.equal(core.reserveTransition(owner, 'switch'), false)
  assert.equal(core.reserveTransition(owner, 'delete'), false)
  assert.equal(core.reserveTransition(owner, 'new'), false)
  finishCheckpoint()
  await sendSetup
  assert.equal(core.reserveTransition(owner, 'switch'), true)
  assert.equal(core.releaseTransition(owner, 'send'), false)
  assert.equal(core.releaseTransition(owner, 'switch'), true)
})

test('migration predicate and legacy metadata preserve provider identity', () => {
  const old = payload('Explain this')
  assert.equal(core.shouldMigrate({ legacyMigrated: false }, old), true)
  assert.equal(core.shouldMigrate({ legacyMigrated: true }, old), false)
  assert.equal(core.shouldMigrate({ legacyMigrated: false }, { ...old, version: 2 }), false)
  const meta = core.buildLegacyMeta({ legacy: old, now: () => 100 })
  assert.equal(meta.id, core.EMPTY_ID)
  assert.equal(meta.title, 'Explain this')
  assert.equal(meta.providerKey, old.savedProviderKey)
  assert.equal(meta.originProviderKey, old.savedProviderKey)
  assert.equal(meta.messageCount, 1)
})

test('markdown/json export names include provider provenance and collision suffix', () => {
  const meta = { id: 's1', title: 'Thử phiên', createdAt: 100, updatedAt: 200, originProviderKey: 'origin', providerKey: 'saved' }
  const markdown = core.buildExportMarkdown(meta, { ...payload('Question'), uiItems: [{ sender: 'You', message: 'Question', attachments: [{ kind: 'file', name: 'note.txt', content: 'hello' }] }] })
  assert.match(markdown, /^# Thử phiên/m)
  assert.match(markdown, /Provider lúc tạo: origin/)
  assert.match(markdown, /```text\nhello\n```/)
  const one = core.buildExportFilename(meta, 'md', () => new Date(2024, 0, 2, 3, 4, 5).getTime(), { suffix: '1-a' })
  const two = core.buildExportFilename(meta, 'md', () => new Date(2024, 0, 2, 3, 4, 5).getTime(), { suffix: '2-b' })
  assert.notEqual(one, two)
  assert.match(one, /^chat-20240102-030405-1-a-thu-phien\.md$/)
  assert.match(core.buildExportFilename({ title: '!!!' }, 'json', () => 0, { suffix: 'unique' }), /-session\.json$/)
  const autoOne = core.buildExportFilename(meta, 'json', () => 1700000000000, { random: () => 0.5 })
  const autoTwo = core.buildExportFilename(meta, 'json', () => 1700000000000, { random: () => 0.5 })
  assert.notEqual(autoOne, autoTwo)
})

test('Dexie-shaped store atomically writes records, pages metas and fences stale payload order', async () => {
  const store = makeStore()
  const meta = await store.putSession({ meta: { id: 's1', title: 'A', originProviderKey: 'origin', providerKey: 'p1' }, payload: payload('old', 'p1') })
  assert.equal(meta.orderCounter, 0)
  const first = await store.writeCheckpoint({ id: 's1', pendingTurn: { pendingId: 'p1', prompt: 'run', attachments: [], startedAt: 1 } })
  const second = await store.writeCheckpoint({ id: 's1', pendingTurn: { pendingId: 'p2', prompt: 'run2', attachments: [], startedAt: 2 } })
  const third = await store.writeCheckpoint({ id: 's1', pendingTurn: { pendingId: 'p3', prompt: 'run3', attachments: [], startedAt: 3 } })
  assert.equal(second.order, first.order + 1)
  assert.equal(third.order, second.order + 1)
  const newest = await store.saveSettled({ id: 's1', payload: payload('new', 'provider-b'), metaPatch: { messageCount: 7, providerKey: 'provider-b', updatedAt: 8 }, pendingId: 'p2', order: second.order })
  assert.deepEqual(newest, { ok: true, payloadApplied: true })
  assert.equal((await store.getRecord('s1')).payload.uiItems[0].message, 'new')
  const stale = await store.saveSettled({ id: 's1', payload: payload('late-old', 'provider-a'), metaPatch: { messageCount: 99, providerKey: 'provider-a', updatedAt: 99 }, pendingId: 'p1', order: first.order })
  assert.deepEqual(stale, { ok: true, payloadApplied: false })
  const record = await store.getRecord('s1')
  assert.equal(record.payload.uiItems[0].message, 'new')
  assert.equal(record.meta.messageCount, 7)
  assert.equal(record.meta.providerKey, 'provider-b')
  assert.equal(record.meta.originProviderKey, 'origin')
  assert.equal(record.meta.pendingTurn.pendingId, 'p3')
  const clearOrder = await store.allocateOrder('s1')
  const cleared = await store.saveSettled({ id: 's1', payload: payload('clear'), metaPatch: { messageCount: 0, providerKey: 'clear-provider' }, order: clearOrder.order })
  assert.equal(cleared.payloadApplied, true)
  assert.equal((await store.getMeta('s1')).pendingTurn.pendingId, 'p3')
  const newestClear = await store.saveSettled({ id: 's1', payload: payload('done'), metaPatch: { messageCount: 8, providerKey: 'stale-provider' }, pendingId: 'p3', order: third.order })
  assert.equal(newestClear.payloadApplied, false)
  assert.equal((await store.getRecord('s1')).payload.uiItems[0].message, 'clear')
  assert.equal((await store.getMeta('s1')).messageCount, 0)
  assert.equal((await store.getMeta('s1')).providerKey, 'clear-provider')
  assert.equal((await store.getMeta('s1')).pendingTurn, undefined)
  assert.equal((await store.getMeta('s1')).status, 'idle')
  const missing = await store.saveSettled({ id: 'missing', payload: payload('x'), metaPatch: {}, pendingId: 'x', order: 3 })
  assert.deepEqual(missing, { ok: false, reason: 'deleted', payloadApplied: false })
  await store.putSession({ meta: { id: 's2', title: 'B', lastActiveAt: 1700000000100 }, payload: payload('b') })
  const page = await store.listSessionsPage({ offset: 0, limit: 1 })
  assert.equal(page.items[0].id, 's2')
  assert.equal(page.hasMore, true)
})

test('dismiss clears only the matching persisted pending checkpoint', async () => {
  const store = makeStore()
  await store.putSession({ meta: { id: 's1' }, payload: payload('start') })
  await store.writeCheckpoint({ id: 's1', pendingTurn: { pendingId: 'p1', prompt: 'first', attachments: [], startedAt: 1 } })
  const cleared = await store.clearPendingTurn('s1', 'p1')
  assert.equal(cleared.ok, true)
  assert.equal(cleared.meta.pendingTurn, undefined)
  assert.equal((await store.getMeta('s1')).pendingTurn, undefined)
  assert.equal((await store.getMeta('s1')).status, 'idle')

  await store.writeCheckpoint({ id: 's1', pendingTurn: { pendingId: 'p2', prompt: 'newer', attachments: [], startedAt: 2 } })
  const staleDismiss = await store.clearPendingTurn('s1', 'p1')
  assert.deepEqual(staleDismiss, { ok: false, reason: 'pending-mismatch' })
  assert.equal((await store.getMeta('s1')).pendingTurn.pendingId, 'p2')
})

test('dismiss ignores a delayed clear result after switching sessions', async () => {
  let finishClear
  const store = { clearPendingTurn: () => new Promise(resolve => { finishClear = resolve }) }
  const metaA = { id: 's1', pendingTurn: { pendingId: 'p1' } }
  const metaB = { id: 's2', pendingTurn: { pendingId: 'p2' } }
  const owner = { activeSessionId: 's1', activeMeta: metaA, updates: [], setState (patch) { this.updates.push(patch) } }
  const errors = []
  const dismiss = core.dismissPendingTurnIfCurrent({ owner, store, id: 's1', pendingId: 'p1', onError: error => errors.push(error) })

  owner.activeSessionId = 's2'
  owner.activeMeta = metaB
  finishClear({ ok: true, meta: { id: 's1' } })
  assert.equal(await dismiss, false)
  assert.strictEqual(owner.activeMeta, metaB)
  assert.deepEqual(owner.updates, [])
  assert.deepEqual(errors, [])
})

test('dismiss ignores rejection UI after switching sessions', async () => {
  let rejectClear
  const store = { clearPendingTurn: () => new Promise((_resolve, reject) => { rejectClear = reject }) }
  const metaA = { id: 's1', pendingTurn: { pendingId: 'p1' } }
  const metaB = { id: 's2', pendingTurn: { pendingId: 'p2' } }
  const owner = { activeSessionId: 's1', activeMeta: metaA, updates: [], setState (patch) { this.updates.push(patch) } }
  const errors = []
  const dismiss = core.dismissPendingTurnIfCurrent({ owner, store, id: 's1', pendingId: 'p1', onError: error => errors.push(error) })

  owner.activeSessionId = 's2'
  owner.activeMeta = metaB
  rejectClear(new Error('storage unavailable'))
  assert.equal(await dismiss, false)
  assert.strictEqual(owner.activeMeta, metaB)
  assert.deepEqual(owner.updates, [])
  assert.deepEqual(errors, [])
})

test('intentional blank active session stays blank while a deleted active id falls back', async () => {
  const storage = fakeStorage()
  const store = makeStore({ storage })
  const metas = [{ id: 'recent', lastActiveAt: 10 }]

  await store.saveState({ activeSessionId: null })
  const blank = await store.loadState()
  assert.equal(blank.hasActiveSessionId, true)
  assert.equal(core.resolveActiveSessionId(blank, metas), null)

  await store.saveState({ activeSessionId: 'deleted-session' })
  const deleted = await store.loadState()
  assert.equal(core.resolveActiveSessionId(deleted, metas), 'recent')

  const missing = await makeStore({ storage: fakeStorage() }).loadState()
  assert.equal(missing.hasActiveSessionId, false)
  assert.equal(core.resolveActiveSessionId(missing, metas), 'recent')
})

test('order allocation remains durable across store instances and delete removes both rows', async () => {
  const db = fakeDb()
  const storage = fakeStorage()
  const first = makeStore({ db, storage })
  await first.putSession({ meta: { id: 's1' }, payload: payload('1') })
  const restarted = makeStore({ db, storage })
  const [a, b] = await Promise.all([first.allocateOrder('s1'), restarted.allocateOrder('s1')])
  assert.equal(Math.abs(a.order - b.order), 1)
  const checkpoint = await restarted.writeCheckpoint({ id: 's1', pendingTurn: { pendingId: 'p', prompt: 'prompt', attachments: [], startedAt: 9 } })
  assert.ok(checkpoint.order > Math.max(a.order, b.order))
  assert.equal((await restarted.getMeta('s1')).orderCounter, checkpoint.order)
  assert.equal(await restarted.deleteSession('s1'), true)
  assert.equal(await restarted.getRecord('s1'), null)
})

test('legacy read error leaves migration retryable; confirmed read migrates then clears', async () => {
  const storage = fakeStorage()
  let reads = 0
  let clears = 0
  const db = fakeDb()
  const store = makeStore({ db, storage, readLegacy: async () => { reads++; return reads === 1 ? { status: 'error', error: new Error('temporary') } : { status: 'ok', value: payload('legacy') } }, clearLegacy: async () => { clears++ } })
  assert.equal((await store.migrateLegacyIfNeeded()).legacyMigrated, false)
  assert.equal(await store.getRecord(core.EMPTY_ID), null)
  const migrated = await store.migrateLegacyIfNeeded()
  assert.equal(migrated.legacyMigrated, true)
  assert.equal(migrated.activeSessionId, core.EMPTY_ID)
  assert.equal((await store.getRecord(core.EMPTY_ID)).payload.uiItems[0].message, 'legacy')
  assert.deepEqual(Object.keys(storage.values[core.SESSION_STATE_KEY]).sort(), ['activeSessionId', 'legacyMigrated', 'version'])
  assert.equal(clears, 1)
})

test('migration retries after record write/state crash; flag prevents duplicate import and retries clear only', async () => {
  const db = fakeDb()
  const storage = fakeStorage()
  const baseSet = storage.set.bind(storage)
  let failFlagOnce = true
  storage.set = async patch => {
    if (failFlagOnce && patch[core.SESSION_STATE_KEY] && patch[core.SESSION_STATE_KEY].legacyMigrated) {
      failFlagOnce = false
      throw new Error('crash-before-flag')
    }
    return baseSet(patch)
  }
  let reads = 0
  let clears = 0
  const store = makeStore({ db, storage, readLegacy: async () => { reads++; return { status: 'ok', value: payload('legacy') } }, clearLegacy: async () => { clears++; if (clears === 1) throw new Error('crash-during-clear') } })
  await assert.rejects(store.migrateLegacyIfNeeded(), /crash-before-flag/)
  assert.ok(await store.getRecord(core.EMPTY_ID))
  const state = await store.migrateLegacyIfNeeded()
  assert.equal(state.legacyMigrated, true)
  assert.equal(reads, 2)
  assert.equal(clears, 1)
  await store.migrateLegacyIfNeeded()
  assert.equal(reads, 2)
  assert.equal(clears, 2)
})

test('migration is idempotent across two store windows sharing navigator lock', async () => {
  const db = fakeDb()
  const storage = fakeStorage()
  const locks = fakeLocks()
  let reads = 0
  const create = () => makeStore({ db, storage, locks, readLegacy: async () => { reads++; await Promise.resolve(); return { status: 'ok', value: payload('legacy') } } })
  const [a, b] = await Promise.all([create().migrateLegacyIfNeeded(), create().migrateLegacyIfNeeded()])
  assert.equal(a.legacyMigrated, true)
  assert.equal(b.legacyMigrated, true)
  assert.equal(reads, 1)
  assert.equal((await db.session_meta.toArray()).filter(row => row.id === core.EMPTY_ID).length, 1)
})

test('pre-existing legacy meta survives while migration fills missing payload', async () => {
  const db = fakeDb()
  const storage = fakeStorage()
  await db.session_meta.put({ id: core.EMPTY_ID, title: 'kept', schemaVersion: 1, providerKey: 'x', originProviderKey: 'x', lastActiveAt: 1 })
  const store = makeStore({ db, storage, readLegacy: async () => ({ status: 'ok', value: payload('new') }) })
  await store.migrateLegacyIfNeeded()
  assert.equal((await store.getMeta(core.EMPTY_ID)).title, 'kept')
  assert.equal((await store.getPayload(core.EMPTY_ID)).payload.uiItems[0].message, 'new')
})
