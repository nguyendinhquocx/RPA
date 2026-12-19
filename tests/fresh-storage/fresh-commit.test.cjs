'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createFreshClaim } = require('../../src/services/storage/fresh/fresh-claim.js')
const { createFreshCommit } = require('../../src/services/storage/fresh/fresh-commit.js')
const { createJournalRecovery, TX_KEY } = require('../../src/services/storage/fresh/journal-recovery.js')
const { fifoLocks } = require('./fifo-locks.cjs')

function fixture () {
  let clock = 1000
  let failAfterJournal = false
  const ticket = { token: 'ticket', installedAt: 1, version: '1', extensionId: 'fixture' }
  const state = { rpa_install_ticket_v1: ticket }
  const storage = {
    async get (key) { return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async getAll () { return structuredClone(state) },
    async set (key, value) { state[key] = structuredClone(value); if (key === TX_KEY && failAfterJournal) throw new Error('fixture crash') },
    async remove (key) { delete state[key] }
  }
  const locks = fifoLocks()
  const now = () => clock
  const evidence = { browser: 'chrome', production: true, extensionId: 'fixture', version: '1', ticket, sync: {}, browserFiles: 'empty', indexedDb: 'empty' }
  return { state, locks, storage, now, evidence, validateRoot: value => value === '/fixture/home', setNow: x => { clock = x }, crashOnJournal: () => { failAfterJournal = true }, resume: () => { failAfterJournal = false } }
}

for (const mode of ['browser', 'xfile']) {
  test(`fresh ${mode} decision consumes claim once and recovers idempotently`, async () => {
    const f = fixture()
    const claim = await createFreshClaim(f).claim(f.evidence)
    const commit = createFreshCommit(f)
    const result = await commit.decide({ token: claim.token, evidence: f.evidence, decision: mode, rootDir: mode === 'xfile' ? '/fixture/home' : undefined, probeReceipt: mode === 'xfile' ? { token: claim.token, rootDir: '/fixture/home', ok: true } : undefined })
    assert.equal(result.status, 'recovered')
    assert.equal(f.state.config.storageMode, mode)
    assert.equal(f.state.rpa_storage_authority_v1.decision, mode)
    assert.equal(f.state.rpa_storage_authority_v1.source, mode === 'xfile' ? 'fresh-auto' : 'fresh-fallback')
    assert.equal('rpa_install_ticket_v1' in f.state, false)
    assert.equal(TX_KEY in f.state, false)
    if (mode === 'xfile') assert.equal(f.state.xfile.rootDir, '/fixture/home')
    else assert.equal('xfile' in f.state, false)
  })
}

test('stale claimant or evidence and unrelated data never write a decision', async () => {
  for (const scenario of ['expired', 'wrong-token', 'unknown-files', 'unrelated-data', 'invalid-root']) {
    const f = fixture()
    const claim = await createFreshClaim(f).claim(f.evidence)
    const input = { token: claim.token, evidence: structuredClone(f.evidence), decision: 'xfile', rootDir: '/fixture/home', probeReceipt: { token: claim.token, rootDir: '/fixture/home', ok: true } }
    if (scenario === 'expired') f.setNow(claim.leaseExpiresAt + 1)
    if (scenario === 'wrong-token') input.token = 'wrong'
    if (scenario === 'unknown-files') input.evidence.browserFiles = 'unknown'
    if (scenario === 'unrelated-data') f.state.config = { userData: 'sentinel' }
    if (scenario === 'invalid-root') input.rootDir = '../bad'
    const before = structuredClone(f.state)
    await assert.rejects(createFreshCommit(f).decide(input))
    assert.deepEqual(f.state, before)
  }
})

test('crash after committed journal can recover without rerunning probe', async () => {
  const f = fixture()
  const claim = await createFreshClaim(f).claim(f.evidence)
  f.crashOnJournal()
  await assert.rejects(createFreshCommit(f).decide({ token: claim.token, evidence: f.evidence, decision: 'browser' }), /fixture crash/)
  assert.equal(f.state[TX_KEY].kind, 'fresh-fallback')
  f.resume()
  await createJournalRecovery(f).recover()
  assert.equal(f.state.config.storageMode, 'browser')
  assert.equal(TX_KEY in f.state, false)
})
