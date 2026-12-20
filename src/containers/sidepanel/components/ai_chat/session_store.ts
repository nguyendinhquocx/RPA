import Dexie from 'dexie'
import FileSaver from 'file-saver'
import Ext from '@/common/web_extension'
import path from '@/common/lib/path'
import { getXFile } from '@/services/xmodules/xfile'
import { getNativeFileSystemAPI } from '@/services/filesystem'
import { getStorageManager, StorageStrategyType } from '@/services/storage'
import { clearStoredConversation, readStoredCanonicalDetailed } from './chat_persist'

const SessionCore: any = require('./session_core')

const DB_NAME = 'rpa_ai_chat'
let storeInstance: any = null

class ChatSessionDb extends Dexie {
  session_meta: any
  session_payloads: any

  constructor () {
    super(DB_NAME)
    this.version(1).stores({
      session_meta: 'id, lastActiveAt',
      session_payloads: 'id'
    })
    this.session_meta = this.table('session_meta')
    this.session_payloads = this.table('session_payloads')
  }
}

let exportQueue: Promise<void> = Promise.resolve()
const withExportLock = async <T,>(fn: () => Promise<T>): Promise<T> => {
  const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : null
  if (locks && typeof locks.request === 'function') return locks.request('uivision:rpa:chat-export:v1', fn)
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const prior = exportQueue
  exportQueue = prior.catch(() => {}).then(() => gate)
  await prior.catch(() => {})
  try { return await fn() } finally { release() }
}

const canonicalPath = (value: string): string => {
  const normalized = path.normalize(value)
  return String(normalized).replace(/[\\/]+$/, '')
}

const saveExport = async ({ filename, content }: { filename: string; content: string }) => {
  const manager = getStorageManager()
  let rootDir = ''
  try { rootDir = getXFile().getCachedConfig().rootDir || '' } catch (error) { rootDir = '' }
  if (manager.getCurrentStrategyType() === StorageStrategyType.XFile && rootDir) {
    try {
      const root = canonicalPath(rootDir)
      const exportsDir = canonicalPath(path.join(root, 'exports'))
      const sep = /\\/.test(root) ? '\\' : '/'
      const rootPrefix = root.endsWith(sep) ? root : root + sep
      const targetDir = path.normalize(exportsDir)
      if (targetDir.toLowerCase().indexOf(rootPrefix.toLowerCase()) !== 0) throw new Error('export-path-outside-home')
      const fs = getNativeFileSystemAPI()
      return await withExportLock(async () => {
        if (!(await fs.directoryExists({ path: exportsDir }))) await fs.createDirectory({ path: exportsDir })
        for (let attempt = 0; attempt < 20; attempt++) {
          const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}${attempt ? `-${attempt}` : ''}`
          const extension = filename.endsWith('.json') ? '.json' : '.md'
          const candidateName = attempt === 0 ? filename : `${filename.slice(0, -extension.length)}-${suffix}${extension}`
          const target = path.join(exportsDir, candidateName)
          if (await fs.fileExists({ path: target })) continue
          const written = await fs.writeAllText({ path: target, content })
          if (written === false) throw new Error('export-write-failed')
          return { kind: 'file', path: target }
        }
        throw new Error('export-name-collision')
      })
    } catch (error) {
      // A native export failure falls back to a normal browser download; no
      // chat record is mutated or treated as failed merely because XFile is down.
    }
  }
  const blob = new Blob([content], { type: filename.endsWith('.json') ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8' })
  FileSaver.saveAs(blob, filename, true)
  return { kind: 'download', filename }
}

export const getSessionStore = (): any => {
  if (storeInstance) return storeInstance
  const db = new ChatSessionDb()
  const storage = (Ext as any).storage && (Ext as any).storage.local
  if (!storage) throw new Error('storage.local unavailable')
  const locks = typeof navigator !== 'undefined' ? (navigator as any).locks : null
  storeInstance = SessionCore.createSessionStore({
    db,
    storage,
    locks,
    readLegacy: readStoredCanonicalDetailed,
    clearLegacy: clearStoredConversation,
    saveExport
  })
  return storeInstance
}

export const loadState = () => getSessionStore().loadState()
export const saveState = (patch: any) => getSessionStore().saveState(patch)
export const getMeta = (id: string) => getSessionStore().getMeta(id)
export const getPayload = (id: string) => getSessionStore().getPayload(id)
export const getRecord = (id: string) => getSessionStore().getRecord(id)
export const putSession = (record: any) => getSessionStore().putSession(record)
export const updateMeta = (id: string, patch: any) => getSessionStore().updateMeta(id, patch)
export const clearPendingTurn = (id: string, expectedPendingId: string) => getSessionStore().clearPendingTurn(id, expectedPendingId)
export const allocateOrder = (id: string) => getSessionStore().allocateOrder(id)
export const writeCheckpoint = (checkpoint: any) => getSessionStore().writeCheckpoint(checkpoint)
export const saveSettled = (settled: any) => getSessionStore().saveSettled(settled)
export const deleteSession = (id: string) => getSessionStore().deleteSession(id)
export const listSessionsPage = (page: any) => getSessionStore().listSessionsPage(page)
export const migrateLegacyIfNeeded = () => getSessionStore().migrateLegacyIfNeeded()
export const exportSession = (id: string, format: 'md' | 'json') => getSessionStore().exportSession(id, format)
