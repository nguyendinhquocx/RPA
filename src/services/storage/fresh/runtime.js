import Ext from '@/common/web_extension'
import path from '@/common/lib/path'
import { NativeMessagingHost } from '../../native_host'
import { XMODULE2_HOST_NAME } from '../../xmodules2/native'
import { resolveMacroDirectory } from '../macro_path'
import { inspectFilesystem, inspectIndexedDB } from './evidence-collector'
import { createFreshGate } from './gate'
import { createConfigStore } from './config-store'
import { createDestinationTx } from './destination-tx'
import { createBrowserEscape } from './browser-escape'
import { createNativeGateway } from './native-gateway'

export const TX_KEY = 'rpa_storage_tx_v1'
export const OPS_KEY = 'rpa_storage_native_ops_v1'
export const QUARANTINE_KEY = 'rpa_xfile_quarantine_v1'
export const AUTHORITY_KEY = 'rpa_storage_authority_v1'
export const TICKET_KEY = 'rpa_install_ticket_v1'

const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined

export const freshStorage = {
  async get (key) {
    const obj = await Ext.storage.local.get(key)
    return obj ? obj[key] : undefined
  },
  async set (key, value) {
    await Ext.storage.local.set({ [key]: value })
    return true
  },
  async remove (key) {
    await Ext.storage.local.remove(key)
    return true
  },
  async getAll () {
    return Ext.storage.local.get(null)
  }
}

// --- raw native host adapter (bypasses the ordinary FS gateway; used only
// for fresh/manual probes and the Home pointer transaction) -----------------
let rawHost = null
let rawReady = null

function getRawHost () {
  if (!rawHost) {
    rawHost = new NativeMessagingHost(XMODULE2_HOST_NAME)
    rawReady = rawHost.connectAsync()
    rawReady.catch(() => {})
  }
  return rawHost
}

async function rawInvoke (method, params) {
  const host = getRawHost()
  await rawReady
  return host.invokeAsync(method, params)
}

function unwrapContent (res) {
  if (res && typeof res === 'object' && 'content' in res) {
    if (res.errorCode !== undefined && res.errorCode !== 0) throw new Error('native host error ' + res.errorCode)
    return res.content
  }
  return res
}

export const freshHost = {
  async directoryExists (p) { return rawInvoke('directory_exists', { path: p }) },
  async fileExists (p) { return rawInvoke('file_exists', { path: p }) },
  async createDirectory (p) { return rawInvoke('create_directory', { path: p }) },
  async removeDirectory (p) { return rawInvoke('remove_directory', { path: p }) },
  async deleteFile (p) { return rawInvoke('delete_file', { path: p }) },
  async writeAllText (p, content) { return rawInvoke('write_all_text', { path: p, content }) },
  async readAllText (p) { return unwrapContent(await rawInvoke('read_all_text', { path: p })) },
  async list (p) {
    const res = await rawInvoke('get_file_system_entries', { path: p, extensions: [] })
    const entries = res && res.entries !== undefined ? res.entries : res
    if (!Array.isArray(entries)) throw new Error('native list failed')
    return entries
  },
  async getSpecialFolderPath (folder) { return rawInvoke('get_special_folder_path', { folder }) },
  async getVersion () { return rawInvoke('get_version', undefined) },
  async setHomeDir (p) {
    try {
      await rawReady
    } catch (e) {
      e.beforeSend = true
      throw e
    }
    const res = await rawInvoke('set_home_dir', { path: p })
    return res === false ? false : true
  },
  async getHomeDir () {
    const res = await rawInvoke('get_settings_paths', {})
    return res && res.homeDir ? res.homeDir : undefined
  }
}

function joinPath (a, b) { return path.join(a, b) }

function pathPrefixes (p) {
  const str = String(p || '')
  const drive = str.match(/^[A-Za-z]:[\\/]/)?.[0] || (str.startsWith('/') ? '/' : '')
  const rest = str.slice(drive.length)
  const parts = rest.split(/[\\/]+/).filter(Boolean)
  const out = []
  let cur = drive
  for (const part of parts) {
    cur = cur ? (cur.endsWith('/') || cur.endsWith('\\') ? cur + part : cur + path.sep + part) : part
    out.push(cur)
  }
  return out.length ? out : [str]
}

