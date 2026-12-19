'use strict'

// Initial, pre-claim classifier only. It does not inspect browser APIs,
// validate an onInstalled event, acquire a lock, commit, or handle reclaim.
// Callers must collect trustworthy evidence and re-check under the protocol.
function classifyFreshEvidence (evidence) {
  const unknown = reason => ({ status: 'existing-or-unknown', reason })
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (!isRecord(evidence) || evidence.browser !== 'chrome' || evidence.production !== true) return unknown('unsupported-context')
  const { ticket, local, sync } = evidence
  if (!isRecord(ticket) || typeof ticket.token !== 'string' || !ticket.token ||
      !Number.isFinite(ticket.installedAt) || typeof ticket.version !== 'string' || !ticket.version ||
      typeof ticket.extensionId !== 'string' || !ticket.extensionId ||
      ticket.extensionId !== evidence.extensionId || ticket.version !== evidence.version) return unknown('invalid-ticket')
  if (!isRecord(local) || Object.keys(local).length !== 1 || !Object.hasOwn(local, 'rpa_install_ticket_v1')) return unknown('local-not-empty-or-unknown')
  const observed = local.rpa_install_ticket_v1
  if (!isRecord(observed) || observed.token !== ticket.token || observed.installedAt !== ticket.installedAt ||
      observed.version !== ticket.version || observed.extensionId !== ticket.extensionId) return unknown('ticket-mismatch')
  if (!isRecord(sync) || Object.keys(sync).length !== 0) return unknown('sync-not-empty-or-unknown')
  if (evidence.browserFiles !== 'empty') return unknown('browser-files-not-empty-or-unknown')
  if (evidence.indexedDb !== 'empty') return unknown('indexeddb-not-empty-or-unknown')
  return { status: 'fresh-candidate' }
}
module.exports = { classifyFreshEvidence }
