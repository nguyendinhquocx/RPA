'use strict'

const JOURNAL_KEY = 'rpa_trash_ops_v1'
const JOURNAL_LOCK = 'uivision:rpa:trash-journal:v1'
const CLEAN_STATES = new Set(['committed', 'restored'])
const NON_CLEAN_STATES = new Set(['prepared', 'failed-unknown', 'restoring', 'restore-failed-unknown'])
const TRASH_ID_RE = /^[A-Za-z0-9_-]{1,80}$/

let fallbackTail = Promise.resolve()
function withJournalLock(fn) {
  const run = () => {
    const next = fallbackTail.then(fn, fn)
    fallbackTail = next.catch(() => {})
    return next
  }
  const locks = typeof navigator !== 'undefined' && navigator.locks
  return locks && typeof locks.request === 'function'
    ? locks.request(JOURNAL_LOCK, { mode: 'exclusive' }, run)
    : run()
}

function error(code, message) {
  const e = new Error(message || code)
  e.code = code
  return e
}

function isNonCleanOp(op) {
  return !op || !CLEAN_STATES.has(op.state)
}

function summarizeUnknownOp(op) {
  const value = op && typeof op === 'object' ? op : {}
  return {
    opId: value.opId || null,
    namespace: value.namespace,
    trashId: value.trashId,
    kind: value.kind,
    state: value.state || 'unknown',
    originalPath: value.originalPath,
    startedAt: value.startedAt
  }
}

function parseJournal(raw) {
  if (raw === undefined) return { version: 1, ops: {} }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1 ||
    !raw.ops || typeof raw.ops !== 'object' || Array.isArray(raw.ops)) {
    throw error('trash-journal-malformed', 'Trash journal is present but malformed; refusing to overwrite it.')
  }
  return { version: 1, ops: { ...raw.ops } }
}

async function getJournalUnknownOps(storage) {
  if (!storage || typeof storage.get !== 'function') throw error('trash-journal-unavailable', 'Trash journal storage is unavailable.')
  return withJournalLock(async () => {
    let raw
    try {
      const got = await storage.get(JOURNAL_KEY)
      raw = got && got[JOURNAL_KEY]
    } catch (e) {
      throw error('trash-journal-unavailable', `Could not read Trash journal: ${(e && e.message) || e}`)
    }
    const journal = parseJournal(raw)
    return Object.values(journal.ops).filter(isNonCleanOp).map(summarizeUnknownOp)
  })
}

function validateRel(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 400 || /^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw) || raw.includes(':') || /[\x00-\x1f<>"|?*]/.test(raw)) {
    throw error('invalid-storage-id', 'Invalid relative storage path.')
  }
  const normalized = raw.replace(/\\/g, '/')
  if (normalized.split('/').some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s))) {
    throw error('invalid-storage-id', 'Invalid relative storage path.')
  }
  return normalized
}