// Owner's repo checkout doubles as the preferred XFile home on THIS
// machine (repo at D:\pcloud\workspace\code\extension\RPA, macros in its
// `macro` subfolder, matching the Settings > XModules2 project layout).
// Public-repo safety: the candidate is used ONLY when it already exists
// on the machine (checked per decision below); foreign machines without
// that path fall through to the historical <Desktop>/uivision default
// and nothing is created at the candidate path.
export const PREFERRED_HOME_CANDIDATE = 'D:\\pcloud\\workspace\\code\\extension\\RPA'

function normalizeHomePath (p) {
  return String(p || '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()
}

async function preferredHomeIfExists () {
  try {
    return await freshHost.directoryExists(PREFERRED_HOME_CANDIDATE) === true
      ? { rootDir: PREFERRED_HOME_CANDIDATE, macroDir: joinPath(PREFERRED_HOME_CANDIDATE, 'macro') }
      : null
  } catch (_) {
    return null
  }
}

const destinationTx = createDestinationTx({
  locks,
  storage: freshStorage,
  host: freshHost,
  joinPath,
  pathPrefixes,
  resolveMacroDirectory,
  getDefaultRoot: async () => {
    const preferred = await preferredHomeIfExists()
    if (preferred) return preferred.rootDir
    const desktop = await freshHost.getSpecialFolderPath(1)
    if (typeof desktop !== 'string' || !desktop) throw new Error('desktop folder unavailable')
    return joinPath(desktop, 'uivision')
  },
  getDefaultMacroDir: async (rootDir) => {
    return normalizeHomePath(rootDir) === normalizeHomePath(PREFERRED_HOME_CANDIDATE)
      ? joinPath(PREFERRED_HOME_CANDIDATE, 'macro')
      : undefined
  }
})

export const nativeGateway = createNativeGateway({ locks, storage: freshStorage })

// --- gate singleton ----------------------------------------------------------
let gatePromise = null
let gateStatus = { status: 'wait', reason: 'unresolved' }
let gateContext = null
let watching = false

function setGateStatus (status) {
  gateStatus = status
  return status
}

async function inspectBrowserFilesystem () {
  try {
    const requestFileSystem = self.requestFileSystem || self.webkitRequestFileSystem
    if (!requestFileSystem) return 'unknown'
    const root = await new Promise((resolve, reject) => {
      requestFileSystem.call(self, self.TEMPORARY || 0, 1024 * 1024, resolve, reject)
    })
    return inspectFilesystem(root && root.root)
  } catch (_) {
    return 'unknown'
  }
}

async function collectEvidence () {
  let sync = null
  try {
    sync = await Ext.storage.sync.get(null)
  } catch (_) {
    sync = null
  }
  let manifest = {}
  try { manifest = Ext.runtime.getManifest() } catch (_) {}
  return {
    browser: Ext.isFirefox() ? 'firefox' : 'chrome',
    production: process.env.NODE_ENV === 'production',
    extensionId: Ext.runtime.id,
    version: manifest.version,
    ticket: await freshStorage.get(TICKET_KEY),
    local: await freshStorage.getAll(),
    sync,
    browserFiles: await inspectBrowserFilesystem(),
    indexedDb: await inspectIndexedDB(typeof self !== 'undefined' ? self.indexedDB : undefined)
  }
}

const gateApi = createFreshGate({
  locks,
  storage: freshStorage,
  collectEvidence,
  getDesktopRoot: async () => {
    const preferred = await preferredHomeIfExists()
    if (preferred) return preferred
    const desktop = await freshHost.getSpecialFolderPath(1)
    if (typeof desktop !== 'string' || !desktop) throw new Error('desktop folder unavailable')
    return joinPath(desktop, 'uivision')
  },
  validateTarget: (rootDir, macroDir, guard) => destinationTx.validateTarget(rootDir, macroDir, guard),
  onStatus: setGateStatus,
  waitForTicket: async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs
    let wakeSent = false
    while (Date.now() < deadline) {
      try {
        if (await freshStorage.get(TICKET_KEY) !== undefined) return true
      } catch (_) { return false }
      if (!wakeSent) {
        // Wake the service worker: at the exact install moment it may not
        // have evaluated yet, and onInstalled delivery waits for that.
        // A message with no claiming listener is harmless.
        wakeSent = true
        try { await Ext.runtime.sendMessage({ type: 'RPA_GATE_WAIT' }) } catch (_) {}
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return false
  }
})

export function getGateStatus () { return gateStatus }

export function resolveStorageGate (context) {
  const ctx = context || (typeof document !== 'undefined' ? 'document' : 'background')
  if (gatePromise && gateContext === ctx) return gatePromise
  gateContext = ctx
  gatePromise = gateApi.resolveGate({ context: ctx }).catch(e => setGateStatus({
    status: 'blocked',
    reason: e && e.message ? e.message : 'gate-failed',
    actions: []
  }))
  return gatePromise
}

export function refreshStorageGate (context) {
  gatePromise = null
  return resolveStorageGate(context)
}

export function watchGateChanges (onReady) {
  if (watching || !Ext.storage || !Ext.storage.onChanged) return
  watching = true
  const keys = new Set([TX_KEY, OPS_KEY, QUARANTINE_KEY, AUTHORITY_KEY, TICKET_KEY])
  Ext.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes) return
    const changedKeys = Object.keys(changes)
    if (!changedKeys.some(k => keys.has(k))) return
    // Marker-only churn from ordinary native writes must not flip a ready
    // gate back to wait (every gateway write sets/clears OPS_KEY).
    if (gateStatus.status === 'ready' && changedKeys.every(k => k === OPS_KEY)) return
    setGateStatus({ status: 'wait', reason: 'gate-changed' })
    refreshStorageGate().then(result => {
      if (result && result.status === 'ready' && typeof onReady === 'function') onReady(result)
    }).catch(() => {})
  })
}

