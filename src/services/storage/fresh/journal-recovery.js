'use strict'

// Partial, standalone recovery primitive. Not wired to any RPA entrypoint.
// Home-save reconciliation itself is not implemented.
const { CONFIG_LOCK } = require('./config-store.js')
const { validClaim } = require('./fresh-claim.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const TX_KEY = 'rpa_storage_tx_v1'
const OPS_KEY = 'rpa_storage_native_ops_v1'
const QUARANTINE_KEY = 'rpa_xfile_quarantine_v1'
const KEY_ORDER = ['rpa_install_ticket_v1', 'rpa_storage_authority_v1', 'xfile', QUARANTINE_KEY, 'config']
// The other journal kinds remain unsupported until their semantic contracts
// are implemented; silently replaying a merely shape-valid record is unsafe.
const SUPPORTED_KINDS = new Set(['fresh-auto', 'fresh-fallback', 'discard-claim', 'browser-escape', 'user-mode', 'explicit-sync', 'home-save'])

function validValue (entry) {
  return entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.present === 'boolean' &&
    (entry.present ? Object.hasOwn(entry, 'value') && entry.value !== undefined : !Object.hasOwn(entry, 'value'))
}

function validateAuthority (authority, expectedMode) {
  if (!authority || typeof authority !== 'object' || Array.isArray(authority) ||
      authority.state !== 'decided' || authority.profileFresh !== true || authority.decision !== expectedMode ||
      !['fresh-auto', 'fresh-fallback', 'user', 'explicit-sync'].includes(authority.source) ||
      typeof authority.token !== 'string' || !authority.token || !Number.isFinite(authority.decidedAt)) throw new Error('invalid authority')
}

function validateHome (home) {
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (!object(home) || home.schema !== 1 || home.kind !== 'home-save' ||
      !['native-pending', 'native-uncertain'].includes(home.phase) ||
      typeof home.txId !== 'string' || !home.txId || typeof home.token !== 'string' || !home.token ||
      !Number.isFinite(home.startedAt) || !object(home.keys) ||
      Object.keys(home.keys).sort().join(',') !== 'config,xfile') throw new Error('invalid home journal')
  for (const key of ['config', 'xfile']) {
    const entry = home.keys[key]
    if (!entry || !validValue(entry.before) || !validValue(entry.target) ||
        !entry.target.present || !object(entry.target.value)) throw new Error('invalid home journal')
    if (key === 'config' && (!entry.before.present || !object(entry.before.value))) throw new Error('invalid home journal')
    if (key === 'xfile' && entry.before.present && !object(entry.before.value)) throw new Error('invalid home journal')
  }
  // before.rootDir may be '' or the whole before entry absent for a
  // first-time Home configure; the target must always be real.
  if (home.keys.xfile.before.present && typeof home.keys.xfile.before.value.rootDir !== 'string') throw new Error('invalid home journal')
  if (typeof home.keys.xfile.target.value.rootDir !== 'string' || !home.keys.xfile.target.value.rootDir) throw new Error('invalid home journal')
}

function validate (tx) {
  if (!tx || typeof tx !== 'object' || Array.isArray(tx) || tx.schema !== 1 ||
      typeof tx.txId !== 'string' || !tx.txId || typeof tx.token !== 'string' || !tx.token ||
      !Number.isFinite(tx.startedAt) || !tx.keys || typeof tx.keys !== 'object' || Array.isArray(tx.keys)) {
    throw new Error('invalid journal')
  }
  if (tx.kind === 'home-save' && (tx.phase === 'native-pending' || tx.phase === 'native-uncertain')) throw new Error('home-uncertain')
  if (!SUPPORTED_KINDS.has(tx.kind) || (tx.phase !== undefined && tx.phase !== 'apply')) throw new Error('unsupported journal')
  const keys = Object.keys(tx.keys)
  if (!keys.length || keys.some(key => !KEY_ORDER.includes(key) || !tx.keys[key] || !validValue(tx.keys[key].before) || !validValue(tx.keys[key].target))) {
    throw new Error('invalid journal')
  }
  const target = key => tx.keys[key] && tx.keys[key].target
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  if (tx.kind === 'browser-escape') {
    const expected = ['config', QUARANTINE_KEY]
    if (keys.includes('rpa_storage_authority_v1')) expected.push('rpa_storage_authority_v1')
    if (keys.slice().sort().join(',') !== expected.sort().join(',')) throw new Error('invalid journal')
    const config = tx.keys.config
    const quarantine = tx.keys[QUARANTINE_KEY]
    if (!config.before.present || !isObject(config.before.value) || !config.target.present || !isObject(config.target.value) ||
        quarantine.before.present || !quarantine.target.present || !isObject(quarantine.target.value)) throw new Error('invalid journal')
    if (JSON.stringify(config.target.value) !== JSON.stringify({ ...config.before.value, storageMode: 'browser' })) throw new Error('invalid journal')
    const quarantineValue = quarantine.target.value
    if (Object.hasOwn(quarantineValue, 'homeJournal')) {
      const oldHome = quarantineValue.homeJournal
      try { validateHome(oldHome) } catch (_) { throw new Error('invalid journal') }
      if (!matches(config.before.value, oldHome.keys.config.before)) throw new Error('invalid journal')
    } else if (Object.hasOwn(quarantineValue, 'nativeOps')) {
      const ops = quarantineValue.nativeOps
      if (!ops || typeof ops !== 'object' || Array.isArray(ops) || !Object.keys(ops).length) throw new Error('invalid journal')
    } else {
      throw new Error('invalid journal')
    }
    const authority = tx.keys.rpa_storage_authority_v1
    if (authority) {
      if (!authority.before.present || !authority.target.present) throw new Error('invalid journal')
      try { validateAuthority(authority.before.value, config.before.value.storageMode) } catch (_) { throw new Error('invalid journal') }
      const next = authority.target.value
      if (!next || !Number.isFinite(next.decidedAt) || JSON.stringify(next) !== JSON.stringify({ ...authority.before.value, decision: 'browser', source: 'user', decidedAt: next.decidedAt })) throw new Error('invalid journal')
    }
    return
  }
  if (keys.includes(QUARANTINE_KEY)) throw new Error('invalid journal')
  if (tx.kind === 'discard-claim') {
    if (keys.some(key => !['rpa_install_ticket_v1', 'rpa_storage_authority_v1'].includes(key) || target(key).present || !tx.keys[key].before.present)) throw new Error('invalid journal')
    const claim = tx.keys.rpa_storage_authority_v1
    const ticketEntry = tx.keys.rpa_install_ticket_v1
    // Only the complete, validated claim+ticket form is currently supported.
    // Orphan cleanup requires its own guarded protocol and remains blocked.
    if (!claim || !ticketEntry || !validClaim(claim.before.value, ticketEntry.before.value) || claim.before.value.token !== tx.token) throw new Error('invalid journal')
    return
  }
  if (tx.kind === 'home-save') {
    if (tx.phase !== 'apply' || keys.slice().sort().join(',') !== 'config,xfile') throw new Error('invalid journal')
    for (const key of ['config', 'xfile']) {
      const entry = tx.keys[key]
      if (!entry.target.present || !isObject(entry.target.value)) throw new Error('invalid journal')
      if (key === 'config' && (!entry.before.present || !isObject(entry.before.value))) throw new Error('invalid journal')
      if (key === 'xfile' && entry.before.present && !isObject(entry.before.value)) throw new Error('invalid journal')
    }
    if (tx.keys.xfile.before.present && typeof tx.keys.xfile.before.value.rootDir !== 'string') throw new Error('invalid journal')
    if (typeof tx.keys.xfile.target.value.rootDir !== 'string' || !tx.keys.xfile.target.value.rootDir) throw new Error('invalid journal')
    return
  }
  if (tx.kind === 'user-mode' || tx.kind === 'explicit-sync') {
    const cfg = tx.keys.config
    if (!cfg || !cfg.target.present || !isObject(cfg.target.value) || (cfg.before.present && !isObject(cfg.before.value))) throw new Error('invalid journal')
    const beforeCfg = cfg.before.present ? cfg.before.value : {}
    const targetCfg = cfg.target.value
    const mode = targetCfg.storageMode
    if (!['browser', 'xfile'].includes(mode)) throw new Error('invalid journal')
    for (const key of new Set([...Object.keys(beforeCfg), ...Object.keys(targetCfg)])) {
      if (key === 'storageMode' || key === 'macroDir') continue
      if (JSON.stringify(beforeCfg[key]) !== JSON.stringify(targetCfg[key])) throw new Error('invalid journal')
    }
    const xf = tx.keys.xfile
    if (mode === 'xfile') {
      if (!xf || !xf.target.present || !isObject(xf.target.value) || typeof xf.target.value.rootDir !== 'string' || !xf.target.value.rootDir) throw new Error('invalid journal')
    } else if (xf) {
      // Browser mode may still journal a rootDir-only XFile change (the
      // classic XModules tab); every other xfile field must stay equal.
      if (!xf.target.present || !isObject(xf.target.value) || typeof xf.target.value.rootDir !== 'string' || !xf.target.value.rootDir) throw new Error('invalid journal')
      const beforeX = xf.before.present ? xf.before.value : {}
      if (!isObject(beforeX)) throw new Error('invalid journal')
      for (const key of new Set([...Object.keys(beforeX), ...Object.keys(xf.target.value)])) {
        if (key === 'rootDir') continue
        if (JSON.stringify(beforeX[key]) !== JSON.stringify(xf.target.value[key])) throw new Error('invalid journal')
      }
    }
    if (keys.includes('rpa_install_ticket_v1')) throw new Error('invalid journal')
    const auth = tx.keys.rpa_storage_authority_v1
    if (auth) {
      if (!auth.before.present || !auth.target.present) throw new Error('invalid journal')
      try { validateAuthority(auth.before.value, beforeCfg.storageMode) } catch (_) { throw new Error('invalid journal') }
      const expectedSource = tx.kind === 'user-mode' ? 'user' : 'explicit-sync'
      const next = auth.target.value
      if (!next || !Number.isFinite(next.decidedAt) || next.decision !== mode || next.source !== expectedSource ||
          JSON.stringify(next) !== JSON.stringify({ ...auth.before.value, decision: mode, source: expectedSource, decidedAt: next.decidedAt })) throw new Error('invalid journal')
    }
    return
  }
  const config = target('config')
  const authority = target('rpa_storage_authority_v1')
  const ticket = target('rpa_install_ticket_v1')
  const mode = tx.kind === 'fresh-auto' ? 'xfile' : 'browser'
  if (!config || !config.present || !isObject(config.value) || config.value.storageMode !== mode ||
      !authority || !authority.present || !isObject(authority.value) || authority.value.state !== 'decided' ||
      authority.value.decision !== mode || authority.value.source !== tx.kind || authority.value.profileFresh !== true ||
      authority.value.token !== tx.token || !ticket || ticket.present) throw new Error('invalid journal')
  try { validateAuthority(authority.value, mode) } catch (_) { throw new Error('invalid journal') }
  // Fresh proof permits no existing user config or xfile. Recovery must not
  // trust a journal claiming freshness if its own before-state contradicts it.
  const claim = tx.keys.rpa_storage_authority_v1.before
  const install = tx.keys.rpa_install_ticket_v1.before
  if (tx.keys.config.before.present || !claim.present || !isObject(claim.value) ||
      claim.value.token !== tx.token || !install.present || !validClaim(claim.value, install.value)) throw new Error('invalid journal')
  const allowedConfig = new Set(['storageMode', 'macroFreshInstall', 'openAiChatTabOnce', 'showTestCaseTab', 'showClassicMacros', 'configBornFresh', 'macroDir'])
  if (Object.keys(config.value).some(key => !allowedConfig.has(key)) ||
      Object.entries(config.value).some(([key, value]) => key !== 'storageMode' && key !== 'macroDir' && typeof value !== 'boolean') ||
      (config.value.macroDir !== undefined && (typeof config.value.macroDir !== 'string' || !config.value.macroDir))) throw new Error('invalid journal')
  const xfile = target('xfile')
  if (tx.kind === 'fresh-auto' && (!xfile || tx.keys.xfile.before.present || !xfile.present || !isObject(xfile.value) ||
      Object.keys(xfile.value).some(key => key !== 'rootDir') || typeof xfile.value.rootDir !== 'string' || !xfile.value.rootDir)) throw new Error('invalid journal')
  if (tx.kind === 'fresh-fallback' && xfile) throw new Error('invalid journal')
}

function matches (current, expected) {
  if (!expected.present) return current === undefined
  // Conservative comparison: different serialized order is treated as a
  // conflict rather than risking an overwrite. Inputs are storage JSON data.
  return current !== undefined && JSON.stringify(current) === JSON.stringify(expected.value)
}

// Caller must hold both storage-state and config exclusive, in that order.
async function recoverLocked (storage) {
        const journal = await storage.get(TX_KEY)
        if (journal === undefined) return { status: 'empty' }
        validate(journal)
        const pending = await storage.get(OPS_KEY)
        // A malformed marker is never bypassed. A valid pending marker is
        // permitted only for the narrowly validated Browser escape journal.
        if (pending !== undefined && (pending === null || typeof pending !== 'object' || Array.isArray(pending))) throw new Error('pending-native-op')
        if (journal.kind !== 'browser-escape' && pending !== undefined && Object.keys(pending).length) throw new Error('pending-native-op')
        if (journal.kind !== 'browser-escape' && await storage.get(QUARANTINE_KEY) !== undefined) throw new Error('xfile-quarantined')
        if (journal.kind === 'browser-escape') {
          const home = journal.keys[QUARANTINE_KEY].target.value.homeJournal
          if (home && !matches(await storage.get('xfile'), home.keys.xfile.before)) throw new Error('journal conflict')
          if (!Object.hasOwn(journal.keys, 'rpa_storage_authority_v1') && await storage.get('rpa_storage_authority_v1') !== undefined) throw new Error('journal conflict')
        }
        // Validate *all* current values before changing any key. A concurrent
        // or corrupted state must never be overwritten during recovery.
        for (const key of KEY_ORDER) {
          if (!Object.hasOwn(journal.keys, key)) continue
          const current = await storage.get(key)
          const { before, target } = journal.keys[key]
          if (!matches(current, before) && !matches(current, target)) throw new Error('journal conflict')
        }
        for (const key of KEY_ORDER) {
          if (!Object.hasOwn(journal.keys, key)) continue
          const target = journal.keys[key].target
          if (target.present) await storage.set(key, target.value)
          else await storage.remove(key)
        }
        await storage.remove(TX_KEY)
        return { status: 'recovered', txId: journal.txId }
}

function createJournalRecovery ({ locks, storage }) {
  async function recover () {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    return locks.request(STORAGE_LOCK, { mode: 'exclusive' }, () =>
      locks.request(CONFIG_LOCK, { mode: 'exclusive' }, () => recoverLocked(storage)))
  }
  return { recover }
}
module.exports = { TX_KEY, OPS_KEY, QUARANTINE_KEY, createJournalRecovery, recoverLocked, validateJournal: validate, validateHome, validateAuthority, matches }
