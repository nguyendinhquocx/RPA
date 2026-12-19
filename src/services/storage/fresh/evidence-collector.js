'use strict'

// Conservative read-only scanners, not wired to extension bootstrap. The
// caller must provide an existing filesystem root and enforce the boot barrier.
async function inspectFilesystem (root, timeoutMs = 5000) {
  let timer
  let aborted = false
  async function scan () {
    if (!root || root.isDirectory !== true) return 'unknown'
    const stack = [{ entry: root, depth: 0 }]
    const visited = new Set()
    let count = 0
    while (stack.length && !aborted) {
      const { entry, depth } = stack.pop()
      if (depth > 64 || visited.has(entry) || typeof entry.createReader !== 'function') return 'unknown'
      visited.add(entry)
      const reader = entry.createReader()
      if (!reader || typeof reader.readEntries !== 'function') return 'unknown'
      for (;;) {
        if (aborted) return 'unknown'
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
        if (!Array.isArray(batch)) return 'unknown'
        if (!batch.length) break
        count += batch.length
        if (count > 10000) return 'unknown'
        for (const item of batch) {
          if (!item || (item.isFile === true && item.isDirectory === true)) return 'unknown'
          if (item.isFile === true) return 'nonempty'
          if (item.isDirectory === true) stack.push({ entry: item, depth: depth + 1 })
          else return 'unknown'
        }
      }
    }
    return aborted ? 'unknown' : 'empty'
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return 'unknown'
  try {
    return await Promise.race([
      scan().catch(() => 'unknown'),
      new Promise(resolve => { timer = setTimeout(() => { aborted = true; resolve('unknown') }, timeoutMs) })
    ])
  } finally { aborted = true; clearTimeout(timer) }
}

async function inspectIndexedDB (indexedDB, timeoutMs = 5000) {
  if (!indexedDB || typeof indexedDB.databases !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return 'unknown'
  let timer
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => indexedDB.databases()),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs) })
    ])
    // Opening a listed database could create one if it disappeared in between.
    // Any existing database is conservatively unknown, even if it is empty.
    return Array.isArray(result) && result.length === 0 ? 'empty' : 'unknown'
  } catch (_) { return 'unknown' } finally { clearTimeout(timer) }
}
module.exports = { inspectFilesystem, inspectIndexedDB }
