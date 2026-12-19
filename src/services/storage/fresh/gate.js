'use strict'

// Storage gate orchestrator. Pure/injectable: runtime adapters supply real
// evidence collection (local/sync/browser FS/IndexedDB) and host probing.
const { createFreshClaim, validClaim, AUTHORITY_KEY, TX_KEY } = require('./fresh-claim.js')
const { createFreshCommit } = require('./fresh-commit.js')
const { createFreshDiscard } = require('./fresh-discard.js')
const { classifyFreshEvidence } = require('./fresh-proof.js')
const { createJournalRecovery, validateAuthority, OPS_KEY, QUARANTINE_KEY } = require('./journal-recovery.js')
const { CONFIG_LOCK } = require('./config-store.js')
const TICKET_KEY = 'rpa_install_ticket_v1'

function blocked (reason, extra = {}) {
  return { status: 'blocked', reason, actions: reason === 'home-uncertain' || reason === 'pending-native-op' || reason === 'xfile-quarantined' ? ['browser-escape'] : [], ...extra }
}

function createFreshGate ({ locks, storage, now = Date.now, sleep = () => new Promise(resolve => setTimeout(resolve, 250)), collectEvidence, getDesktopRoot, validateTarget, onStatus, waitForTicket }) {
  const claimApi = createFreshClaim({ locks, storage, now })
  const commitApi = createFreshCommit({ locks, storage, now, validateRoot: rootDir => typeof rootDir === 'string' && !!rootDir })
  const discardApi = createFreshDiscard({ locks, storage, now })
  const recovery = createJournalRecovery({ locks, storage })

  function setStatus (result) {
    if (typeof onStatus === 'function') {
      try { onStatus(result) } catch (_) { /* status cache is best-effort */ }
    }
    return result
  }

  function isPending (ops) {
    if (ops === undefined) return false
    if (ops === null || typeof ops !== 'object' || Array.isArray(ops)) return true
    return Object.keys(ops).length > 0
  }

  function readyFromAll (all) {
    const config = all ? all['config'] : undefined
    const authority = all ? all[AUTHORITY_KEY] : undefined
    const pending = isPending(all ? all[OPS_KEY] : undefined)
    const quarantined = !!(all && all[QUARANTINE_KEY] !== undefined)
    let mode
    let legacy = false
    let emptyLegacy = false
    if (authority && authority.state === 'decided') {
      try {
        validateAuthority(authority, config && config.storageMode)
      } catch (_) {
        return setStatus(blocked('invalid-authority'))
      }
      mode = authority.decision
      if (!config || config.storageMode !== mode) return setStatus(blocked('invalid-config'))
    } else {
      legacy = true
      mode = config && config.storageMode
      if (!['browser', 'xfile'].includes(mode)) {
        if (all && Object.keys(all).length === 0) {
          return setStatus({ status: 'ready', mode: 'browser', legacy: true, emptyLegacy: true, xfileQuarantined: false })
        }
        // Missing storageMode on an authority-less legacy profile is NOT
        // bricked-invalid: ordinary patches can persist a config without
        // the destination key (restoreConfig's diff excludes it), so treat
        // it as the historical Browser default and heal in memory. Only a
        // present-but-invalid value blocks.
        if (mode !== undefined && mode !== null && mode !== '') {
          return setStatus(blocked('invalid-config'))
        }
        mode = 'browser'
      }
    }
    if (mode === 'xfile' && pending) return setStatus(blocked('pending-native-op'))
    if (mode === 'xfile' && quarantined) return setStatus(blocked('xfile-quarantined'))
    return setStatus({
      status: 'ready', mode, legacy, emptyLegacy,
      xfileQuarantined: mode === 'browser' && (pending || quarantined)
    })
  }

  async function legacyFromStorage () {
    const all = await storage.getAll()
    return readyFromAll(all)
  }

  function proofEvidence (evidence, all) {
    const local = { ...((evidence && evidence.local) || {}) }
    delete local[AUTHORITY_KEY]
    if (all) {
      for (const key of Object.keys(local)) if (all[key] === undefined) delete local[key]
    }
    return { ...evidence, local }
  }

  async function collect () {
    if (typeof collectEvidence !== 'function') return null
    try {
      const evidence = await collectEvidence()
      return evidence && typeof evidence === 'object' ? evidence : null
    } catch (_) {
      return null
    }
  }

  async function resolveGate ({ context = 'document' } = {}) {
    if (!locks || typeof locks.request !== 'function') return setStatus(blocked('unsupported-lock'))
    if (!storage || typeof storage.getAll !== 'function') return setStatus(blocked('storage-unavailable'))
    setStatus({ status: 'wait', reason: 'resolving' })
    try {
      await recovery.recover()
    } catch (e) {
      return setStatus(blocked(e && e.message ? e.message : 'journal-invalid'))
    }
    let all
    try {
      all = await storage.getAll()
    } catch (_) {
      return setStatus(blocked('storage-unavailable'))
    }
    if (!all || typeof all !== 'object' || Array.isArray(all)) return setStatus(blocked('storage-unavailable'))
    let ticket = all[TICKET_KEY]
    let authority = all[AUTHORITY_KEY]
    // Boot barrier: a document opened at the exact install moment may beat
    // onInstalled. With a completely empty local area, wait briefly for
    // the ticket instead of letting bootstrap writes falsify freshness.
    if (ticket === undefined && context === 'document' && typeof waitForTicket === 'function' && Object.keys(all).length === 0) {
      await waitForTicket(1500)
      all = await storage.getAll().catch(() => all)
      ticket = all[TICKET_KEY]
      authority = all[AUTHORITY_KEY]
    }
    if (ticket === undefined) return readyFromAll(all)
    if (authority && authority.state === 'decided') return setStatus(blocked('invalid-fresh-state'))
    if (context !== 'document') return setStatus(blocked('fresh-probing', { retryable: true }))

    const evidence = await collect()
    const classification = evidence ? classifyFreshEvidence(proofEvidence(evidence, all)) : { status: 'existing-or-unknown' }
    if (classification.status !== 'fresh-candidate') {
      // Discard only a live claim through its journal. Everything else
      // (no claim, expired claim, malformed ticket) falls through to a
      // locked orphan cleanup that RE-READS authority+ticket inside the
      // lock: a claim created by a concurrent document after our stale
      // snapshot must never lose its ticket underneath it, and an expired
      // claim residue must not strand probing forever.
      const clearOrphanLocked = async () => {
        await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
          const curAuth = await storage.get(AUTHORITY_KEY)
          const curTicket = await storage.get(TICKET_KEY)
          if (curTicket === undefined) return
          if (curAuth && curAuth.state === 'decided') return
          if (curAuth && curAuth.state === 'probing' && validClaim(curAuth, curTicket)) {
            const t = now()
            if (Number.isFinite(t) && t <= curAuth.leaseExpiresAt) return // live claim owns the ticket
          }
          await storage.remove(TICKET_KEY)
          if (curAuth && curAuth.state === 'probing') await storage.remove(AUTHORITY_KEY)
        })
      }
      if (authority && authority.state === 'probing' && validClaim(authority, ticket)) {
        try {
          await discardApi.discard(authority.token)
        } catch (_) {
          try { await clearOrphanLocked() } catch (_) { /* legacy gate below still applies */ }
        }
      } else {
        try { await clearOrphanLocked() } catch (_) { /* legacy gate below still applies */ }
      }
      return legacyFromStorage()
    }

    let claimResult = null
    try {
      claimResult = await claimApi.claim(evidence)
      for (let attempt = 0; claimResult && claimResult.status === 'busy' && attempt < 40; attempt++) {
        await sleep()
        claimResult = await claimApi.claim(evidence)
      }
    } catch (_) {
      const again = await collect()
      const againClass = again ? classifyFreshEvidence(proofEvidence(again, await storage.getAll().catch(() => null))) : { status: 'existing-or-unknown' }
      if (againClass.status === 'fresh-candidate') return setStatus(blocked('fresh-busy', { retryable: true }))
      return legacyFromStorage()
    }
    if (!claimResult || claimResult.status !== 'claimed') return setStatus(blocked('fresh-busy', { retryable: true }))
    const token = claimResult.token

    let probeOk = false
    let rootDir
    let macroDir
    let probeReceipt
    try {
      if (typeof getDesktopRoot !== 'function' || typeof validateTarget !== 'function') throw new Error('host unavailable')
      const home = await getDesktopRoot()
      const candidateRoot = typeof home === 'string' ? home : home && home.rootDir
      const preferredMacroDir = home && typeof home === 'object' ? home.macroDir : undefined
      if (typeof candidateRoot !== 'string' || !candidateRoot) throw new Error('host unavailable')
      const validated = await validateTarget(candidateRoot, preferredMacroDir, async () => claimApi.stillOwns(token))
      rootDir = validated.rootDir
      macroDir = preferredMacroDir !== undefined ? validated.targetDir : undefined
      probeOk = true
      probeReceipt = { ok: true, token, rootDir, macroDir }
    } catch (_) {
      probeOk = false
    }

    const evidence2 = await collect()
    const all2 = await storage.getAll().catch(() => null)
    const class2 = evidence2 ? classifyFreshEvidence(proofEvidence(evidence2, all2)) : { status: 'existing-or-unknown' }
    if (class2.status !== 'fresh-candidate') {
      try { await discardApi.discard(token) } catch (_) { /* claim may already be expired */ }
      return legacyFromStorage()
    }
    try {
      if (probeOk) {
        await commitApi.decide({ token, evidence: evidence2, decision: 'xfile', rootDir, macroDir, probeReceipt })
      } else {
        await commitApi.decide({ token, evidence: evidence2, decision: 'browser' })
      }
    } catch (e) {
      return setStatus(blocked(e && e.message ? e.message : 'fresh-commit-failed', { retryable: true }))
    }
    return legacyFromStorage()
  }

  return { resolveGate, readyFromAll }
}

module.exports = { createFreshGate, TICKET_KEY, AUTHORITY_KEY, TX_KEY }
