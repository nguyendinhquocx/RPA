'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createJournalRecovery, TX_KEY } = require('../../src/services/storage/fresh/journal-recovery.js')

const copy = value => value === undefined ? undefined : structuredClone(value)
const CLAIM = 'a'.repeat(32)
const installTicket = { token: 'install-ticket', installedAt: 1, version: '1', extensionId: 'fixture' }
const tx = () => ({
  schema: 1, txId: 'tx-1', token: CLAIM, kind: 'fresh-auto', phase: 'apply', startedAt: 123,
  keys: {
    rpa_install_ticket_v1: { before: { present: true, value: installTicket }, target: { present: false } },
    rpa_storage_authority_v1: { before: { present: true, value: { state: 'probing', profileFresh: true, token: CLAIM, installTicketToken: 'install-ticket', installTicket, startedAt: 1, probeDeadlineAt: 5001, leaseExpiresAt: 10001 } }, target: { present: true, value: { state: 'decided', decision: 'xfile', source: 'fresh-auto', profileFresh: true, token: CLAIM, decidedAt: 123 } } },
    xfile: { before: { present: false }, target: { present: true, value: { rootDir: '/fixture/home' } } },
    config: { before: { present: false }, target: { present: true, value: { storageMode: 'xfile' } } }
  }
})
function fixture (journal, crashAfter = Infinity, crashBefore = Infinity) {
  const state = { [TX_KEY]: copy(journal), rpa_install_ticket_v1: copy(tx().keys.rpa_install_ticket_v1.before.value), rpa_storage_authority_v1: copy(tx().keys.rpa_storage_authority_v1.before.value) }
  const events = []
  let operations = 0
  const locks = { request: async (name, options, fn) => { events.push('lock:' + name); assert.equal(options.mode, 'exclusive'); return fn() } }
  const beforeWrite = () => { if (operations + 1 === crashBefore) throw new Error('simulated failure before write') }
  const maybeCrash = () => { if (++operations === crashAfter) throw new Error('simulated crash after durable write') }
  const storage = {
    async get (key) { return copy(state[key]) },
    async set (key, value) { beforeWrite(); state[key] = copy(value); events.push('set:' + key); maybeCrash() },
    async remove (key) { beforeWrite(); delete state[key]; events.push('remove:' + key); maybeCrash() }
  }
  return { state, locks, storage, events }
}

test('recovery completes committed target after every simulated crash boundary', async () => {
  for (let boundary = 1; boundary <= 5; boundary++) {
    const f = fixture(tx(), boundary)
    const recovery = createJournalRecovery(f)
    await assert.rejects(recovery.recover(), /simulated crash/)
    // Simulates restart with the same durable fixture state, but no further crash.
    const resumed = fixture(undefined)
    for (const key of Object.keys(resumed.state)) delete resumed.state[key]
    Object.assign(resumed.state, structuredClone(f.state))
    await createJournalRecovery(resumed).recover()
    assert.equal(TX_KEY in resumed.state, false)
    assert.equal('rpa_install_ticket_v1' in resumed.state, false)
    assert.deepEqual(resumed.state.rpa_storage_authority_v1, { state: 'decided', decision: 'xfile', source: 'fresh-auto', profileFresh: true, token: CLAIM, decidedAt: 123 })
    assert.deepEqual(resumed.state.xfile, { rootDir: '/fixture/home' })
    assert.deepEqual(resumed.state.config, { storageMode: 'xfile' })
  }
})

test('failure before every write remains recoverable and read errors do not mutate', async () => {
  for (let boundary = 1; boundary <= 5; boundary++) {
    const f = fixture(tx(), Infinity, boundary)
    await assert.rejects(createJournalRecovery(f).recover(), /before write/)
    const resumed = fixture(undefined)
    for (const key of Object.keys(resumed.state)) delete resumed.state[key]
    Object.assign(resumed.state, structuredClone(f.state))
    await createJournalRecovery(resumed).recover()
    assert.equal(TX_KEY in resumed.state, false)
    assert.equal(resumed.state.config.storageMode, 'xfile')
  }
  const f = fixture(tx())
  const before = structuredClone(f.state)
  const originalGet = f.storage.get
  f.storage.get = async key => { if (key === 'xfile') throw new Error('read error'); return originalGet(key) }
  await assert.rejects(createJournalRecovery(f).recover(), /read error/)
  assert.deepEqual(f.state, before)
})

