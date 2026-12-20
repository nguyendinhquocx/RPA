'use strict'

const { validateLogicalPath, validateStorageId, validateMacroName, joinWithinRoot, stableStringify, normalizeMacroPath } = require('./macro_path_guard')
const { MACRO_LOCK, withMacroFileLock } = require('../../storage/macro_file_lock')

const BROWSER_TRASH_KEY = 'rpa_macro_trash_v1'
const BROWSER_TRASH_LOCK = 'uivision:rpa:macro-browser-trash:v1'
const TRASH_ITEM_MAX_BYTES = 262144
const TRASH_TOTAL_BUDGET_BYTES = 1048576
const MAX_LIST_FILES = 300
const MAX_LIST_BYTES = 24 * 1024
const MAX_READ_BYTES = 200 * 1024

let browserTrashQueueTail = Promise.resolve()
function withLock(name, tailRef, fn) {
  const run = () => {
    const next = tailRef.then(fn, fn)
    browserTrashQueueTail = next.catch(() => {})
    return next
  }
  const locks = typeof navigator !== 'undefined' && navigator.locks
  if (locks && typeof locks.request === 'function') return locks.request(name, { mode: 'exclusive' }, run)
  return run()
}

function fail(code, message, extra) {
  const e = new Error(message || code)
  e.code = code
  if (extra) Object.assign(e, extra)
  return e
}

function bytes(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return unescape(encodeURIComponent(text)).length
}

function makeTrashId(genId, now) {
  const id = String(genId ? genId() : `t_${now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`)
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw fail('invalid-trash-id', 'Generated Trash id is invalid.')
  return id
}

function createBrowserMacroTrash(options) {
  const opts = options || {}
  const storage = opts.storage
  const physical = opts.browserPhysical
  const now = opts.now || (() => Date.now())
  const genId = opts.genId
  const listFiles = opts.listMacroFiles
  if (!storage || !physical) throw new TypeError('createBrowserMacroTrash requires storage and browserPhysical.')

  const read = async () => {
    const got = await storage.get(BROWSER_TRASH_KEY)
    const raw = got && got[BROWSER_TRASH_KEY]
    return raw && raw.version === 1 && raw.items && typeof raw.items === 'object'
      ? { version: 1, items: { ...raw.items } }
      : { version: 1, items: {} }
  }
  const write = (data) => storage.set({ [BROWSER_TRASH_KEY]: data })
  const idsAreUncertain = (data) => Object.values(data.items).some(item => !item || item.state !== 'clean')
  const list = async () => withLock(BROWSER_TRASH_LOCK, browserTrashQueueTail, async () => {
    const data = await read()
    const items = Object.values(data.items).filter(item => item && item.version === 1)
      .sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0))
      .map(({ payload, ...metadata }) => metadata)
    return { items, invalidCount: Object.keys(data.items).length - items.length }
  })
  const put = async (args) => withLock(BROWSER_TRASH_LOCK, browserTrashQueueTail, async () => {
    const data = await read()
    if (Object.keys(data.items).length >= 200) throw fail('trash-full', 'Browser Trash is full (200 items). Restore or remove items before deleting more.')
    const id = makeTrashId(genId, now)
    if (Object.prototype.hasOwnProperty.call(data.items, id)) throw fail('trash-id-collision', 'Browser Trash id already exists.')
    const item = {
      version: 1, trashId: id, originalStorageId: args.originalStorageId, originalPath: args.originalPath,
      name: args.name, kind: args.kind, size: Number(args.size) || 0, deletedAt: now(),
      payload: args.payload, state: 'clean'
    }
    const itemBytes = bytes(item)
    if (itemBytes > TRASH_ITEM_MAX_BYTES) throw fail('trash-item-too-large', `Browser Trash item exceeds ${TRASH_ITEM_MAX_BYTES} bytes.`)
    const total = Object.values(data.items).reduce((sum, old) => sum + (old ? bytes(old) : 0), 0)
    if (total + itemBytes > TRASH_TOTAL_BUDGET_BYTES) throw fail('trash-full', `Browser Trash budget exceeds ${TRASH_TOTAL_BUDGET_BYTES} bytes.`)
    data.items[id] = item
    try { await write(data) } catch (e) { throw fail('trash-quota-failed', `Could not save a Trash copy; the original file was not removed. ${(e && e.message) || e}`) }
    try {
      await physical.removeExact(item.originalStorageId)
      if (await physical.existsExact(item.originalStorageId)) throw fail('trash-remove-uncertain', 'The original file still exists after Trash removal.')
      return { trashId: id }
    } catch (e) {
      const latest = await read().catch(() => data)
      if (latest.items[id]) latest.items[id] = { ...latest.items[id], state: 'uncertain' }
      await write(latest).catch(() => {})
      throw e
    }
  })
  const restore = async (trashId) => withLock(BROWSER_TRASH_LOCK, browserTrashQueueTail, async () => {
    const data = await read()
    if (idsAreUncertain(data)) throw fail('trash-uncertain', 'Browser Trash has an unresolved removal; restore is blocked.')
    const item = data.items[trashId]
    if (!item) throw fail('not-found', 'Browser Trash item not found.')
    if (await physical.existsExact(item.originalStorageId)) throw fail('restore-conflict', 'A file already exists at the original physical path.')
    await physical.writeDecodedExact(item.originalStorageId, item.payload)
    if (listFiles) {
      const files = await listFiles()
      const found = (files || []).find(file => file.id === item.originalStorageId)
      if (!found || found.path !== item.originalPath) throw fail('restore-verify-failed', 'Restored browser entry did not map back to its original path.')
    }
    const latest = await read()
    delete latest.items[trashId]
    await write(latest)
    return { restored: item.originalPath }
  })
  return { list, put, restore, getUnknownOps: async () => {
    const result = await list()
    return result.items.filter(item => item.state !== 'clean').map(item => ({ trashId: item.trashId, namespace: 'macros', kind: 'file', state: item.state, originalPath: item.originalPath }))
  } }
}

