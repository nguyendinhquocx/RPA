'use strict'

// Standalone primitive for fixture testing; not an integrated NativeFsGateway.
const { CONFIG_LOCK } = require('./config-store.js')
const STORAGE_LOCK = 'uivision:rpa:storage-state:v1'
const RESOURCE_LOCK = 'uivision:rpa:resource-state:v1'
const OPS_KEY = 'rpa_storage_native_ops_v1'

function createNativeMutation ({ locks, storage }) {
  async function write (marker, invoke, timeoutMs = 10000) {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    if (!marker || !['write', 'delete', 'move', 'copy', 'mkdir', 'rmdir'].includes(marker.kind) ||
        !marker.destinationSnapshot || marker.destinationSnapshot.mode !== 'xfile' ||
        typeof marker.destinationSnapshot.rootDir !== 'string' || !marker.destinationSnapshot.rootDir ||
        typeof marker.targetPath !== 'string' || !marker.targetPath ||
        (['move', 'copy'].includes(marker.kind) && (typeof marker.sourcePath !== 'string' || !marker.sourcePath)) ||
        Object.hasOwn(marker, 'ownerToken') || typeof invoke !== 'function' ||
        !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('invalid native mutation')
    if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') throw new Error('secure randomness unavailable')
    const tokenBytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
    const ownerToken = Array.from(tokenBytes, byte => byte.toString(16).padStart(2, '0')).join('')
    // Snapshot immutable JSON data before crossing any asynchronous boundary.
    const savedMarker = JSON.parse(JSON.stringify({ ...marker, ownerToken, startedAt: Date.now() }))
    return locks.request(STORAGE_LOCK, { mode: 'shared' }, () =>
      locks.request(RESOURCE_LOCK, { mode: 'exclusive' }, async () => {
        await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
          if (await storage.get('rpa_storage_tx_v1') !== undefined || await storage.get('rpa_xfile_quarantine_v1') !== undefined) throw new Error('storage-blocked')
          const existing = await storage.get(OPS_KEY)
          if (existing !== undefined && (existing === null || typeof existing !== 'object' || Array.isArray(existing) || Object.keys(existing).length)) {
            throw new Error('pending-native-op')
          }
          await storage.set(OPS_KEY, { [savedMarker.ownerToken]: savedMarker })
        })
        let timer
        try {
          const timeout = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('native-timeout')), timeoutMs) })
          // Rejection, timeout and ambiguous results leave the marker intact.
          // A late host result has no continuation that can clear the marker.
          const result = await Promise.race([Promise.resolve().then(invoke), timeout])
          if (result !== true) throw new Error('native-result-uncertain')
          await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
            const current = await storage.get(OPS_KEY)
            if (!current || Object.keys(current).length !== 1 || !Object.hasOwn(current, savedMarker.ownerToken) ||
                JSON.stringify(current[savedMarker.ownerToken]) !== JSON.stringify(savedMarker)) {
              throw new Error('native-marker-changed')
            }
            await storage.remove(OPS_KEY)
          })
          return result
        } finally {
          clearTimeout(timer)
        }
      }))
  }
  async function read (context, invoke, timeoutMs = 10000) {
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    if (!context || !context.destinationSnapshot || context.destinationSnapshot.mode !== 'xfile' ||
        typeof context.destinationSnapshot.rootDir !== 'string' || !context.destinationSnapshot.rootDir ||
        typeof context.targetPath !== 'string' || !context.targetPath || typeof invoke !== 'function' ||
        !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('invalid native read')
    return locks.request(STORAGE_LOCK, { mode: 'shared' }, () =>
      locks.request(RESOURCE_LOCK, { mode: 'shared' }, async () => {
        await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
          if (await storage.get('rpa_storage_tx_v1') !== undefined || await storage.get('rpa_xfile_quarantine_v1') !== undefined) throw new Error('storage-blocked')
          const pending = await storage.get(OPS_KEY)
          if (pending !== undefined && (pending === null || typeof pending !== 'object' || Array.isArray(pending) || Object.keys(pending).length)) {
            throw new Error('pending-native-op')
          }
        })
        let timer
        try {
          const timeout = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('native-timeout')), timeoutMs) })
          return await Promise.race([Promise.resolve().then(invoke), timeout])
        } finally {
          clearTimeout(timer)
        }
      }))
  }
  return { write, read }
}
module.exports = { createNativeMutation, OPS_KEY, STORAGE_LOCK }
