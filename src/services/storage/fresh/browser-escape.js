'use strict'

// Fixture-tested prototype only; not connected to UI/gate/runtime. It handles
// Home uncertainty and pending native markers. Quarantine clearing still
// requires an injected verified drain/fence proof and home query.
const { CONFIG_LOCK } = require('./config-store.js')
const { TX_KEY, OPS_KEY, QUARANTINE_KEY, recoverLocked, validateHome, validateAuthority, matches } = require('./journal-recovery.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const AUTHORITY_KEY = 'rpa_storage_authority_v1'

function createBrowserEscape ({ locks, storage, drainProof, queryHome }) {
  function withLocks (fn) {
    if (!locks || typeof locks.request !== 'function') return Promise.reject(new Error('unsupported-lock'))
    return locks.request(STORAGE_LOCK, { mode: 'exclusive' }, () =>
      locks.request(CONFIG_LOCK, { mode: 'exclusive' }, fn))
  }

  function randomToken () {
    if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') throw new Error('secure randomness unavailable')
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
  }

  function buildReplacement ({ config, authority, quarantineValue }) {
    const token = randomToken()
    const replacement = {
      schema: 1, txId: token, token, kind: 'browser-escape', phase: 'apply', startedAt: Date.now(),
      keys: {
        [QUARANTINE_KEY]: { before: { present: false }, target: { present: true, value: quarantineValue } },
        config: { before: { present: true, value: config }, target: { present: true, value: { ...config, storageMode: 'browser' } } }
      }
    }
    if (authority !== undefined) {
      replacement.keys[AUTHORITY_KEY] = {
        before: { present: true, value: authority },
        target: { present: true, value: { ...authority, decision: 'browser', source: 'user', decidedAt: replacement.startedAt } }
      }
    }
    return replacement
  }

  async function escapeHomeLocked () {
    const home = await storage.get(TX_KEY)
    validateHome(home)
    const authority = await storage.get(AUTHORITY_KEY)
    const config = await storage.get('config')
    if (authority !== undefined) validateAuthority(authority, config && config.storageMode)
    const xfile = await storage.get('xfile')
    if (!matches(config, home.keys.config.before) || !matches(xfile, home.keys.xfile.before)) throw new Error('journal conflict')
    if (await storage.get(QUARANTINE_KEY) !== undefined) throw new Error('quarantine already exists')
    const replacement = buildReplacement({ config, authority, quarantineValue: { homeJournal: home } })
    // Replace the single journal key without first deleting the old record.
    // Crash-durability of this adapter remains an unverified prerequisite.
    await storage.set(TX_KEY, replacement)
    // Keep both locks across replacement and application. Queued native
    // operations must still re-check the persisted quarantine after release.
    return recoverLocked(storage)
  }

  async function escapePendingLocked () {
    const journal = await storage.get(TX_KEY)
    if (journal !== undefined) throw new Error('journal pending')
    const ops = await storage.get(OPS_KEY)
    if (!ops || typeof ops !== 'object' || Array.isArray(ops) || !Object.keys(ops).length) throw new Error('no pending native op')
    if (await storage.get(QUARANTINE_KEY) !== undefined) throw new Error('quarantine already exists')
    const authority = await storage.get(AUTHORITY_KEY)
    const config = await storage.get('config')
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('invalid config')
    if (authority !== undefined) validateAuthority(authority, config.storageMode)
    const replacement = buildReplacement({ config, authority, quarantineValue: { nativeOps: ops } })
    await storage.set(TX_KEY, replacement)
    return recoverLocked(storage)
  }

  async function escapeHome () { return withLocks(escapeHomeLocked) }
  async function escapePending () { return withLocks(escapePendingLocked) }

  async function escape () {
    const journal = await storage.get(TX_KEY)
    if (journal !== undefined && journal && journal.kind === 'home-save') return escapeHome()
    return escapePending()
  }

  async function clearQuarantine () {
    return withLocks(async () => {
      const quarantine = await storage.get(QUARANTINE_KEY)
      if (quarantine === undefined) return { status: 'absent' }
      if (typeof drainProof !== 'function') throw new Error('drain-proof-unavailable')
      if (await drainProof(quarantine) !== true) throw new Error('drain-proof-unavailable')
      const config = await storage.get('config')
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('invalid config')
      let targetConfig = { ...config, storageMode: 'browser' }
      let targetXFile
      if (quarantine && quarantine.homeJournal) {
        if (typeof queryHome !== 'function') throw new Error('home-query-unavailable')
        const homeJournal = quarantine.homeJournal
        validateHome(homeJournal)
        const currentHome = await queryHome()
        const to = homeJournal.keys.xfile.target.value.rootDir
        const from = homeJournal.keys.xfile.before.value.rootDir
        if (currentHome === to) {
          targetXFile = homeJournal.keys.xfile.target.value
          targetConfig = {
            ...config,
            storageMode: 'browser',
            macroDir: homeJournal.keys.config.target.value.macroDir,
            storageReloadNonce: homeJournal.keys.config.target.value.storageReloadNonce
          }
        } else if (currentHome !== from) {
          throw new Error('home-query-mismatch')
        }
      }
      if (targetXFile !== undefined) await storage.set('xfile', targetXFile)
      await storage.set('config', targetConfig)
      await storage.remove(OPS_KEY)
      await storage.remove(QUARANTINE_KEY)
      return { status: 'cleared' }
    })
  }

  return { escapeHome, escapePending, escape, clearQuarantine }
}
module.exports = { createBrowserEscape }
