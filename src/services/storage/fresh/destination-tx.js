'use strict'

// Destination transactions (user mode / explicit sync / Home save).
// Standalone until the runtime adapter in gate/service wiring connects it.
const { CONFIG_LOCK } = require('./config-store.js')
const { TX_KEY, OPS_KEY, QUARANTINE_KEY, recoverLocked, validateJournal, validateAuthority, matches } = require('./journal-recovery.js')
const { probeTargetDir } = require('./probe.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const AUTHORITY_KEY = 'rpa_storage_authority_v1'

function randomToken () {
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') throw new Error('secure randomness unavailable')
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

function withTimeout (fn, timeoutMs, message) {
  let timer
  const timeout = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs) })
  return Promise.race([Promise.resolve().then(fn), timeout]).finally(() => clearTimeout(timer))
}

function createDestinationTx ({ locks, storage, host, joinPath, pathPrefixes, resolveMacroDirectory, now = Date.now, getDefaultRoot, getDefaultMacroDir }) {
  if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function' || typeof storage.remove !== 'function') throw new Error('storage unavailable')
  if (!host || typeof joinPath !== 'function' || typeof resolveMacroDirectory !== 'function') throw new Error('host unavailable')

  const withConfig = fn => locks.request(CONFIG_LOCK, { mode: 'exclusive' }, fn)
  const withStorageExclusive = fn => locks.request(STORAGE_LOCK, { mode: 'exclusive' }, fn)

  async function readStateLocked () {
    const tx = await storage.get(TX_KEY)
    const ops = await storage.get(OPS_KEY)
    const quarantine = await storage.get(QUARANTINE_KEY)
    const config = await storage.get('config')
    const xfile = await storage.get('xfile')
    const authority = await storage.get(AUTHORITY_KEY)
    return { tx, ops, quarantine, config, xfile, authority }
  }

  function assertNoBlockers (state) {
    if (state.tx !== undefined) throw new Error('journal pending')
    if (state.ops !== undefined && (state.ops === null || typeof state.ops !== 'object' || Array.isArray(state.ops) || Object.keys(state.ops).length)) throw new Error('pending-native-op')
    if (state.quarantine !== undefined) throw new Error('xfile-quarantined')
    if (state.authority && state.authority.state === 'probing') throw new Error('storage gate wait')
  }

  async function ensureTargetDir (targetDir) {
    const prefixes = typeof pathPrefixes === 'function' ? pathPrefixes(targetDir) : [targetDir]
    if (!Array.isArray(prefixes) || !prefixes.length) throw new Error('invalid target path')
    for (const prefix of prefixes) {
      const exists = await withTimeout(() => host.directoryExists(prefix), 10000, 'native-timeout')
      if (exists === true) continue
      if (exists !== false) throw new Error('target stat uncertain')
      if (await withTimeout(() => host.fileExists(prefix), 10000, 'native-timeout') === true) throw new Error('target is a file')
      if (await withTimeout(() => host.createDirectory(prefix), 10000, 'native-timeout') !== true) throw new Error('create target directory failed')
    }
    return true
  }

  async function validateTarget (rootDir, macroDir, externalGuard) {
    const targetDir = resolveMacroDirectory(rootDir, macroDir)
    await ensureTargetDir(rootDir)
    await ensureTargetDir(targetDir)
    const token = randomToken()
    const deadline = now() + 5000
    let aborted = false
    try {
      const result = await probeTargetDir({
        targetDir,
        host,
        join: joinPath,
        guard: async () => !aborted && now() <= deadline && (typeof externalGuard !== 'function' || await externalGuard()),
        timeoutMs: 5000
      })
      if (!result || result.ok !== true) throw new Error('probe failed')
    } catch (e) {
      aborted = true
      throw e
    }
    return { rootDir, targetDir, token }
  }

  async function changeMode ({ to, rootDir, macroDir, source = 'user' }) {
    if (!['browser', 'xfile'].includes(to)) throw new Error('invalid destination')
    if (!['user', 'explicit-sync'].includes(source)) throw new Error('invalid destination source')
    return withStorageExclusive(async () => {
      const initial = await withConfig(readStateLocked)
      assertNoBlockers(initial)
      const beforeXFile = initial.xfile && typeof initial.xfile === 'object' && !Array.isArray(initial.xfile) ? initial.xfile : undefined
      let candidateRoot = rootDir || (beforeXFile && beforeXFile.rootDir)
      const wantsXFileKey = to === 'xfile' || rootDir !== undefined
      if (wantsXFileKey && !candidateRoot && typeof getDefaultRoot === 'function') {
        // Profiles that never persisted an XFile root (fresh-fallback
        // Browser, host absent at first init) get the same default the
        // fresh gate computes: <Desktop>/uivision, validated by probe.
        candidateRoot = await getDefaultRoot()
      }
      if (macroDir === undefined && candidateRoot && typeof getDefaultMacroDir === 'function') {
        const dm = await getDefaultMacroDir(candidateRoot)
        if (typeof dm === 'string' && dm) macroDir = dm
      }
      let resolvedRoot = candidateRoot
      if (wantsXFileKey) {
        if (typeof candidateRoot !== 'string' || !candidateRoot) throw new Error('xfile root required')
        resolvedRoot = (await validateTarget(candidateRoot, macroDir)).rootDir
      } else if (macroDir !== undefined && candidateRoot) {
        await validateTarget(candidateRoot, macroDir)
      }
      return withConfig(async () => {
        const state = await readStateLocked()
        assertNoBlockers(state)
        const hasConfig = state.config !== undefined
        if (hasConfig && (state.config === null || typeof state.config !== 'object' || Array.isArray(state.config))) throw new Error('invalid config')
        const beforeCfg = hasConfig ? state.config : {}
        const targetCfg = { ...beforeCfg, storageMode: to }
        if (macroDir !== undefined) targetCfg.macroDir = macroDir
        const time = now()
        if (!Number.isFinite(time)) throw new Error('invalid clock')
        const token = randomToken()
        const keys = {
          config: {
            before: hasConfig ? { present: true, value: beforeCfg } : { present: false },
            target: { present: true, value: targetCfg }
          }
        }
        if (wantsXFileKey) {
          const hasXFile = state.xfile !== undefined
          if (hasXFile && (state.xfile === null || typeof state.xfile !== 'object' || Array.isArray(state.xfile))) throw new Error('invalid xfile config')
          keys.xfile = {
            before: hasXFile ? { present: true, value: state.xfile } : { present: false },
            target: { present: true, value: { ...(hasXFile ? state.xfile : {}), rootDir: resolvedRoot } }
          }
        }
        if (state.authority !== undefined) {
          validateAuthority(state.authority, beforeCfg.storageMode)
          keys[AUTHORITY_KEY] = {
            before: { present: true, value: state.authority },
            target: { present: true, value: { ...state.authority, decision: to, source, decidedAt: time } }
          }
        }
        const journal = {
          schema: 1, txId: token, token,
          kind: source === 'user' ? 'user-mode' : 'explicit-sync',
          phase: 'apply', startedAt: time, keys
        }
        validateJournal(journal)
        await storage.set(TX_KEY, journal)
        return recoverLocked(storage)
      })
    })
  }

  async function saveHome ({ rootDir, macroDir, setHomeDir }) {
    if (typeof rootDir !== 'string' || !rootDir || typeof setHomeDir !== 'function') throw new Error('invalid home save')
    return withStorageExclusive(async () => {
      const initial = await withConfig(readStateLocked)
      assertNoBlockers(initial)
      if (!initial.config || typeof initial.config !== 'object' || Array.isArray(initial.config)) throw new Error('invalid config')
      if (initial.xfile !== undefined && (initial.xfile === null || typeof initial.xfile !== 'object' || Array.isArray(initial.xfile))) throw new Error('invalid xfile config')
      const beforeXFile = initial.xfile || {}
      const hasBeforeXFile = initial.xfile !== undefined
      const targetDir = resolveMacroDirectory(rootDir, macroDir)
      await validateTarget(rootDir, macroDir)
      const token = randomToken()
      const startedAt = now()
      if (!Number.isFinite(startedAt)) throw new Error('invalid clock')
      const journal = {
        schema: 1, txId: token, token, kind: 'home-save', phase: 'native-pending', startedAt,
        keys: {
          config: {
            before: { present: true, value: initial.config },
            target: { present: true, value: { ...initial.config, macroDir: targetDir, storageReloadNonce: startedAt } }
          },
          xfile: {
            before: hasBeforeXFile ? { present: true, value: beforeXFile } : { present: false },
            target: { present: true, value: { ...beforeXFile, rootDir } }
          }
        }
      }
      await withConfig(async () => {
        const state = await readStateLocked()
        assertNoBlockers(state)
        if (!matches(state.config, journal.keys.config.before) || !matches(state.xfile, journal.keys.xfile.before)) throw new Error('journal conflict')
        await storage.set(TX_KEY, journal)
      })
      let result
      try {
        result = await withTimeout(() => setHomeDir(rootDir), 10000, 'home-uncertain')
      } catch (e) {
        if (e && e.beforeSend === true) {
          await withConfig(async () => {
            const current = await storage.get(TX_KEY)
            if (JSON.stringify(current) === JSON.stringify(journal)) await storage.remove(TX_KEY)
          })
          throw e
        }
        await withConfig(async () => {
          const current = await storage.get(TX_KEY)
          if (JSON.stringify(current) === JSON.stringify(journal)) {
            await storage.set(TX_KEY, { ...journal, phase: 'native-uncertain' })
          }
        })
        throw new Error('home-uncertain')
      }
      if (result !== true) {
        await withConfig(async () => {
          const current = await storage.get(TX_KEY)
          if (JSON.stringify(current) === JSON.stringify(journal)) {
            await storage.set(TX_KEY, { ...journal, phase: 'native-uncertain' })
          }
        })
        throw new Error('home-uncertain')
      }
      return withConfig(async () => {
        const current = await storage.get(TX_KEY)
        if (JSON.stringify(current) !== JSON.stringify(journal)) throw new Error('journal conflict')
        await storage.set(TX_KEY, { ...journal, phase: 'apply' })
        return recoverLocked(storage)
      })
    })
  }

  return { changeMode, saveHome, validateTarget, ensureTargetDir }
}

module.exports = { createDestinationTx, STORAGE_LOCK }
