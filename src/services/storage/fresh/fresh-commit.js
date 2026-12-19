'use strict'

// Standalone decision prototype. Evidence collection, probe receipt binding,
// write barriers, runtime adapter and browser/host crash semantics must be
// established before wiring; injected evidence is not itself proof.
const { CONFIG_LOCK } = require('./config-store.js')
const { validClaim, AUTHORITY_KEY, TX_KEY } = require('./fresh-claim.js')
const { classifyFreshEvidence } = require('./fresh-proof.js')
const { recoverLocked, validateJournal } = require('./journal-recovery.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const TICKET_KEY = 'rpa_install_ticket_v1'

function createFreshCommit ({ locks, storage, now = Date.now, validateRoot }) {
  async function decide ({ token, evidence, decision, rootDir, macroDir, probeReceipt }) {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    if (!['browser', 'xfile'].includes(decision) || typeof token !== 'string' || !token) throw new Error('invalid decision')
    if (decision === 'xfile' && (typeof rootDir !== 'string' || typeof validateRoot !== 'function' || validateRoot(rootDir) !== true ||
        !probeReceipt || probeReceipt.ok !== true || probeReceipt.token !== token || probeReceipt.rootDir !== rootDir ||
        (macroDir !== undefined && (typeof macroDir !== 'string' || !macroDir || probeReceipt.macroDir !== macroDir)))) throw new Error('invalid probe receipt')
    if (decision === 'browser' && (rootDir !== undefined || macroDir !== undefined || probeReceipt !== undefined)) throw new Error('invalid fallback target')
    return locks.request(STORAGE_LOCK, { mode: 'exclusive' }, () =>
      locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
        const all = await storage.getAll()
        if (!all || typeof all !== 'object' || Array.isArray(all) || all[TX_KEY] !== undefined) throw new Error('storage busy')
        const claim = all[AUTHORITY_KEY]
        const ticket = all[TICKET_KEY]
        const time = now()
        if (!validClaim(claim, ticket) || claim.token !== token || !Number.isFinite(time) ||
            time < claim.startedAt || time > claim.leaseExpiresAt) throw new Error('claim expired or invalid')
        const local = { ...all }
        delete local[AUTHORITY_KEY]
        if (classifyFreshEvidence({ ...evidence, local }).status !== 'fresh-candidate') throw new Error('fresh proof missing')
        const kind = decision === 'xfile' ? 'fresh-auto' : 'fresh-fallback'
        const config = { storageMode: decision, macroFreshInstall: true, openAiChatTabOnce: true, showTestCaseTab: false, showClassicMacros: false, configBornFresh: true }
        if (decision === 'xfile' && macroDir !== undefined) config.macroDir = macroDir
        const authority = { state: 'decided', decision, source: kind, profileFresh: true, token, decidedAt: time }
        const journal = {
          schema: 1, txId: token, token, kind, phase: 'apply', startedAt: time,
          keys: {
            [TICKET_KEY]: { before: { present: true, value: ticket }, target: { present: false } },
            [AUTHORITY_KEY]: { before: { present: true, value: claim }, target: { present: true, value: authority } },
            config: { before: { present: false }, target: { present: true, value: config } }
          }
        }
        if (decision === 'xfile') journal.keys.xfile = { before: { present: false }, target: { present: true, value: { rootDir } } }
        validateJournal(journal)
        // Last synchronous lease check immediately before the journal write.
        // The locks remain held; queued claimants cannot overtake this commit.
        const commitTime = now()
        if (!Number.isFinite(commitTime) || commitTime < claim.startedAt || commitTime > claim.leaseExpiresAt) throw new Error('claim expired')
        await storage.set(TX_KEY, journal)
        return recoverLocked(storage)
      }))
  }
  return { decide }
}
module.exports = { createFreshCommit }
