'use strict'

const SESSION_STATE_KEY = 'ai_chat_sessions_state_v1'
const SESSION_LOCK = 'uivision:rpa:chat-sessions:v1'
const EMPTY_ID = 's_legacy'
let exportCounter = 0

const deriveTitle = text => {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  if (!value) return 'Phiên mới'
  const chars = Array.from(value)
  return chars.length <= 64 ? value : chars.slice(0, 63).join('').trimEnd() + '…'
}

const validateTitle = title => {
  if (typeof title !== 'string') throw new Error('invalid-title')
  const value = title.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!value || value.length > 120) throw new Error('invalid-title')
  return value
}

const randomHex = random => {
  const value = Math.floor(Math.max(0, Math.min(0.9999999999999999, Number(random()) || 0)) * 0x100000000)
  return value.toString(16).padStart(8, '0')
}

const makeSessionId = ({ now = Date.now, random = Math.random } = {}) => `s_${Number(now()).toString(36)}_${randomHex(random)}`
const makePendingId = ({ now = Date.now, random = Math.random } = {}) => `p_${Number(now()).toString(36)}_${randomHex(random)}`

const reserveTransition = (owner, kind) => {
  if (!owner || owner.sessionTransitionReserved) return false
  owner.sessionTransitionReserved = kind
  return true
}

const releaseTransition = (owner, kind) => {
  if (!owner || owner.sessionTransitionReserved !== kind) return false
  owner.sessionTransitionReserved = null
  return true
}

const dismissPendingTurnIfCurrent = async ({ owner, store, id, pendingId, onError }) => {
  const isCurrent = () => owner.activeSessionId === id && owner.activeMeta &&
    owner.activeMeta.pendingTurn && owner.activeMeta.pendingTurn.pendingId === pendingId
  try {
    const result = await store.clearPendingTurn(id, pendingId)
    if (!isCurrent()) return false
    if (!result || !result.ok) {
      if (typeof onError === 'function') onError()
      return false
    }
    owner.activeMeta = result.meta
    owner.setState({ activeMeta: result.meta, restoredPending: false })
    return true
  } catch (error) {
    if (isCurrent() && typeof onError === 'function') onError(error)
    return false
  }
}

const sortMetaByLastActive = list => (Array.isArray(list) ? list.slice() : []).sort((a, b) => {
  const active = Number(b && b.lastActiveAt || 0) - Number(a && a.lastActiveAt || 0)
  return active || Number(b && b.updatedAt || 0) - Number(a && a.updatedAt || 0)
})

const pickNextActiveId = (metas, excludeId) => {
  const next = sortMetaByLastActive(metas).find(meta => meta && meta.id !== excludeId)
  return next ? next.id : null
}

const resolveActiveSessionId = (state, metas) => {
  const hasActiveSessionId = !!(state && state.hasActiveSessionId)
  const activeId = state && typeof state.activeSessionId === 'string' ? state.activeSessionId : null
  if (activeId && (Array.isArray(metas) ? metas : []).some(meta => meta && meta.id === activeId)) return activeId
  if (hasActiveSessionId && activeId === null) return null
  return pickNextActiveId(metas, activeId)
}

const capAttachmentsSerialize = attachments => (Array.isArray(attachments) ? attachments : [])
  .filter(a => a && a.status === 'ready')
  .map(a => ({
    kind: a.kind,
    name: a.name,
    size: a.size,
    ...(a.dataUrl ? { dataUrl: a.dataUrl } : {}),
    ...(a.width != null ? { width: a.width } : {}),
    ...(a.height != null ? { height: a.height } : {}),
    ...(typeof a.content === 'string' ? { content: a.content } : {})
  }))

const toInterrupted = (meta, now = Date.now) => {
  if (!meta || typeof meta !== 'object') return meta
  if (meta.status !== 'running' && !meta.pendingTurn) return meta
  if (meta.status === 'interrupted') return meta
  return { ...meta, status: 'interrupted', updatedAt: Number(now()) }
}

const shouldMigrate = (state, legacyCanonical) => !!(
  state && state.legacyMigrated === false && legacyCanonical && legacyCanonical.version === 3 &&
  ((Array.isArray(legacyCanonical.uiItems) && legacyCanonical.uiItems.length > 0) ||
   (Array.isArray(legacyCanonical.serviceMessages) && legacyCanonical.serviceMessages.length > 0))
)