test('home pending and malformed journal block without any mutation', async () => {
  for (const journal of [null, { ...tx(), kind: 'home-save', phase: 'native-uncertain' }, { ...tx(), txId: '' }, { ...tx(), keys: { config: { target: { present: true, value: {} } } } }]) {
    const f = fixture(journal)
    const before = structuredClone(f.state)
    await assert.rejects(createJournalRecovery(f).recover(), /home-uncertain|invalid journal/)
    assert.deepEqual(f.state, before)
  }
})

test('invalid kind-specific targets never replay or erase config', async () => {
  const bad = [
    { ...tx(), kind: 'discard-claim' },
    { ...tx(), keys: { ...tx().keys, config: { before: { present: true, value: { theme: 'dark' } }, target: { present: false } } } },
    { ...tx(), keys: { ...tx().keys, config: { before: { present: true, value: { theme: 'dark' } }, target: { present: true, value: 'not-an-object' } } } },
    { ...tx(), keys: { ...tx().keys, rpa_storage_authority_v1: { before: { present: false }, target: { present: true, value: { decision: 'browser' } } } } }
  ]
  for (const journal of bad) {
    const f = fixture(journal)
    const before = structuredClone(f.state)
    await assert.rejects(createJournalRecovery(f).recover(), /invalid journal/)
    assert.deepEqual(f.state, before)
  }
})

test('fresh journal cannot overwrite an existing config sentinel', async () => {
  const journal = tx()
  journal.kind = 'fresh-fallback'
  journal.keys.config = { before: { present: true, value: { theme: 'dark', userData: 'keep' } }, target: { present: true, value: { storageMode: 'browser' } } }
  journal.keys.rpa_storage_authority_v1.target.value.decision = 'browser'
  journal.keys.rpa_storage_authority_v1.target.value.source = 'fresh-fallback'
  delete journal.keys.xfile
  const f = fixture(journal)
  f.state.config = { theme: 'dark', userData: 'keep' }
  const before = structuredClone(f.state)
  await assert.rejects(createJournalRecovery(f).recover(), /invalid journal/)
  assert.deepEqual(f.state, before)
})

test('unexpected current key state blocks recovery before any mutation', async () => {
  const f = fixture(tx())
  f.state.config = { theme: 'externally-changed' }
  const before = structuredClone(f.state)
  await assert.rejects(createJournalRecovery(f).recover(), /journal conflict/)
  assert.deepEqual(f.state, before)
})

test('quarantine blocks recovery of fresh XFile journal without mutating state', async () => {
  const f = fixture(tx())
  f.state.rpa_xfile_quarantine_v1 = { homeJournal: { pending: true } }
  const before = structuredClone(f.state)
  await assert.rejects(createJournalRecovery(f).recover(), /xfile-quarantined/)
  assert.deepEqual(f.state, before)
})

test('discard-claim cannot delete a decided authority', async () => {
  const decided = { state: 'decided', source: 'user', decision: 'xfile', token: 'token-1', profileFresh: true, decidedAt: 1 }
  const journal = { schema: 1, txId: 'tx-2', token: 'token-1', kind: 'discard-claim', startedAt: 1, keys: { rpa_storage_authority_v1: { before: { present: true, value: decided }, target: { present: false } } } }
  const f = fixture(journal)
  f.state.rpa_storage_authority_v1 = decided
  const before = structuredClone(f.state)
  await assert.rejects(createJournalRecovery(f).recover(), /invalid journal/)
  assert.deepEqual(f.state, before)
})

test('fresh authority missing decidedAt is malformed', async () => {
  const journal = tx()
  delete journal.keys.rpa_storage_authority_v1.target.value.decidedAt
  const f = fixture(journal)
  const before = structuredClone(f.state)
  await assert.rejects(createJournalRecovery(f).recover(), /invalid journal/)
  assert.deepEqual(f.state, before)
})

test('a pending native marker blocks recovery until policy-aware escape exists', async () => {
  const f = fixture(tx())
  f.state.rpa_storage_native_ops_v1 = { pending: { token: 'op' } }
  const before = structuredClone(f.state)
  await assert.rejects(createJournalRecovery(f).recover(), /pending-native-op/)
  assert.deepEqual(f.state, before)
})

test('recovery holds storage-state before config lock and applies deterministic order', async () => {
  const f = fixture(tx())
  await createJournalRecovery(f).recover()
  assert.deepEqual(f.events, [
    'lock:uivision:rpa:storage-state:v1', 'lock:uivision:rpa:config:v1',
    'remove:rpa_install_ticket_v1', 'set:rpa_storage_authority_v1', 'set:xfile', 'set:config', 'remove:' + TX_KEY
  ])
})