// --- config store ------------------------------------------------------------
async function checkGateForConfig () {
  if (gateStatus.status === 'blocked') return 'blocked'
  if (gateStatus.status !== 'ready') return 'wait'
  try {
    if (await freshStorage.get(TX_KEY) !== undefined) return 'wait'
    const authority = await freshStorage.get(AUTHORITY_KEY)
    if (authority && authority.state === 'probing') return 'wait'
  } catch (_) {
    return 'blocked'
  }
  return 'ready'
}

const configStore = createConfigStore({ locks, storage: freshStorage, checkGate: checkGateForConfig })

export function patchConfig (patch, options) {
  return configStore.patchConfig(patch, options)
}

export function patchConfigKey (key, patch, options) {
  return configStore.patchKey(key, patch, options)
}

// --- destination transactions ------------------------------------------------
export async function changeStorageMode (to, options = {}) {
  const result = await destinationTx.changeMode({ to, ...options, source: options.source || 'user' })
  refreshStorageGate().catch(() => {})
  return result
}

export async function saveXFileHome (rootDir, macroDir) {
  const result = await destinationTx.saveHome({ rootDir, macroDir, setHomeDir: p => freshHost.setHomeDir(p) })
  refreshStorageGate().catch(() => {})
  return result
}

export async function validateMacroTarget (rootDir, macroDir) {
  return destinationTx.validateTarget(rootDir, macroDir)
}

const browserEscape = createBrowserEscape({
  locks,
  storage: freshStorage,
  // The installed host exposes no verified drain/fence capability yet:
  // quarantine clearing stays fail-closed until that proof exists.
  drainProof: async () => false,
  queryHome: () => freshHost.getHomeDir()
})

export async function escapeToBrowser () {
  const result = await browserEscape.escape()
  refreshStorageGate().catch(() => {})
  return result
}

export async function clearXFileQuarantine () {
  const result = await browserEscape.clearQuarantine()
  refreshStorageGate().catch(() => {})
  return result
}
