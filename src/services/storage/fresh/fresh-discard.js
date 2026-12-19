'use strict'

// Prototype: discard only a validated, live claim and its matching ticket.
// Does not decide whether evidence is unknown; caller owns that decision.
const { CONFIG_LOCK } = require('./config-store.js')
const { validClaim, AUTHORITY_KEY, TX_KEY } = require('./fresh-claim.js')
const { recoverLocked, validateJournal } = require('./journal-recovery.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const TICKET_KEY = 'rpa_install_ticket_v1'

function createFreshDiscard ({ locks, storage, now = Date.now }) {
  async function discard (token) {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    return locks.request(STORAGE_LOCK, { mode: 'exclusive' }, () =>
      locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
        const all = await storage.getAll()
        if (!all || typeof all !== 'object' || Array.isArray(all) || all[TX_KEY] !== undefined) throw new Error('journal pending')
        const claim = all[AUTHORITY_KEY]
        const ticket = all[TICKET_KEY]
        const time = now()
        if (!validClaim(claim, ticket) || claim.token !== token || !Number.isFinite(time) || time < claim.startedAt || time > claim.leaseExpiresAt) throw new Error('claim expired or invalid')
        const journal = { schema: 1, txId: token, token, kind: 'discard-claim', phase: 'apply', startedAt: time, keys: {
          [TICKET_KEY]: { before: { present: true, value: ticket }, target: { present: false } },
          [AUTHORITY_KEY]: { before: { present: true, value: claim }, target: { present: false } }
        } }
        validateJournal(journal)
        const commitTime = now()
        if (!Number.isFinite(commitTime) || commitTime < claim.startedAt || commitTime > claim.leaseExpiresAt) throw new Error('claim expired')
        await storage.set(TX_KEY, journal)
        return recoverLocked(storage)
      }))
  }
  return { discard }
}
module.exports = { createFreshDiscard }
