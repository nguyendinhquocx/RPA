'use strict'

// Standalone foundation; not connected to the extension bootstrap yet.
// Destination changes require the separate journal transaction, not this API.
const CONFIG_LOCK = 'uivision:rpa:config:v1'
const DESTINATION_KEYS = new Set(['storageMode', 'macroDir', 'rootDir'])

function createConfigStore ({ locks, storage, checkGate, sleep = () => new Promise(resolve => setTimeout(resolve, 250)) }) {
  async function patchKey (keyName, patch, options = {}) {
    if (typeof keyName !== 'string' || !keyName) throw new TypeError('config key must be a non-empty string')
    const waitForGate = !options || options.waitForGate !== false
    if (!locks || typeof locks.request !== 'function') throw new Error('unsupported-lock')
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.getPrototypeOf(patch) !== Object.prototype) {
      throw new TypeError('config patch must be a plain object')
    }
    for (const key of Object.keys(patch)) {
      const isDestination = keyName === 'config' ? DESTINATION_KEYS.has(key) : keyName === 'xfile' && key === 'rootDir'
      if (isDestination) throw new Error('destination requires journal transaction')
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error('invalid config key')
    }
    if (typeof checkGate !== 'function') throw new Error('missing storage gate')
    // Preserve the originating action, rather than diffing a stale Redux snapshot.
    const originalPatch = { ...patch }
    for (;;) {
      const result = await locks.request(CONFIG_LOCK, { mode: 'exclusive' }, async () => {
        const gate = await checkGate()
        if (gate === 'wait') {
          if (!waitForGate) throw new Error('storage gate wait')
          return { waiting: true }
        }
        if (gate !== 'ready') throw new Error('storage gate blocked')
        const current = await storage.get(keyName)
        if (current != null && (typeof current !== 'object' || Array.isArray(current))) throw new Error('invalid stored config')
        const next = { ...(current || {}), ...originalPatch }
        await storage.set(keyName, next)
        return { waiting: false, value: next }
      })
      if (!result.waiting) return result.value
      // Level-triggered polling outside the lock avoids losing a one-shot
      // event between releasing this lock and registering a listener.
      await sleep()
    }
  }
  async function patchConfig (patch, options) { return patchKey('config', patch, options) }
  return { patchConfig, patchKey }
}

module.exports = { CONFIG_LOCK, createConfigStore }