const buildLegacyMeta = ({ legacy, now = Date.now }) => {
  const createdAt = Number(now())
  const firstUser = legacy && Array.isArray(legacy.uiItems)
    ? legacy.uiItems.find(item => item && (item.sender === 'You' || item.sender === 'user') && typeof item.message === 'string')
    : null
  const messageCount = legacy && Array.isArray(legacy.uiItems) ? legacy.uiItems.length : 0
  return {
    id: EMPTY_ID,
    schemaVersion: 1,
    title: firstUser ? deriveTitle(firstUser.message) : 'Phiên trước',
    createdAt,
    updatedAt: createdAt,
    lastActiveAt: createdAt,
    providerKey: String(legacy && legacy.savedProviderKey || ''),
    originProviderKey: String(legacy && legacy.savedProviderKey || ''),
    status: 'idle',
    messageCount,
    orderCounter: 0,
    lastPayloadOrder: 0
  }
}

const iso = value => {
  const date = new Date(Number(value) || 0)
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString()
}

const buildExportMarkdown = (meta, payload) => {
  const safeMeta = meta || {}
  const safePayload = payload || {}
  const title = String(safeMeta.title || 'Phiên chat')
  const rows = Array.isArray(safePayload.uiItems) ? safePayload.uiItems : []
  const lines = [
    `# ${title}`,
    '',
    `- Session: ${safeMeta.id || ''}`,
    `- Tạo: ${iso(safeMeta.createdAt)}`,
    `- Cập nhật: ${iso(safeMeta.updatedAt)}`,
    `- Provider lúc tạo: ${safeMeta.originProviderKey || ''}`,
    `- Provider bản lưu: ${safeMeta.providerKey || safePayload.savedProviderKey || ''}`,
    '',
    '---',
    ''
  ]
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue
    const sender = item.sender === 'You' ? 'You' : item.sender === 'AI' ? 'AI' : item.sender === 'Error' ? 'Error' : 'Action'
    lines.push(`## ${sender}`, '', String(item.message || ''), '')
    const attachments = Array.isArray(item.attachments) ? item.attachments : []
    for (const attachment of attachments) {
      if (!attachment) continue
      const kind = attachment.kind === 'image' ? 'image' : 'file'
      lines.push(`- [${kind}] ${String(attachment.name || 'file')}`)
      if (kind === 'file' && typeof attachment.content === 'string') {
        const content = attachment.content.slice(0, 4096)
        lines.push('', '```text', content, '```')
      }
    }
    if (attachments.length) lines.push('')
  }
  return lines.join('\n').trimEnd() + '\n'
}

const slugify = value => {
  const slug = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
  return slug || 'session'
}

const buildExportFilename = (meta, kind, now = Date.now, options = {}) => {
  const date = new Date(Number(now()))
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const suffix = String(options.suffix || `${Number(now())}-${randomHex(options.random || Math.random).slice(0, 4)}-${++exportCounter}`)
    .replace(/[^a-zA-Z0-9-]/g, '-')
  const ext = kind === 'json' ? 'json' : 'md'
  return `chat-${stamp}-${suffix}-${slugify(meta && meta.title)}.${ext}`
}