// Testable core used by browser_macro_physical.ts. The TypeScript adapter is
// the sole owner of the real cross-context Browser filesystem lock and injects
// it here, so each public mutation acquires it exactly once.
function createBrowserMacroPhysicalCore(options) {
  const opts = options || {}
  const fs = opts.fs
  const macroStorage = opts.macroStorage
  const encodeDecoded = opts.encodeDecoded
  const withMutationLock = opts.withMutationLock
  if (!fs || !macroStorage || typeof encodeDecoded !== 'function' || typeof withMutationLock !== 'function') throw new TypeError('Browser physical adapter core requires fs, macroStorage, encodeDecoded, and withMutationLock.')
  const fullPathOf = (id) => `/macros/${validateStorageId(id).path}`
  const readDecoded = (id) => macroStorage.read(fullPathOf(id), 'Text')
  const statEntry = (id) => macroStorage.stat(fullPathOf(id))
  const existsExact = (id) => fs.exists(fullPathOf(id), { type: 'file' })
  const removeExact = (id) => {
    const full = fullPathOf(id)
    return withMutationLock(() => fs.removeFile(full))
  }
  const writeDecodedExact = (id, decoded) => {
    const full = fullPathOf(id)
    const blob = encodeDecoded(decoded)
    const parent = full.slice(0, full.lastIndexOf('/')) || '/'
    return withMutationLock(async () => {
      await fs.getDirectory(parent, true)
      if (await fs.exists(full, { type: 'file' })) await fs.removeFile(full)
      await fs.writeFile(full, blob)
    })
  }
  const renameExact = (fromId, toId) => {
    const from = fullPathOf(fromId), to = fullPathOf(toId)
    const parent = to.slice(0, to.lastIndexOf('/')) || '/'
    return withMutationLock(async () => {
      await fs.getDirectory(parent, true)
      await fs.moveFile(from, to)
    })
  }
  return { fullPathOf, readDecoded, statEntry, existsExact, removeExact, writeDecodedExact, renameExact }
}

