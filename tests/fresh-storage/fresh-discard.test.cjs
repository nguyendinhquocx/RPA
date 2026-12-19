'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { fifoLocks } = require('./fifo-locks.cjs')
const { createFreshClaim } = require('../../src/services/storage/fresh/fresh-claim.js')
const { createFreshDiscard } = require('../../src/services/storage/fresh/fresh-discard.js')
const { createJournalRecovery, TX_KEY } = require('../../src/services/storage/fresh/journal-recovery.js')
function fixture () {
  const ticket = { token: 'ticket', installedAt: 1, version: '1', extensionId: 'fixture' }
  const state = { rpa_install_ticket_v1: ticket }
  let fail = false
  const storage = {
    async get (key) { return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async getAll () { return structuredClone(state) },
    async set (key, value) { state[key] = structuredClone(value); if (key === TX_KEY && fail) throw new Error('crash') },
    async remove (key) { delete state[key] }
  }
  const evidence = { browser: 'chrome', production: true, extensionId: 'fixture', version: '1', ticket, sync: {}, browserFiles: 'empty', indexedDb: 'empty' }
  return { state, storage, evidence, locks: fifoLocks(), now: () => 1000, setFail: x => { fail = x } }
}

test('discard unknown profile removes only its claim and ticket and preserves user data', async () => {
  const f = fixture()
  const claim = await createFreshClaim(f).claim(f.evidence)
  f.state.config = { userData: 'keep' }
  f.state.xfile = { rootDir: '/existing' }
  await createFreshDiscard(f).discard(claim.token)
  assert.deepEqual(f.state.config, { userData: 'keep' })
  assert.deepEqual(f.state.xfile, { rootDir: '/existing' })
  assert.equal(f.state.rpa_install_ticket_v1, undefined)
  assert.equal(f.state.rpa_storage_authority_v1, undefined)
  assert.equal(f.state[TX_KEY], undefined)
})

test('discard crash after journal is idempotently recoverable', async () => {
  const f = fixture()
  const claim = await createFreshClaim(f).claim(f.evidence)
  f.state.config = { userData: 'keep' }
  f.setFail(true)
  await assert.rejects(createFreshDiscard(f).discard(claim.token), /crash/)
  f.setFail(false)
  await createJournalRecovery(f).recover()
  assert.deepEqual(f.state.config, { userData: 'keep' })
  assert.equal(f.state.rpa_storage_authority_v1, undefined)
})

test('discard with stale token leaves claim and data untouched', async () => {
  const f = fixture()
  await createFreshClaim(f).claim(f.evidence)
  const before = structuredClone(f.state)
  await assert.rejects(createFreshDiscard(f).discard('wrong'), /claim/)
  assert.deepEqual(f.state, before)
})