const createSessionStore = ({ db, storage, locks, readLegacy, clearLegacy, saveExport, now = Date.now, random = Math.random, logger = console } = {}) => {
  if (!db || !db.session_meta || !db.session_payloads) throw new Error('session-db-required')
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') throw new Error('session-state-storage-required')

  let lockTail = Promise.resolve()
  const withSessionLock = fn => {
    if (locks && typeof locks.request === 'function') return locks.request(SESSION_LOCK, fn)
    const run = lockTail.then(fn)
    lockTail = run.catch(() => {})
    return run
  }
  const transaction = fn => db.transaction('rw', db.session_meta, db.session_payloads, fn)
  const readStateLocked = async () => {
    const stored = await storage.get(SESSION_STATE_KEY)
    const value = stored && typeof stored === 'object' && Object.prototype.hasOwnProperty.call(stored, SESSION_STATE_KEY)
      ? stored[SESSION_STATE_KEY]
      : stored
    const hasActiveSessionId = !!(value && Object.prototype.hasOwnProperty.call(value, 'activeSessionId'))
    return {
      version: 1,
      activeSessionId: hasActiveSessionId && typeof value.activeSessionId === 'string' ? value.activeSessionId : null,
      hasActiveSessionId,
      legacyMigrated: !!(value && value.legacyMigrated)
    }
  }
  const writeStateLocked = async patch => {
    const current = await readStateLocked()
    const next = { version: 1, legacyMigrated: current.legacyMigrated }
    if (current.hasActiveSessionId) next.activeSessionId = current.activeSessionId
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'activeSessionId')) {
      next.activeSessionId = typeof patch.activeSessionId === 'string' ? patch.activeSessionId : null
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'legacyMigrated')) next.legacyMigrated = !!patch.legacyMigrated
    await storage.set({ [SESSION_STATE_KEY]: next })
    return { ...next, hasActiveSessionId: Object.prototype.hasOwnProperty.call(next, 'activeSessionId') }
  }

  const getMeta = id => db.session_meta.get(id)
  const getPayload = id => db.session_payloads.get(id)
  const getRecord = async id => {
    if (!id) return null
    const [meta, payload] = await Promise.all([getMeta(id), getPayload(id)])
    return meta ? { meta, payload: payload ? payload.payload : null } : null
  }

  return {
    withSessionLock,
    loadState: () => withSessionLock(readStateLocked),
    saveState: patch => withSessionLock(() => writeStateLocked(patch || {})),
    getMeta,
    getPayload,
    getRecord,
    putSession: ({ meta, payload }) => transaction(async () => {
      const base = {
        schemaVersion: 1,
        createdAt: Number(now()),
        updatedAt: Number(now()),
        lastActiveAt: Number(now()),
        providerKey: String(payload && payload.savedProviderKey || ''),
        originProviderKey: String(payload && payload.savedProviderKey || ''),
        status: 'idle',
        messageCount: Array.isArray(payload && payload.uiItems) ? payload.uiItems.length : 0,
        orderCounter: 0,
        lastPayloadOrder: 0
      }
      const nextMeta = { ...base, ...(meta || {}), schemaVersion: 1, orderCounter: 0, lastPayloadOrder: 0 }
      if (!nextMeta.id) throw new Error('session-id-required')
      await db.session_meta.put(nextMeta)
      await db.session_payloads.put({ id: nextMeta.id, schemaVersion: 1, payload })
      return nextMeta
    }),
    updateMeta: (id, patch) => transaction(async () => {
      const meta = await db.session_meta.get(id)
      if (!meta) return null
      const next = { ...meta, ...(patch || {}), id, schemaVersion: 1, originProviderKey: meta.originProviderKey }
      await db.session_meta.put(next)
      return next
    }),
    clearPendingTurn: (id, expectedPendingId) => transaction(async () => {
      const meta = await db.session_meta.get(id)
      if (!meta) return { ok: false, reason: 'deleted' }
      if (!expectedPendingId || !meta.pendingTurn || meta.pendingTurn.pendingId !== expectedPendingId) {
        return { ok: false, reason: 'pending-mismatch' }
      }
      const { pendingTurn, ...rest } = meta
      const next = { ...rest, status: 'idle', updatedAt: Number(now()) }
      await db.session_meta.put(next)
      return { ok: true, meta: next }
    }),
    allocateOrder: id => transaction(async () => {
      const meta = await db.session_meta.get(id)
      if (!meta) return { ok: false, reason: 'deleted' }
      const order = Math.max(0, Number(meta.orderCounter) || 0) + 1
      await db.session_meta.put({ ...meta, orderCounter: order })
      return { ok: true, order }
    }),
    writeCheckpoint: ({ id, pendingTurn }) => transaction(async () => {
      const meta = await db.session_meta.get(id)
      if (!meta) return { ok: false, reason: 'deleted' }
      const order = Math.max(0, Number(meta.orderCounter) || 0) + 1
      await db.session_meta.put({ ...meta, orderCounter: order, pendingTurn, status: 'running', updatedAt: Number(now()) })
      return { ok: true, order }
    }),
    saveSettled: ({ id, payload, metaPatch, pendingId, order }) => transaction(async () => {
      const meta = await db.session_meta.get(id)
      if (!meta) return { ok: false, reason: 'deleted', payloadApplied: false }
      const settledOrder = Number(order)
      const payloadApplied = Number.isFinite(settledOrder) && settledOrder >= (Number(meta.lastPayloadOrder) || 0)
      let next = meta
      if (payloadApplied) {
        await db.session_payloads.put({ id, schemaVersion: 1, payload })
        next = { ...next, ...(metaPatch || {}), originProviderKey: meta.originProviderKey, lastPayloadOrder: settledOrder }
      }
      if (pendingId && meta.pendingTurn && meta.pendingTurn.pendingId === pendingId) {
        const { pendingTurn, ...rest } = next
        next = { ...rest, status: 'idle' }
      }
      if (next !== meta) await db.session_meta.put(next)
      return { ok: true, payloadApplied }
    }),
    deleteSession: id => transaction(async () => {
      const meta = await db.session_meta.get(id)
      await db.session_meta.delete(id)
      await db.session_payloads.delete(id)
      return !!meta
    }),
    listSessionsPage: async ({ offset = 0, limit = 50 } = {}) => {
      const all = await db.session_meta.toArray()
      const sorted = sortMetaByLastActive(all)
      const start = Math.max(0, Number(offset) || 0)
      const count = Math.max(1, Number(limit) || 50)
      const items = sorted.slice(start, start + count)
      return { items, offset: start, nextOffset: start + items.length, hasMore: start + items.length < sorted.length }
    },
    migrateLegacyIfNeeded: () => withSessionLock(async () => {
      let state = await readStateLocked()
      if (state.legacyMigrated) {
        if (typeof clearLegacy === 'function') await Promise.resolve(clearLegacy()).catch(() => {})
        return state
      }
      if (typeof readLegacy !== 'function') return state
      let result
      try {
        result = await readLegacy()
      } catch (error) {
        if (logger && typeof logger.warn === 'function') logger.warn('AI chat legacy migration read failed', error)
        return state
      }
      if (!result || result.status !== 'ok') {
        if (result && result.status === 'error' && logger && typeof logger.warn === 'function') logger.warn('AI chat legacy migration read failed', result.error)
        return state
      }
      const legacy = result.value
      if (shouldMigrate(state, legacy)) {
        await transaction(async () => {
          const existingMeta = await db.session_meta.get(EMPTY_ID)
          const existingPayload = await db.session_payloads.get(EMPTY_ID)
          if (!existingMeta) await db.session_meta.put(buildLegacyMeta({ legacy, now }))
          if (!existingPayload) await db.session_payloads.put({ id: EMPTY_ID, schemaVersion: 1, payload: legacy })
        })
        // Verify durable pair before advancing the migration marker. A crash
        // before this marker safely retries the idempotent write above.
        const [meta, payload] = await Promise.all([db.session_meta.get(EMPTY_ID), db.session_payloads.get(EMPTY_ID)])
        if (!meta || !payload) throw new Error('legacy-migration-incomplete')
        state = await writeStateLocked({ legacyMigrated: true, activeSessionId: state.hasActiveSessionId ? state.activeSessionId : (state.activeSessionId || EMPTY_ID) })
        if (typeof clearLegacy === 'function') await Promise.resolve(clearLegacy()).catch(() => {})
        return state
      }
      return writeStateLocked({ legacyMigrated: true })
    }),
    exportSession: async (id, format) => {
      if (format !== 'md' && format !== 'json') throw new Error('invalid-export-format')
      const record = await getRecord(id)
      if (!record || !record.payload) throw new Error('session-not-found')
      const filename = buildExportFilename(record.meta, format, now, { random })
      const content = format === 'md'
        ? buildExportMarkdown(record.meta, record.payload)
        : JSON.stringify({ version: 1, session: record.meta, payload: record.payload }, null, 2) + '\n'
      if (typeof saveExport !== 'function') throw new Error('session-export-unavailable')
      return saveExport({ id, format, filename, content, record })
    }
  }
}

module.exports = {
  SESSION_STATE_KEY,
  SESSION_LOCK,
  EMPTY_ID,
  deriveTitle,
  validateTitle,
  makeSessionId,
  makePendingId,
  reserveTransition,
  releaseTransition,
  dismissPendingTurnIfCurrent,
  sortMetaByLastActive,
  pickNextActiveId,
  resolveActiveSessionId,
  capAttachmentsSerialize,
  toInterrupted,
  shouldMigrate,
  buildLegacyMeta,
  buildExportMarkdown,
  buildExportFilename,
  createSessionStore
}
