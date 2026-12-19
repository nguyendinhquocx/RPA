'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createFreshClaim } = require('../../src/services/storage/fresh/fresh-claim.js')
const { createFreshCommit } = require('../../src/services/storage/fresh/fresh-commit.js')
const { probeTargetDir } = require('../../src/services/storage/fresh/probe.js')
const { fifoLocks } = require('./fifo-locks.cjs')

function fixture () {
  const ticket = { token: 'ticket', installedAt: 1, version: '1', extensionId: 'fixture' }
  const state = { rpa_install_ticket_v1: ticket }
  const files = new Map([['/fixture/home/macros/sentinel', 'keep']])
  const dirs = new Set(['/fixture/home/macros'])
  const storage = {
    async get (key) { return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async getAll () { return structuredClone(state) },
    async set (key, value) { state[key] = structuredClone(value) },
    async remove (key) { delete state[key] }
  }
  const host = {
    async directoryExists (p) { return dirs.has(p) },
    async fileExists (p) { return files.has(p) },
    async createDirectory (p) { if (dirs.has(p)) return false; dirs.add(p); return true },
    async writeAllText (p, value) { if (files.has(p)) throw new Error('exists'); files.set(p, value); return true },
    async readAllText (p) { return files.get(p) },
    async deleteFile (p) { return files.delete(p) },
    async list (p) { return [...dirs, ...files.keys()].filter(x => x.startsWith(p + '/') && !x.slice(p.length + 1).includes('/')).map(x => x.slice(p.length + 1)) },
    async removeDirectory (p) { return dirs.delete(p) }
  }
  const evidence = { browser: 'chrome', production: true, extensionId: 'fixture', version: '1', ticket, sync: {}, browserFiles: 'empty', indexedDb: 'empty' }
  return { state, files, dirs, host, evidence, locks: fifoLocks(), storage, now: () => 1000, validateRoot: root => root === '/fixture/home' }
}

async function probe (f, claimApi, token) {
  return probeTargetDir({ targetDir: '/fixture/home/macros', host: f.host, join: (a, b) => a + '/' + b, guard: () => claimApi.stillOwns(token), timeoutMs: 500 })
}

test('fresh simulated flow probes before XFile decision without changing sentinel', async () => {
  const f = fixture()
  const claimApi = createFreshClaim(f)
  const claim = await claimApi.claim(f.evidence)
  assert.equal((await probe(f, claimApi, claim.token)).ok, true)
  await createFreshCommit(f).decide({ token: claim.token, evidence: f.evidence, decision: 'xfile', rootDir: '/fixture/home', probeReceipt: { token: claim.token, rootDir: '/fixture/home', ok: true } })
  assert.equal(f.state.config.storageMode, 'xfile')
  assert.equal(f.files.get('/fixture/home/macros/sentinel'), 'keep')
  assert.equal(f.files.size, 1)
})

test('probe capability failure commits Browser and never seeds XFile', async () => {
  const f = fixture()
  // Genuine capability failure (read-back mismatch) — duplicate-create=true
  // alone is now accepted mkdir-p semantics, proven by the token round-trip.
  f.host.readAllText = async () => 'wrong-token'
  const claimApi = createFreshClaim(f)
  const claim = await claimApi.claim(f.evidence)
  await assert.rejects(probe(f, claimApi, claim.token), /token-mismatch/)
  await createFreshCommit(f).decide({ token: claim.token, evidence: f.evidence, decision: 'browser' })
  assert.equal(f.state.config.storageMode, 'browser')
  assert.equal(f.state.xfile, undefined)
  assert.equal(f.files.get('/fixture/home/macros/sentinel'), 'keep')
})

test('new unrelated browser state after probe prevents committing decision', async () => {
  const f = fixture()
  const claimApi = createFreshClaim(f)
  const claim = await claimApi.claim(f.evidence)
  await probe(f, claimApi, claim.token)
  f.state.config = { userData: 'keep' }
  await assert.rejects(createFreshCommit(f).decide({ token: claim.token, evidence: f.evidence, decision: 'xfile', rootDir: '/fixture/home', probeReceipt: { token: claim.token, rootDir: '/fixture/home', ok: true } }), /fresh proof missing/)
  assert.deepEqual(f.state.config, { userData: 'keep' })
})
