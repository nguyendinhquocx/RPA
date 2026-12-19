'use strict'

// Prototype claimant only: no browser evidence collection, journal commit,
// bootstrap wiring or proof that injected evidence remains current.
const { CONFIG_LOCK } = require('./config-store.js')
const { classifyFreshEvidence } = require('./fresh-proof.js')
const AUTHORITY_KEY = 'rpa_storage_authority_v1'
const TX_KEY = 'rpa_storage_tx_v1'
const TICKET_KEY = 'rpa_install_ticket_v1'

function validTicket (ticket) {
  return !!ticket && typeof ticket === 'object' && !Array.isArray(ticket) &&
    typeof ticket.token === 'string' && !!ticket.token && Number.isFinite(ticket.installedAt) &&
    typeof ticket.version === 'string' && !!ticket.version && typeof ticket.extensionId === 'string' && !!ticket.extensionId
}
function validClaim (claim, ticket) {
  const saved = claim && claim.installTicket
  return !!claim && claim.state === 'probing' && claim.profileFresh === true &&
    typeof claim.token === 'string' && /^[a-f0-9]{32}$/.test(claim.token) &&
    Number.isFinite(claim.startedAt) && claim.probeDeadlineAt === claim.startedAt + 5000 &&
    claim.leaseExpiresAt === claim.startedAt + 10000 && validTicket(ticket) && validTicket(saved) &&
    claim.installTicketToken === ticket.token && saved.token === ticket.token && saved.installedAt === ticket.installedAt &&
    saved.version === ticket.version && saved.extensionId === ticket.extensionId
}

function createFreshClaim ({ locks, storage, now = Date.now }) {
  const locked = fn => {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    return locks.request(CONFIG_LOCK, { mode: 'exclusive' }, fn)
  }
  async function claim (evidence) {
    return locked(async () => {
      if (!storage || typeof storage.getAll !== 'function') throw new Error('storage unavailable')
      const all = await storage.getAll()
      if (!all || typeof all !== 'object' || Array.isArray(all) || all[TX_KEY] !== undefined) throw new Error('journal pending or storage invalid')
      const existing = all[AUTHORITY_KEY]
      const time = now()
      if (!Number.isFinite(time)) throw new Error('invalid clock')
      if (existing !== undefined) {
        if (!validClaim(existing, all[TICKET_KEY]) || time < existing.startedAt) throw new Error('invalid or decided authority')
        if (time <= existing.leaseExpiresAt) return { status: 'busy' }
      }
      const local = { ...all }
      delete local[AUTHORITY_KEY]
      const classification = classifyFreshEvidence({ ...evidence, local })
      if (classification.status !== 'fresh-candidate') throw new Error('fresh proof missing: ' + classification.reason)
      if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') throw new Error('secure randomness unavailable')
      const token = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      const { token: installToken, installedAt, version, extensionId } = evidence.ticket
      const record = { state: 'probing', profileFresh: true, token, installTicketToken: installToken, installTicket: { token: installToken, installedAt, version, extensionId }, startedAt: time, probeDeadlineAt: time + 5000, leaseExpiresAt: time + 10000 }
      await storage.set(AUTHORITY_KEY, record)
      return { status: 'claimed', token, probeDeadlineAt: record.probeDeadlineAt, leaseExpiresAt: record.leaseExpiresAt }
    })
  }
  async function stillOwns (token) {
    return locked(async () => {
      const record = await storage.get(AUTHORITY_KEY)
      const ticket = await storage.get(TICKET_KEY)
      const journal = await storage.get(TX_KEY)
      const time = now()
      return !!(validClaim(record, ticket) && record.token === token && journal === undefined &&
        Number.isFinite(time) && time >= record.startedAt && time <= record.probeDeadlineAt && time <= record.leaseExpiresAt)
    })
  }
  return { claim, stillOwns }
}
module.exports = { createFreshClaim, AUTHORITY_KEY, TX_KEY, validClaim }