function createMacroFileOps(options) {
  const opts = options || {}
  const macroStorage = opts.macroStorage
  const trash = opts.trash
  const browserTrash = opts.browserTrash
  const browserPhysical = opts.browserPhysical
  const getNativeUnknownOps = opts.getNativeUnknownOps || (trash && typeof trash.getUnknownOps === 'function' ? () => trash.getUnknownOps() : async () => [])
  const sha256Hex = opts.sha256Hex
  const now = opts.now || (() => Date.now())
  const genId = opts.genId || (() => `macro_${now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`)
  const getRootIdentity = opts.getRootIdentity || (() => null)
  const emitter = opts.emitter || {}
  if (!macroStorage) throw new TypeError('createMacroFileOps requires macroStorage.')

  const backend = opts.backend || 'xfile'
  const isBrowser = backend === 'browser'
  const caseSensitive = isBrowser || !(macroStorage.isWin32Path && macroStorage.isWin32Path() === true)
  const normalize = (value) => normalizeMacroPath(value, { caseSensitive })
  const logicalPathFor = (physicalId) => {
    const id = String(physicalId || '').replace(/\\/g, '/')
    if (isBrowser) {
      const lastSlash = id.lastIndexOf('/')
      const base = id.slice(lastSlash + 1)
      const dot = base.lastIndexOf('.')
      return dot < 0 ? id : id.slice(0, lastSlash + 1) + base.slice(0, dot)
    }
    if (/\.js\.json$/i.test(id)) return id.slice(0, -5)
    if (/\.json$/i.test(id)) return id.slice(0, -5)
    return id
  }
  const fullPathOf = (storageId) => isBrowser && browserPhysical
    ? browserPhysical.fullPathOf(storageId)
    : macroStorage.filePath(storageId)
  const emitChanged = async () => {
    if (typeof emitter.notifyChanged === 'function') await Promise.resolve().then(() => emitter.notifyChanged()).catch(() => {})
  }

  const withMacroLock = withMacroFileLock
  const toStorageId = (entry) => String(entry.relativePath || '').replace(/\\/g, '/')
  const readDecoded = async (storageId) => isBrowser
    ? browserPhysical.readDecoded(storageId)
    : macroStorage.read(storageId, 'Text')
  const statExact = async (storageId) => isBrowser
    ? browserPhysical.statEntry(storageId)
    : macroStorage.stat(storageId)
  const existsExact = async (storageId) => isBrowser
    ? browserPhysical.existsExact(storageId)
    : macroStorage.fileExists(storageId)

  async function collectAll() {
    const files = []
    const directories = []
    const walk = async (physicalDir, logicalDir) => {
      const entries = await macroStorage.list(physicalDir)
      for (const entry of entries || []) {
        const storageId = toStorageId(entry)
        const logicalPath = logicalDir ? `${logicalDir}/${entry.name}` : String(entry.name || '')
        if (entry.isDirectory) {
          directories.push({ path: logicalPath, id: storageId, folder: logicalDir, size: entry.size || 0, lastModified: entry.lastModified })
          await walk(entry.fullPath, logicalPath)
        } else if (entry.isFile) {
          const kind = /\.js$/i.test(storageId) || /\.js$/i.test(logicalPath) ? 'js' : 'classic'
          files.push({ path: logicalPath, id: storageId, kind, size: Number(entry.size) || 0, lastModified: entry.lastModified, folder: logicalDir, ambiguous: false, entry })
        }
      }
    }
    await walk('/', '')
    const groups = new Map()
    for (const item of files) {
      const key = normalize(item.path)
      groups.set(key, (groups.get(key) || 0) + 1)
    }
    for (const item of files) item.ambiguous = groups.get(normalize(item.path)) > 1
    return { files, directories }
  }

  async function listFilesUnlocked(args) {
      const requestedFolder = args && args.folder != null ? String(args.folder) : ''
      let folder = ''
      if (requestedFolder && requestedFolder !== '/') folder = validateLogicalPath(requestedFolder, { allowFolder: true }).path
      const all = await collectAll()
      if (folder && !all.directories.some(dir => normalize(dir.path) === normalize(folder))) throw fail('folder-not-found', `Folder not found: ${folder}`)
      const inFolder = (value) => !folder || normalize(value) === normalize(folder) || normalize(value).startsWith(normalize(folder) + '/')
      const selectedFiles = all.files.filter(file => inFolder(file.path))
      const selectedDirs = all.directories.filter(dir => inFolder(dir.path))
      let usedBytes = 0
      let truncated = selectedFiles.length > MAX_LIST_FILES
      const resultFiles = []
      for (const file of selectedFiles) {
        const item = { path: file.path, id: file.id, kind: file.kind, size: file.size, lastModified: file.lastModified, folder: file.folder, ...(file.ambiguous ? { ambiguous: true } : {}) }
        const size = bytes(item)
        if (resultFiles.length >= MAX_LIST_FILES || usedBytes + size > MAX_LIST_BYTES) { truncated = true; continue }
        resultFiles.push(item)
        usedBytes += size
      }
      const resultDirs = []
      for (const dir of selectedDirs) {
        const item = { path: dir.path, id: dir.id, folder: dir.folder, size: dir.size, lastModified: dir.lastModified }
        const size = bytes(item)
        if (usedBytes + size > MAX_LIST_BYTES) { truncated = true; continue }
        resultDirs.push(item)
        usedBytes += size
      }
      return { folder: folder || '/', files: resultFiles, directories: resultDirs, truncated, totalFiles: selectedFiles.length }
  }

  async function listFiles(args) {
    return withMacroLock(() => listFilesUnlocked(args))
  }

  async function resolveTarget(args) {
    if (!args || (!!args.path === !!args.id)) throw fail('invalid-target', 'Provide exactly one of path or id.')
    const all = await collectAll()
    let matches
    if (typeof args.id === 'string') {
      let id
      try { id = validateStorageId(args.id).path } catch (e) { throw fail('invalid-storage-id', e.message) }
      matches = all.files.filter(file => normalize(file.id) === normalize(id))
    } else {
      const logical = validateLogicalPath(args.path).path
      matches = all.files.filter(file => normalize(file.path) === normalize(logical))
    }
    if (!matches.length) throw fail('not-found', 'Macro file not found.')
    if (matches.length > 1) throw fail('ambiguous-path', 'More than one physical macro has this logical path; use its id.', { ids: matches.map(file => file.id) })
    const file = matches[0]
    return { ...file, fullPath: fullPathOf(file.id) }
  }

  async function revisionFor(decoded) {
    if (typeof sha256Hex !== 'function') throw fail('crypto-unavailable', 'SHA-256 is unavailable; macro revision cannot be verified.')
    const fingerprint = typeof (decoded && decoded.data && decoded.data.script) === 'string'
      ? decoded.data.script
      : stableStringify({ name: decoded && decoded.name, commands: decoded && decoded.data && decoded.data.commands || [] })
    try { return String(await sha256Hex(fingerprint)).toLowerCase() } catch (e) { throw fail('crypto-unavailable', `Could not calculate SHA-256 revision: ${(e && e.message) || e}`) }
  }

  async function readTarget(target) {
    let decoded
    try { decoded = await readDecoded(target.id) } catch (e) { throw fail('read-failed', `Could not read macro file: ${(e && e.message) || e}`) }
    const isScript = !!(decoded && decoded.data && typeof decoded.data.script === 'string')
    return { decoded, kind: isScript ? 'js' : 'classic', revision: await revisionFor(decoded) }
  }

  async function readFile(args) {
    return withMacroLock(async () => {
      const target = await resolveTarget(args)
      const { decoded, kind, revision } = await readTarget(target)
      const content = kind === 'js' ? decoded.data.script : decoded.data && decoded.data.commands || []
      if (bytes(content) > MAX_READ_BYTES) throw fail('file-too-large', `Macro content exceeds ${MAX_READ_BYTES} bytes.`)
      const stat = await statExact(target.id)
      return { path: target.path, id: target.id, kind, name: target.path.slice(target.path.lastIndexOf('/') + 1), size: Number(stat && stat.size) || target.size, lastModified: stat && stat.lastModified || target.lastModified, revision, ...(kind === 'js' ? { script: decoded.data.script } : { commands: decoded.data.commands || [] }) }
    })
  }

  async function createFile(args) {
    return withMacroLock(async () => {
      const name = validateMacroName(args && args.name)
      const rawFolder = args && args.folder != null ? String(args.folder) : 'AI Generated'
      const folder = !rawFolder || rawFolder === '/' ? '' : validateLogicalPath(rawFolder, { allowFolder: true }).path
      if (typeof (args && args.script) !== 'string') throw fail('invalid-script', 'script must be a string.')
      const logical = `${folder ? folder + '/' : ''}${name}.js`
      validateLogicalPath(logical)
      const all = await collectAll()
      if (all.files.some(file => normalize(file.path) === normalize(logical))) throw fail('already-exists', `A macro already exists at ${logical}.`)
      if (folder) await macroStorage.ensureDirectory(folder)
      const id = String(genId())
      await macroStorage.write(logical, { id, name: `${name}.js`, data: { commands: [], script: args.script } })
      const target = await resolveTarget({ path: logical })
      const reread = await readTarget(target)
      if (reread.kind !== 'js' || reread.decoded.data.script !== args.script) throw fail('write-verify-failed', 'Created macro did not match the requested script.')
      await emitChanged()
      return { path: target.path, id: target.id, revision: reread.revision }
    })
  }

  async function updateFile(args, hooks) {
    return withMacroLock(async () => {
      const target = await resolveTarget(args)
      if (hooks && typeof hooks.beforeTarget === 'function') await hooks.beforeTarget(target)
      const current = await readTarget(target)
      if (current.kind !== 'js') throw fail('classic-read-only', 'Classic macros cannot be edited by file tools; use the macro editor and set_macro.')
      if (current.revision !== args.expectedRevision) throw fail('stale-revision', 'Macro changed since it was read. Re-read it before retrying.')
      if (typeof args.script !== 'string') throw fail('invalid-script', 'script must be a string.')
      const updated = { ...current.decoded, data: { ...(current.decoded.data || {}), script: args.script } }
      if (isBrowser) await browserPhysical.writeDecodedExact(target.id, updated)
      else await macroStorage.write(target.id, updated)
      const verified = await readTarget(target)
      if (verified.kind !== 'js' || verified.decoded.data.script !== args.script) throw fail('write-verify-failed', 'Updated macro did not match the requested script.')
      await emitChanged()
      return { path: target.path, id: target.id, revision: verified.revision }
    })
  }

  async function renameFile(args, hooks) {
    return withMacroLock(async () => {
      const target = await resolveTarget(args)
      if (hooks && typeof hooks.beforeTarget === 'function') await hooks.beforeTarget(target)
      if (!args.newName && args.folder == null) throw fail('invalid-rename', 'Provide newName, folder, or both.')
      const current = await readTarget(target)
      if (current.revision !== args.expectedRevision) throw fail('stale-revision', 'Macro changed since it was read. Re-read it before retrying.')
      const oldFolder = target.path.includes('/') ? target.path.slice(0, target.path.lastIndexOf('/')) : ''
      const oldBase = target.path.slice(target.path.lastIndexOf('/') + 1).replace(/\.js$/i, '')
      const newBase = args.newName != null ? validateMacroName(String(args.newName)) : validateMacroName(oldBase)
      const rawFolder = args.folder == null ? oldFolder : String(args.folder)
      const newFolder = !rawFolder || rawFolder === '/' ? '' : validateLogicalPath(rawFolder, { allowFolder: true }).path
      const physical = target.id.replace(/\\/g, '/')
      let suffix = ''
      if (/\.js\.json$/i.test(physical)) suffix = '.js.json'
      else if (/\.js$/i.test(physical)) suffix = '.js'
      else if (/\.json$/i.test(physical)) suffix = '.json'
      else suffix = ''
      const targetId = `${newFolder ? newFolder + '/' : ''}${newBase}${suffix}`
      validateStorageId(targetId)
      const targetLogical = logicalPathFor(targetId)
      validateLogicalPath(targetLogical)
      if (normalize(targetId) === normalize(target.id)) return { from: target.path, to: target.path, id: target.id, revision: current.revision }
      const all = await collectAll()
      if (all.files.some(file => normalize(file.id) === normalize(targetId) || normalize(file.path) === normalize(targetLogical))) throw fail('already-exists', `A macro already exists at ${targetLogical}.`)
      try {
        if (newFolder) await macroStorage.ensureDirectory(newFolder)
        try {
          if (isBrowser) await browserPhysical.renameExact(target.id, targetId)
          else await macroStorage.rename(target.id, targetId)
        } catch (e) {
          throw fail('rename-failed', `Could not rename macro file: ${(e && e.message) || e}`)
        }
        let after
        try { after = await readDecoded(targetId) } catch (e) {
          throw fail('rename-verify-failed', `Renamed file could not be read back: ${(e && e.message) || e}`)
        }
        const afterKind = after && after.data && typeof after.data.script === 'string' ? 'js' : 'classic'
        const sameContent = afterKind === current.kind && (current.kind === 'js'
          ? after.data.script === current.decoded.data.script
          : stableStringify(after.data && after.data.commands || []) === stableStringify(current.decoded.data && current.decoded.data.commands || []))
        if (!sameContent) throw fail('rename-verify-failed', 'Renamed file content differs from the source snapshot.')
        const nextRevision = await revisionFor(after)
        await emitChanged()
        return { from: target.path, to: targetLogical, logicalPath: targetLogical, id: targetId, revision: nextRevision }
      } catch (e) {
        const probeExistence = async (storageId) => {
          try { return { exists: !!(await existsExact(storageId)) } }
          catch (probeError) { return { exists: null, error: String((probeError && probeError.message) || probeError) } }
        }
        const [sourceProbe, targetProbe] = await Promise.all([
          probeExistence(target.id),
          probeExistence(targetId)
        ])
        throw fail(e && e.code || 'rename-failed', (e && e.message) || String(e), {
          sourceExists: sourceProbe.exists,
          targetExists: targetProbe.exists,
          ...(sourceProbe.error ? { sourceProbeError: sourceProbe.error } : {}),
          ...(targetProbe.error ? { targetProbeError: targetProbe.error } : {})
        })
      }
    })
  }

  async function deleteFile(args, hooks) {
    return withMacroLock(async () => {
      const target = await resolveTarget(args)
      if (hooks && typeof hooks.beforeTarget === 'function') await hooks.beforeTarget(target)
      const current = await readTarget(target)
      if (current.revision !== args.expectedRevision) throw fail('stale-revision', 'Macro changed since it was read. Re-read it before retrying.')
      const identity = getRootIdentity()
      let result
      if (isBrowser) {
        if (!browserTrash) throw fail('trash-unavailable', 'Browser Trash is unavailable.')
        result = await browserTrash.put({ originalStorageId: target.id, originalPath: target.path, name: target.path.slice(target.path.lastIndexOf('/') + 1), kind: current.kind, size: target.size, payload: current.decoded })
      } else {
        if (!trash) throw fail('trash-unavailable', 'XFile Trash is unavailable.')
        const root = identity && identity.macroRoot || macroStorage.dirPath('/')
        const sourcePath = joinWithinRoot(root, target.id, macroStorage.isWin32Path && macroStorage.isWin32Path() ? '\\' : '/')
        result = await trash.putFile({ namespace: 'macros', sourcePath, rootIdentity: identity, originalPath: target.path, originalStorageId: target.id, name: target.path.slice(target.path.lastIndexOf('/') + 1), kind: current.kind, size: target.size })
      }
      await emitChanged()
      return { deleted: target.path, trashId: result.trashId }
    })
  }

  async function listTrash() {
    return withMacroLock(async () => {
      // Read the native journal first. Filesystem failures must not hide uncertain
      // operations, especially when the gateway has a pending-native-op marker.
      let journalError = null
      let unknownOps = []
      try { unknownOps = await getNativeUnknownOps() }
      catch (e) {
        journalError = e && e.code ? e.code : String((e && e.message) || e)
        unknownOps = [{ opId: null, namespace: 'macros', state: 'unknown', error: journalError }]
      }
      if (isBrowser && browserTrash) {
        try {
          const b = await browserTrash.list()
          unknownOps = unknownOps.concat((b.items || []).filter(item => item.state === 'uncertain').map(item => ({ trashId: item.trashId, namespace: 'macros', kind: 'file', state: 'uncertain', originalPath: item.originalPath })))
          return { items: b.items || [], fsStatus: journalError ? 'unavailable' : 'ok', ...(journalError ? { fsError: journalError } : {}), unknownOps, invalidCount: b.invalidCount || 0 }
        } catch (e) {
          const reason = e && e.code ? e.code : String((e && e.message) || e)
          return { items: [], fsStatus: 'unavailable', fsError: reason, unknownOps: unknownOps.concat([{ namespace: 'macros', state: 'unknown', error: reason }]), invalidCount: 0 }
        }
      }
      try {
        if (!trash) return { items: [], fsStatus: journalError ? 'unavailable' : 'ok', ...(journalError ? { fsError: journalError } : {}), unknownOps, invalidCount: 0 }
        const result = await trash.list('macros')
        return { items: result.items || [], fsStatus: journalError ? 'unavailable' : 'ok', ...(journalError ? { fsError: journalError } : {}), unknownOps, invalidCount: result.invalidCount || 0 }
      } catch (e) {
        const reason = e && e.code ? e.code : String((e && e.message) || e)
        return { items: [], fsStatus: 'unavailable', fsError: reason, unknownOps, invalidCount: 0 }
      }
    })
  }

  async function restoreTrash(args) {
    return withMacroLock(async () => {
      if (!args || !args.trashId) throw fail('invalid-trash-id', 'trashId is required.')
      let unknownOps
      try { unknownOps = await getNativeUnknownOps() }
      catch (e) { throw fail('trash-journal-unavailable', `Could not verify native Trash journal: ${(e && e.message) || e}`) }
      if (Array.isArray(unknownOps) && unknownOps.length) throw fail('trash-uncertain', 'Trash has an unresolved native operation; restore is blocked until it is inspected or recovered.')
      let result
      if (isBrowser) {
        if (!browserTrash) throw fail('trash-unavailable', 'Browser Trash is unavailable.')
        result = await browserTrash.restore(args.trashId)
      } else {
        if (!trash) throw fail('trash-unavailable', 'XFile Trash is unavailable.')
        result = await trash.restore(args.trashId)
      }
      await emitChanged()
      return result
    })
  }

  return { listFiles, listFilesUnlocked, listPhysicalEntriesUnlocked: collectAll, resolveTarget, readFile, createFile, updateFile, renameFile, deleteFile, listTrash, restoreTrash, logicalPathFor, fullPathOf, derivedPathOf: (id) => macroStorage.filePath(id), normalizePath: normalize, caseSensitive }
}

module.exports = {
  MACRO_LOCK,
  BROWSER_TRASH_KEY,
  TRASH_ITEM_MAX_BYTES,
  TRASH_TOTAL_BUDGET_BYTES,
  createBrowserMacroTrash,
  createBrowserMacroPhysicalCore,
  createMacroFileOps
}
