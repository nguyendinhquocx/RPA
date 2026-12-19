'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createFreshClaim, AUTHORITY_KEY, TX_KEY } = require('../../src/services/storage/fresh/fresh-claim.js')
const { fifoLocks } = require('./fifo-locks.cjs')
function fixture () {
  let now = 1000
  const state = { rpa_install_ticket_v1: { token: 'install-ticket', installedAt: 1, extensionId: 'fixture', version: '1' } }
  const storage = {
    async get (key) { return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async getAll () { return structuredClone(state) },
    async set (key, value) { state[key] = structuredClone(value) }
  }
  return { state, storage, locks: fifoLocks(), now: () => now, setNow: value => { now = value } }
}

const evidence = () => ({ browser: 'chrome', production: true, extensionId: 'fixture', version: '1', ticket: { token: 'install-ticket', installedAt: 1, extensionId: 'fixture', version: '1' }, sync: {}, browserFiles: 'empty', indexedDb: 'empty' })

test('simultaneous claimants elect one, expired lease can be reclaimed and fences old claimant', async () => {
  const f = fixture()
  const api = createFreshClaim(f)
  const outcomes = await Promise.all([api.claim(evidence()), api.claim(evidence())])
  const winner = outcomes.find(x => x.status === 'claimed')
  assert.equal(outcomes.filter(x => x.status === 'claimed').length, 1)
  assert.equal(outcomes.filter(x => x.status === 'busy').length, 1)
  assert.equal(await api.stillOwns(winner.token), true)
  f.setNow(11001)
  const reclaimed = await api.claim(evidence())
  assert.equal(reclaimed.status, 'claimed')
  assert.notEqual(reclaimed.token, winner.token)
  assert.equal(await api.stillOwns(winner.token), false)
  assert.equal(await api.stillOwns(reclaimed.token), true)
})

test('ownership guard rejects corrupted claim or altered ticket even with unchanged token', async () => {
  for (const mutate of [
    f => { f.state[AUTHORITY_KEY].profileFresh = false },
    f => { f.state[AUTHORITY_KEY].leaseExpiresAt = 0 },
    f => { f.state[AUTHORITY_KEY].startedAt = NaN },
    f => { f.state.rpa_install_ticket_v1 = { token: 'install-ticket' } },
    f => { f.state.rpa_install_ticket_v1.version = 'changed' }
  ]) {
    const f = fixture()
    const api = createFreshClaim(f)
    const owner = await api.claim(evidence())
    mutate(f)
    assert.equal(await api.stillOwns(owner.token), false)
  }
  const f = fixture()
  const api = createFreshClaim(f)
  const owner = await api.claim(evidence())
  f.setNow(NaN)
  assert.equal(await api.stillOwns(owner.token), false)
})

test('missing or mismatched ticket, existing journal, malformed or decided authority do not get overwritten', async () => {
  for (const scenario of ['missing-ticket', 'wrong-ticket', 'journal', 'bad-authority', 'decided']) {
    const f = fixture()
    if (scenario === 'missing-ticket') delete f.state.rpa_install_ticket_v1
    if (scenario === 'journal') f.state[TX_KEY] = { txId: 'existing' }
    if (scenario === 'bad-authority') f.state[AUTHORITY_KEY] = { state: 'probing', token: 'x' }
    if (scenario === 'decided') f.state[AUTHORITY_KEY] = { state: 'decided', decision: 'browser' }
    const before = structuredClone(f.state)
    const input = evidence()
    if (scenario === 'wrong-ticket') input.ticket.token = 'wrong'
    await assert.rejects(createFreshClaim(f).claim(input))
    assert.deepEqual(f.state, before)
  }
})
