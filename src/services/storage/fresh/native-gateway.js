'use strict'

// NativeFsGateway primitive: every ordinary native FS operation acquires
// storage-state (shared) -> resource-state (shared/exclusive) -> config
// (short, marker check/write). Writes settle-or-keep-marker semantics:
// a settled host response clears the marker; timeout/rejection keeps it.
const { CONFIG_LOCK } = require('./config-store.js')
const { TX_KEY, OPS_KEY, QUARANTINE_KEY } = require('./journal-recovery.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const RESOURCE_LOCK = 'uivision:rpa:resource-state:v1'

function randomToken () {
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') throw new Error('secure randomness unavailable')
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
}

function markerKind (method) {
  // Exact names only: substring checks misclassify 'remove_directory'
  // (contains 'move') as a move op, demanding a sourcePath it never has —
  // that broke every directory removal routed through the gateway.
  if (method === 'delete_file') return 'delete'
  if (method === 'remove_directory') return 'rmdir'
  if (method === 'create_directory') return 'mkdir'
  if (method === 'move_file') return 'move'
  if (method === 'copy_file') return 'copy'
  return 'write'
}

function createNativeGateway ({ locks, storage, timeoutMs = 10000 }) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('invalid gateway timeout')

  async function checkLocked () {
    const tx = await storage.get(TX_KEY)
    if (tx !== undefined) throw new Error('storage-blocked')
    if (await storage.get(QUARANTINE_KEY) !== undefined) throw new Error('xfile-quarantined')
    const ops = await storage.get(OPS_KEY)
    if (ops !== undefined && (ops === null || typeof ops !== 'object' || Array.isArray(ops) || Object.keys(ops).length)) {
      throw new Error('pending-native-op')
    }
    const config = await storage.get('config')
    const xfile = await storage.get('xfile')
    return {
      mode: config && typeof config === 'object' ? config.storageMode || 'browser' : 'browser',
      rootDir: xfile && typeof xfile === 'object' && typeof xfile.rootDir === 'string' ? xfile.rootDir : ''
    }
  }

  async function invoke (kind, method, params, fn) {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    if (!['read', 'write'].includes(kind) || typeof method !== 'string' || !method || typeof fn !== 'function') throw new Error('invalid gateway invocation')
    const resourceMode = kind === 'write' ? 'exclusive' : 'shared'
    return locks.request(STORAGE_LOCK, { mode: 'shared' }, () =>
      locks.request(RESOURCE_LOCK, { mode: resourceMode }, async () => {
        let savedMarker = null
        await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
          const snapshot = await checkLocked()
          if (kind === 'write') {
            const p = params || {}
            const targetPath = p.path || p.targetPath
            if (typeof targetPath !== 'string' || !targetPath) throw new Error('invalid native target path')
            savedMarker = {
              kind: markerKind(method),
              method,
              destinationSnapshot: snapshot,
              targetPath,
              startedAt: Date.now()
            }
            if (savedMarker.kind === 'move' || savedMarker.kind === 'copy') {
              if (typeof p.sourcePath !== 'string' || !p.sourcePath) throw new Error('invalid native source path')
              savedMarker.sourcePath = p.sourcePath
            }
            savedMarker.ownerToken = randomToken()
            await storage.set(OPS_KEY, { [savedMarker.ownerToken]: savedMarker })
          }
        })
        let timer
        try {
          const timeout = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('native-timeout')), timeoutMs) })
          const result = await Promise.race([Promise.resolve().then(fn), timeout])
          // A resolved `false` from write/append/move/copy signals a failed
          // or partial host write — keep the marker (fail-closed) instead
          // of unblocking reads on partial data. Idempotent directory/file
          // removals treat false as already-in-desired-state and settle.
          const idempotentKind = ['mkdir', 'rmdir', 'delete'].includes(savedMarker && savedMarker.kind)
          if (kind === 'write' && savedMarker && result !== true && !idempotentKind) {
            throw new Error('native-result-uncertain')
          }
          if (kind === 'write' && savedMarker) {
            await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
              const current = await storage.get(OPS_KEY)
              const existing = current && Object.keys(current).length === 1 ? current[savedMarker.ownerToken] : undefined
              // Compare identity fields, not full serialization: key order
              // drift through chrome.storage must not strand a settled write.
              if (!existing || existing.kind !== savedMarker.kind || existing.method !== savedMarker.method ||
                  existing.targetPath !== savedMarker.targetPath || existing.sourcePath !== savedMarker.sourcePath) {
                throw new Error('native-marker-changed')
              }
              await storage.remove(OPS_KEY)
            })
          }
          return result
        } finally {
          clearTimeout(timer)
        }
      }))
  }

  return {
    read: (method, params, fn) => invoke('read', method, params, fn),
    write: (method, params, fn) => invoke('write', method, params, fn),
    invoke
  }
}

module.exports = { createNativeGateway, STORAGE_LOCK, RESOURCE_LOCK, OPS_KEY }