function canonicalPath(value) {
  const s = String(value || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s
}

function rootMatches(expected, current, namespace) {
  if (!expected || !current || expected.namespace !== namespace || current.namespace !== namespace) return false
  if (expected.backend !== current.backend || canonicalPath(expected.home) !== canonicalPath(current.home)) return false
  if (namespace === 'macros') return canonicalPath(expected.macroRoot) === canonicalPath(current.macroRoot)
  return true
}

function resultOf(promise) {
  return Promise.resolve(promise).then((result) => {
    if (result === false) throw error('native-operation-failed', 'Native filesystem operation returned false.')
    return result
  })
}

function createFileTrash(options) {
  const opts = options || {}
  const storage = opts.storage
  const fs = opts.fs
  const path = opts.path
  const join = opts.join || (path && path.join && path.join.bind(path))
  const sep = opts.sep || (path && path.sep) || '/'
  const now = opts.now || (() => Date.now())
  const genId = opts.genId || (() => `t_${now().toString(36)}_${Math.random().toString(16).slice(2, 10)}`)
  const resolveRootIdentity = opts.resolveRootIdentity || (() => null)
  if (!storage || !fs || !path || !join) throw new TypeError('createFileTrash requires storage, fs, path, and join.')

  const normalizeFsPath = (p) => String(p || '').replace(/[\\/]+$/, '')
  const joinPath = (...parts) => join(...parts)
  const trashBase = (namespace, rootIdentity) => joinPath(rootIdentity.home, '.rpa-trash', namespace)
  const trashDirFor = (namespace, id, rootIdentity) => joinPath(trashBase(namespace, rootIdentity), id)
  const fullPath = (root, rel) => joinPath(root, ...validateRel(rel).split('/'))
  const assertWithin = (root, target) => {
    const relative = path.relative(root, target)
    if (!relative || relative === '..' || relative.startsWith(`..${sep}`) || path.isAbsolute(relative)) throw error('invalid-storage-path', 'Path must remain beneath its expected root.')
    return target
  }

  async function readJournalUnlocked() {
    let got
    try {
      got = await storage.get(JOURNAL_KEY)
    } catch (e) {
      throw error('trash-journal-unavailable', `Could not read Trash journal: ${(e && e.message) || e}`)
    }
    return parseJournal(got && got[JOURNAL_KEY])
  }

  async function writeJournalUnlocked(journal) {
    try {
      await storage.set({ [JOURNAL_KEY]: journal })
    } catch (e) {
      throw error('trash-journal-unavailable', `Could not persist Trash journal: ${(e && e.message) || e}`)
    }
  }

  async function mutateJournal(mutator) {
    return withJournalLock(async () => {
      const journal = await readJournalUnlocked()
      const result = await mutator(journal)
      await writeJournalUnlocked(journal)
      return result
    })
  }

  async function deleteJournalOp(opId) {
    return withJournalLock(async () => {
      const journal = await readJournalUnlocked()
      delete journal.ops[opId]
      await writeJournalUnlocked(journal)
    })
  }

  async function setOpState(opId, state, extra) {
    return mutateJournal((journal) => {
      const op = journal.ops[opId]
      if (op) journal.ops[opId] = { ...op, ...(extra || {}), state, updatedAt: now() }
    })
  }

  async function pruneCleanOps(guard) {
    return withJournalLock(async () => {
      const journal = await readJournalUnlocked()
      const restoredDirs = []
      for (const op of Object.values(journal.ops)) {
        if (op && op.state === 'restored' && op.trashDir) restoredDirs.push(op.trashDir)
      }
      // Clean up BEFORE forgetting the ops: if a guard rejects mid-cleanup the
      // error propagates with the journal untouched, so a later call can retry
      // instead of orphaning the trash directory with no record left.
      for (const dir of restoredDirs) {
        if (guard) await cleanupDir(dir, guard)
        else await cleanupDir(dir).catch(() => {})
      }
      for (const [id, op] of Object.entries(journal.ops)) {
        if (op && CLEAN_STATES.has(op.state)) delete journal.ops[id]
      }
      await writeJournalUnlocked(journal)
    })
  }

  async function cleanupDir(dir, guard) {
    if (!dir) return
    if (guard != null) {
      // Guarded cleanup is strict: native failures propagate so pruneCleanOps
      // keeps the journal op for a later retry instead of orphaning residue
      // with no record left. Unguarded cleanup below stays best-effort.
      if (!(await fs.directoryExists({ path: dir }))) return
      const entries = await readEntries(dir)
      for (const entry of entries) {
        const child = joinPath(dir, entry.name)
        if (entry.isDirectory) await cleanupDir(child, guard)
        else {
          await checkGuard(guard)
          await resultOf(fs.deleteFile({ path: child }))
        }
      }
      if (await fs.directoryExists({ path: dir })) {
        await checkGuard(guard)
        await resultOf(fs.removeDirectory({ path: dir }))
      }
      return
    }
    let exists = false
    try { exists = await fs.directoryExists({ path: dir }) } catch (e) { return }
    if (!exists) return
    let entries = []
    try { entries = await readEntries(dir) } catch (e) { return }
    for (const entry of entries) {
      const child = joinPath(dir, entry.name)
      if (entry.isDirectory) await cleanupDir(child, guard)
      else {
        await checkGuard(guard)
        await fs.deleteFile({ path: child }).catch(() => {})
      }
    }
    try { exists = await fs.directoryExists({ path: dir }) } catch (e) { exists = false }
    if (exists) {
      await checkGuard(guard)
      await fs.removeDirectory({ path: dir }).catch(() => {})
      try { exists = await fs.directoryExists({ path: dir }) } catch (e) { exists = false }
      if (exists) await fs.removeDirectory({ path: dir }).catch(() => {})
    }
  }

  const readText = async (file) => {
    const response = await fs.readAllText({ path: file })
    if (response && typeof response === 'object' && typeof response.errorCode === 'number' && response.errorCode !== 0) {
      throw error('trash-read-failed', `Could not read ${file}.`)
    }
    return response && typeof response === 'object' && Object.prototype.hasOwnProperty.call(response, 'content') ? response.content : response
  }

  const writeText = async (file, text) => resultOf(fs.writeAllText({ path: file, content: text }))
  const ensureDir = async (dir) => resultOf(fs.ensureDir({ path: dir }))
  const fileExists = async (file) => fs.fileExists({ path: file })
  const dirExists = async (dir) => fs.directoryExists({ path: dir })
  const moveFile = async (from, to) => resultOf(fs.moveFile({ sourcePath: from, targetPath: to }))
  const removeDirectory = async (dir) => resultOf(fs.removeDirectory({ path: dir }))
  const readEntries = async (dir) => {
    const result = await fs.getEntries({ path: dir, extensions: [], brief: false })
    if (!result || result.errorCode !== undefined && result.errorCode !== 0) {
      throw error('trash-list-failed', `Could not list ${dir}.`)
    }
    return Array.isArray(result.entries) ? result.entries : []
  }

  const newId = () => {
    const id = String(genId())
    if (!TRASH_ID_RE.test(id)) throw error('invalid-trash-id', 'Generated Trash id is invalid.')
    return id
  }

  const createOp = async (op) => mutateJournal((journal) => {
    if (journal.ops[op.opId]) throw error('trash-id-collision', 'Trash operation id already exists.')
    journal.ops[op.opId] = op
  })

  const assertNoUncertainOps = async (guard) => {
    await pruneCleanOps(guard)
    const journal = await withJournalLock(() => readJournalUnlocked())
    if (Object.values(journal.ops).some(isNonCleanOp)) throw error('trash-uncertain', 'Trash has an unresolved operation; restore is blocked until it is inspected or recovered.')
  }

  const getUnknownOps = async () => {
    await pruneCleanOps()
    const journal = await withJournalLock(() => readJournalUnlocked())
    return Object.values(journal.ops).filter(isNonCleanOp).map(summarizeUnknownOp)
  }

  async function putFile(args) {
    const namespace = args && args.namespace || 'macros'
    if (namespace !== 'macros') throw error('invalid-namespace', 'putFile supports the macros namespace.')
    const rootIdentity = args.rootIdentity || resolveRootIdentity(namespace)
    if (!rootIdentity || rootIdentity.namespace !== namespace || !rootIdentity.home || !rootIdentity.macroRoot) throw error('invalid-root-identity', 'Macro Trash requires a complete XFile root identity.')
    const originalStorageId = validateRel(args.originalStorageId)
    const sourcePath = normalizeFsPath(args.sourcePath)
    const expectedSource = normalizeFsPath(fullPath(rootIdentity.macroRoot, originalStorageId))
    if (canonicalPath(sourcePath) !== canonicalPath(expectedSource)) throw error('invalid-source-path', 'Source path does not match the macro root and physical storage id.')
    const id = newId()
    const trashDir = trashDirFor(namespace, id, rootIdentity)
    const ext = path.extname(sourcePath) || '.bin'
    const payloadPath = joinPath(trashDir, `payload${ext}`)
    const meta = {
      version: 1, trashId: id, namespace, kind: 'file', originalPath: String(args.originalPath || ''),
      originalStorageId, name: String(args.name || ''), kindFile: args.kind === 'js' ? 'js' : 'classic',
      size: Number(args.size) || 0, deletedAt: now(), backend: 'xfile', rootIdentity, payloadPath
    }
    if (!meta.originalPath) throw error('invalid-trash-meta', 'Original logical path is required.')
    const opId = `op_${id}`
    const op = { opId, namespace, trashId: id, kind: 'file', state: 'prepared', originalPath: meta.originalPath, originalStorageId, rootIdentity, trashDir, payloadPath, startedAt: now(), updatedAt: now() }
    if (await dirExists(trashDir)) throw error('trash-id-collision', 'Trash destination already exists; no source file was moved.')
    await createOp(op)
    try {
      await ensureDir(trashDir)
      await writeText(joinPath(trashDir, 'meta.json'), JSON.stringify(meta))
      await moveFile(sourcePath, payloadPath)
      if (!(await fileExists(payloadPath)) || (await fileExists(sourcePath))) throw error('trash-move-uncertain', 'Move did not verify; the file may be in an unknown state.')
      await setOpState(opId, 'committed')
      await deleteJournalOp(opId).catch(() => {})
      return { trashId: id }
    } catch (e) {
      await setOpState(opId, 'failed-unknown', { error: String((e && e.message) || e) }).catch(() => {})
      throw e
    }
  }

  async function readMeta(dir) {
    const raw = await readText(joinPath(dir, 'meta.json'))
    try { return typeof raw === 'string' ? JSON.parse(raw) : raw } catch (e) { return null }
  }

  async function list(namespace) {
    const ns = namespace || 'macros'
    const rootIdentity = resolveRootIdentity(ns)
    if (!rootIdentity) return { items: [], invalidCount: 0, total: 0 }
    const base = trashBase(ns, rootIdentity)
    let entries
    try {
      if (!(await dirExists(base))) return { items: [], invalidCount: 0, total: 0 }
      entries = await readEntries(base)
    } catch (e) {
      throw e
    }
    const items = []
    let invalidCount = 0
    for (const entry of entries) {
      if (!entry || !entry.isDirectory || !TRASH_ID_RE.test(String(entry.name || ''))) continue
      const dir = joinPath(base, entry.name)
      // No meta.json has two very different meanings: residue of a completed
      // restore (verified empty, no journal op owns it) vs an orphan that
      // still holds a payload or belongs to an in-flight put. Only the first
      // may be swept; anything else stays put and counts as invalid (or is
      // left to the journal's unknown-op reporting when an op owns it).
      if (!(await fileExists(joinPath(dir, 'meta.json')))) {
        const journalOwned = (journal) => Object.values(journal.ops || {})
          .some(op => op && isNonCleanOp(op) && (op.trashDir === dir || op.trashId === entry.name))
        if (journalOwned(await readJournalUnlocked())) continue
        let remaining
        try { remaining = await readEntries(dir) } catch (e) { invalidCount++; continue }
        if (remaining.length) { invalidCount++; continue }
        // Re-verify ownership and emptiness right before removal. putFile
        // journals its op before creating the directory, and extension
        // writers are serialized by the macro lock at the ops layer, so the
        // race window is narrow; a NON-extension actor could still write
        // into the directory here, where safety relies on the host refusing
        // to remove a non-empty directory (not verifiable from this repo).
        if (journalOwned(await readJournalUnlocked())) continue
        let remainingAgain
        try { remainingAgain = await readEntries(dir) } catch (e) { invalidCount++; continue }
        if (remainingAgain.length) { invalidCount++; continue }
        await fs.removeDirectory({ path: dir }).catch(() => {})
        continue
      }
      try {
        const meta = await readMeta(dir)
        const identityShapeOk = meta && meta.rootIdentity && meta.rootIdentity.namespace === ns && meta.rootIdentity.backend === 'xfile' && !!meta.rootIdentity.home && (ns !== 'macros' || !!meta.rootIdentity.macroRoot)
        if (!meta || meta.version !== 1 || meta.namespace !== ns || meta.trashId !== entry.name || !identityShapeOk) {
          invalidCount++
          continue
        }
        if (meta.kind === 'file' && ns === 'macros') {
          const storageId = validateRel(meta.originalStorageId)
          const payloadPath = normalizeFsPath(meta.payloadPath)
          assertWithin(dir, payloadPath)
          if (!meta.originalPath || !/^payload(?:\.[A-Za-z0-9]+)?$/.test(path.basename(payloadPath)) || !(await fileExists(payloadPath))) { invalidCount++; continue }
          items.push({ ...meta, originalStorageId: storageId, payloadPath, uncertain: false })
        } else if (meta.kind === 'tree' && ns === 'skills') {
          const expectedPayloadDir = joinPath(dir, 'payload')
          if (canonicalPath(meta.payloadDir) !== canonicalPath(expectedPayloadDir) || !meta.originalPath || !Array.isArray(meta.files) || !Array.isArray(meta.dirs) || !(await dirExists(expectedPayloadDir))) { invalidCount++; continue }
          for (const rel of [...meta.files, ...meta.dirs]) validateRel(rel)
          items.push({ ...meta, uncertain: false })
        } else {
          invalidCount++
        }
      } catch (e) { invalidCount++ }
    }
    items.sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0))
    const total = items.length
    return { items: items.slice(0, 100), invalidCount, total }
  }

  async function restore(trashId) {
    if (!TRASH_ID_RE.test(String(trashId || ''))) throw error('invalid-trash-id', 'Invalid Trash id.')
    await assertNoUncertainOps()
    const current = resolveRootIdentity('macros')
    if (!current || !current.home || !current.macroRoot) throw error('invalid-root-identity', 'Macro Trash requires a complete XFile root identity.')
    const dir = trashDirFor('macros', trashId, current)
    if (!(await dirExists(dir))) throw error('not-found', 'Trash item not found or invalid.')
    const meta = await readMeta(dir)
    const identityShapeOk = meta && meta.rootIdentity && meta.rootIdentity.namespace === 'macros' && meta.rootIdentity.backend === 'xfile' && !!meta.rootIdentity.home && !!meta.rootIdentity.macroRoot
    if (!meta || meta.version !== 1 || meta.trashId !== trashId || meta.namespace !== 'macros' || meta.kind !== 'file' || !identityShapeOk) throw error('not-found', 'Trash item not found or invalid.')
    const originalStorageId = validateRel(meta.originalStorageId)
    const sourcePath = normalizeFsPath(meta.payloadPath)
    assertWithin(dir, sourcePath)
    if (!meta.originalPath || !/^payload(?:\.[A-Za-z0-9]+)?$/.test(path.basename(sourcePath)) || !(await fileExists(sourcePath))) throw error('not-found', 'Trash item not found or invalid.')
    if (!rootMatches(meta.rootIdentity, current, 'macros')) throw error('trash-root-mismatch', 'Trash item belongs to a different XFile home or macro root.')
    const targetPath = fullPath(current.macroRoot, originalStorageId)
    if (await fileExists(targetPath)) throw error('restore-conflict', 'A file already exists at the original physical path.')
    const opId = `restore_${trashId}_${now().toString(36)}`
    await createOp({ opId, namespace: 'macros', trashId, kind: 'file', state: 'restoring', originalPath: meta.originalPath, originalStorageId, rootIdentity: current, trashDir: dir, payloadPath: sourcePath, startedAt: now(), updatedAt: now() })
    try {
      await ensureDir(path.dirname(targetPath))
      await moveFile(sourcePath, targetPath)
      if (!(await fileExists(targetPath)) || (await fileExists(sourcePath))) throw error('restore-verify-failed', 'Restored file did not verify at the original physical path.')
      if (typeof opts.listMacroFiles === 'function') {
        const files = await opts.listMacroFiles()
        const found = (files || []).find(item => String(item.id || item.storageId || '').replace(/\\/g, '/') === originalStorageId)
        if (!found || found.path !== meta.originalPath) throw error('restore-verify-failed', 'Restored physical entry does not map back to the original logical path.')
      }
      await setOpState(opId, 'restored')
      await cleanupDir(dir)
      await deleteJournalOp(opId).catch(() => {})
      return { restored: meta.originalPath }
    } catch (e) {
      await setOpState(opId, 'restore-failed-unknown', { error: String((e && e.message) || e) }).catch(() => {})
      throw e
    }
  }

  async function collectTree(sourceDir) {
    const files = []
    const dirs = []
    const walk = async (dir, relative) => {
      const entries = await readEntries(dir)
      for (const entry of entries) {
        const rel = relative ? `${relative}/${entry.name}` : entry.name
        validateRel(rel)
        const absolute = joinPath(dir, entry.name)
        if (entry.isDirectory) {
          dirs.push(rel)
          await walk(absolute, rel)
        } else {
          files.push(rel)
        }
      }
    }
    await walk(sourceDir, '')
    files.sort()
    dirs.sort((a, b) => b.split('/').length - a.split('/').length || a.localeCompare(b))
    return { files, dirs }
  }

  const checkGuard = async (guard) => {
    if (typeof guard === 'function') await guard()
  }

  async function putTree(args) {
    const namespace = args && args.namespace || 'skills'
    if (namespace !== 'skills') throw error('invalid-namespace', 'putTree supports the skills namespace.')
    const rootIdentity = args.rootIdentity || resolveRootIdentity(namespace)
    if (!rootIdentity || rootIdentity.namespace !== 'skills' || !rootIdentity.home) throw error('invalid-root-identity', 'Skills Trash requires a complete XFile root identity.')
    const sourceDir = normalizeFsPath(args.sourceDir)
    const originalPath = String(args.originalPath || '')
    if (!sourceDir || !originalPath || canonicalPath(sourceDir) === canonicalPath(rootIdentity.home)) throw error('invalid-trash-meta', 'Tree source and original path are required.')
    assertWithin(rootIdentity.home, sourceDir)
    const { files, dirs } = await collectTree(sourceDir)
    const id = newId()
    const trashDir = trashDirFor(namespace, id, rootIdentity)
    const payloadDir = joinPath(trashDir, 'payload')
    const meta = { version: 1, trashId: id, namespace, kind: 'tree', originalPath, name: String(args.name || path.basename(sourceDir)), deletedAt: now(), backend: 'xfile', rootIdentity, files, dirs, payloadDir }
    const opId = `op_${id}`
    const op = { opId, namespace, trashId: id, kind: 'tree', state: 'prepared', originalPath, rootIdentity, trashDir, payloadDir, files, dirs, startedAt: now(), updatedAt: now() }
    if (await dirExists(trashDir)) throw error('trash-id-collision', 'Trash destination already exists; no source tree was moved.')
    await createOp(op)
    try {
      await checkGuard(args.guard)
      await ensureDir(trashDir)
      await checkGuard(args.guard)
      await writeText(joinPath(trashDir, 'meta.json'), JSON.stringify(meta))
      await checkGuard(args.guard)
      await ensureDir(payloadDir)
      for (const rel of files) {
        const source = fullPath(sourceDir, rel)
        const target = fullPath(payloadDir, rel)
        await checkGuard(args.guard)
        await ensureDir(path.dirname(target))
        await checkGuard(args.guard)
        await moveFile(source, target)
      }
      for (const rel of files) {
        if (!(await fileExists(fullPath(payloadDir, rel))) || (await fileExists(fullPath(sourceDir, rel)))) throw error('trash-move-uncertain', `Tree file did not verify: ${rel}`)
      }
      for (const rel of dirs) {
        const source = fullPath(sourceDir, rel)
        if (await dirExists(source)) {
          await checkGuard(args.guard)
          await removeDirectory(source)
        }
      }
      if (await dirExists(sourceDir)) {
        await checkGuard(args.guard)
        await removeDirectory(sourceDir)
      }
      if (await dirExists(sourceDir)) throw error('trash-move-uncertain', 'Source tree still exists after moving its contents.')
      await setOpState(opId, 'committed')
      await deleteJournalOp(opId).catch(() => {})
      return { trashId: id }
    } catch (e) {
      await setOpState(opId, 'failed-unknown', { error: String((e && e.message) || e) }).catch(() => {})
      throw e
    }
  }

  async function restoreTree(trashId, options2) {
    const optionsArg = options2 || {}
    if (!TRASH_ID_RE.test(String(trashId || ''))) throw error('invalid-trash-id', 'Invalid Trash id.')
    await assertNoUncertainOps(optionsArg.guard)
    const current = resolveRootIdentity('skills')
    if (!current || !current.home) throw error('invalid-root-identity', 'Skills Trash requires a complete XFile root identity.')
    const trashDir = trashDirFor('skills', trashId, current)
    if (!(await dirExists(trashDir))) throw error('not-found', 'Trash tree not found or invalid.')
    const meta = await readMeta(trashDir)
    const identityShapeOk = meta && meta.rootIdentity && meta.rootIdentity.namespace === 'skills' && meta.rootIdentity.backend === 'xfile' && !!meta.rootIdentity.home
    const expectedPayloadDir = joinPath(trashDir, 'payload')
    if (!meta || meta.version !== 1 || meta.trashId !== trashId || meta.namespace !== 'skills' || meta.kind !== 'tree' ||
      !identityShapeOk || typeof meta.originalPath !== 'string' || !meta.originalPath || !Array.isArray(meta.files) || !Array.isArray(meta.dirs) ||
      canonicalPath(meta.payloadDir) !== canonicalPath(expectedPayloadDir) || !(await dirExists(expectedPayloadDir))) {
      throw error('not-found', 'Trash tree not found or invalid.')
    }
    for (const rel of [...meta.files, ...meta.dirs]) validateRel(rel)
    if (!rootMatches(meta.rootIdentity, current, 'skills')) throw error('trash-root-mismatch', 'Trash item belongs to a different XFile home.')
    const originalPath = path.isAbsolute(meta.originalPath) ? meta.originalPath : fullPath(current.home, meta.originalPath)
    assertWithin(current.home, originalPath)
    const targetRoot = originalPath
    if (await dirExists(targetRoot) || await fileExists(targetRoot)) throw error('restore-conflict', 'A file or folder already exists at the original path.')
    const opId = `restore_${trashId}_${now().toString(36)}`
    await createOp({ opId, namespace: 'skills', trashId, kind: 'tree', state: 'restoring', originalPath: meta.originalPath, rootIdentity: current, trashDir, payloadDir: meta.payloadDir, files: meta.files, dirs: meta.dirs, startedAt: now(), updatedAt: now() })
    try {
      await checkGuard(optionsArg.guard)
      await ensureDir(targetRoot)
      for (const rel of [...meta.dirs].sort((a, b) => a.split('/').length - b.split('/').length)) {
        const target = fullPath(targetRoot, rel)
        await checkGuard(optionsArg.guard)
        await ensureDir(target)
      }
      for (const rel of meta.files) {
        const source = fullPath(meta.payloadDir, rel)
        const target = fullPath(targetRoot, rel)
        await checkGuard(optionsArg.guard)
        await ensureDir(path.dirname(target))
        await checkGuard(optionsArg.guard)
        await moveFile(source, target)
      }
      for (const rel of meta.files) if (!(await fileExists(fullPath(targetRoot, rel)))) throw error('restore-verify-failed', `Restored tree file did not verify: ${rel}`)
      await setOpState(opId, 'restored')
      await cleanupDir(trashDir, optionsArg.guard)
      await deleteJournalOp(opId).catch(() => {})
      return { restored: meta.originalPath }
    } catch (e) {
      await setOpState(opId, 'restore-failed-unknown', { error: String((e && e.message) || e) }).catch(() => {})
      throw e
    }
  }

  return {
    putFile,
    list,
    restore,
    putTree,
    restoreTree,
    getUnknownOps,
    isNonCleanOp,
    pruneCleanOps,
    rootMatches,
    readJournal: async () => { await pruneCleanOps(); return withJournalLock(() => readJournalUnlocked()) }
  }
}

module.exports = { JOURNAL_KEY, isNonCleanOp, getJournalUnknownOps, rootMatches, createFileTrash }
