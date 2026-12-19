'use strict'

// Standalone probe prototype; only call with a trusted path resolver and a
// native adapter that has passed real host capability checks. Not wired.
async function probeTargetDir ({ targetDir, host, join, guard, timeoutMs = 5000 }) {
  if (typeof targetDir !== 'string' || !targetDir || !host || typeof join !== 'function' || typeof guard !== 'function' ||
      !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('invalid probe arguments')
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') throw new Error('secure randomness unavailable')
  const randomHex = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('')
  const childName = '.rpa-probe-' + randomHex()
  const token = randomHex()
  const child = join(targetDir, childName)
  const file = join(child, 'token')
  if (typeof child !== 'string' || child === targetDir || typeof file !== 'string' || file === child) throw new Error('invalid probe path')
  const now = () => globalThis.performance ? globalThis.performance.now() : Date.now()
  const deadline = now() + timeoutMs
  async function timed (fn) {
    const remaining = deadline - now()
    if (remaining <= 0) throw new Error('probe-timeout')
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(() => {
          if (now() >= deadline) throw new Error('probe-timeout')
          return fn()
        }),
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('probe-timeout')), remaining) })
      ])
    } finally { clearTimeout(timer) }
  }
  async function check () {
    if (await timed(guard) !== true) throw new Error('probe-aborted')
  }
  async function call (fn) {
    await check()
    const result = await timed(fn)
    await check()
    return result
  }
  if (await call(() => host.directoryExists(targetDir)) !== true) throw new Error('probe-target-unavailable')
  if (await call(() => host.directoryExists(child)) !== false) throw new Error('probe-child-not-absent')
  let created = false
  let tokenWriteSent = false
  try {
  if (await call(() => host.createDirectory(child)) !== true) throw new Error('probe-create-failed')
  created = true
  if (await call(() => host.directoryExists(child)) !== true) throw new Error('probe-child-missing')
  // Real-host evidence (2026-12-19, owner UAT): create_directory is
  // mkdir-p style and returns true for an already-existing path, so a
  // duplicate-create === false requirement fails every healthy host.
  // Ownership is instead proven by the token file below: the child name
  // is a fresh 128-bit UUID pre-checked absent, the token file must be
  // absent before writing, and cleanup only removes our own token file
  // plus the now-empty child we created.
  if (await call(() => host.fileExists(file)) !== false) throw new Error('probe-token-not-absent')
  tokenWriteSent = true
  if (await call(() => host.writeAllText(file, token)) !== true) throw new Error('probe-write-failed')
  if (await call(() => host.readAllText(file)) !== token) throw new Error('token-mismatch')
  if (await call(() => host.deleteFile(file)) !== true) throw new Error('probe-delete-failed')
  const remaining = await call(() => host.list(child))
  if (!Array.isArray(remaining) || remaining.some(entry => typeof entry !== 'string') || remaining.length !== 0) throw new Error('probe-directory-not-empty')
  if (await call(() => host.removeDirectory(child)) !== true) throw new Error('probe-remove-failed')
  const parentEntries = await call(() => host.list(targetDir))
  if (!Array.isArray(parentEntries) || parentEntries.some(entry => typeof entry !== 'string') || parentEntries.includes(childName)) throw new Error('probe-cleanup-unverified')
  if (await call(() => host.directoryExists(child)) !== false) throw new Error('probe-cleanup-unverified')
  return { ok: true }
  } catch (e) {
    // Best-effort removal of OUR empty child when failure happened before
    // any token write and the fencing guard still holds. Timeout outcomes
    // and post-write failures keep the artifact untouched (spec: no blind
    // cleanup after a sent mutation). Owner UAT showed failed probes
    // leaving `.rpa-probe-*` junk folders in the macro tree.
    if (created && !tokenWriteSent && !(e && e.message === 'probe-timeout')) {
      try {
        const entries = await call(() => host.list(child))
        if (Array.isArray(entries) && entries.length === 0) await call(() => host.removeDirectory(child))
      } catch (_) { /* guard lost or host error: leave the artifact */ }
    }
    throw e
  }
}
module.exports = { probeTargetDir }
