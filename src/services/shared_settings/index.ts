// Shared settings files in the XModule home folder (OPEN-ISSUES 38).
//
// With the Desktop Automation module installed, two JSON files next to the
// macros are the source of truth for the machine-level settings — read by
// this extension AND by the desktop helper app (Ui.Vision for Desktop):
//   <home>/settings.json   the shareable subset (no secrets)
//   <home>/keys.json       API keys (kept apart so settings.json can travel)
// Browser storage stays the boot copy. Pull only non-destination settings;
// automatic disk writes are disabled without a verified native atomic/CAS
// primitive. Files that cannot be read or parsed remain untouched.
import { getXModule2API } from '@/services/xmodules2/native'
import { getXFile } from '@/services/xmodules/xfile'
import storage from '@/common/storage'
import { changeStorageMode } from '@/services/storage/fresh/runtime'

export const FREE_TIER_KEY = 'ui-vision-ai-free'
export const SETTINGS_FILE = 'settings.json'
export const KEYS_FILE = 'keys.json'

// the shareable subset of the extension config (extension key names = the
// file's key names; the desktop app reads the same names)
export const SHARED_SETTINGS_KEYS = [
  'storageMode', 'macroDir',
  'ocrEngine', 'ocrMode', 'ocrLanguage',
  'aiProvider', 'uivisionTier', 'anthropicModel', 'openRouterModel', 'localAIBaseURL', 'localAIModel', 'aiChatStyle',
  'mcpBridgeEnabled', 'mcpBridgePort',
  'desktopAppEnabled',
  'failsafeCorner', 'playDesktopAnimations'
]

// keys.json slot -> extension config key holding that secret
// (localAIAPIKey lives HERE, not in SHARED_SETTINGS_KEYS — a Bearer secret
// must never land in the shareable settings.json; Terra review 2026-12-04)
export const KEY_SLOTS: { [slot: string]: string } = {
  uivisionAi: 'uivisionProKey',
  openrouter: 'openRouterAPIKey',
  anthropic: 'anthropicAPIKey',
  localAI: 'localAIAPIKey',
  ocrSpace: 'ocrSpaceApiKey'
}

// "no key / free tier" — the placeholder shipped in keys.json counts as empty
export const isFreeTierKey = (k: any): boolean => {
  const s = String(k || '').trim()
  return s === '' || s.toLowerCase() === FREE_TIER_KEY
}

type Paths = {
  homeDir: string
  settingsPath: string
  keysPath: string
  settingsMtime: number | null
  keysMtime: number | null
}

const joinPath = (dir: string, file: string): string => {
  const sep = dir.indexOf('\\') >= 0 && dir.indexOf('/') < 0 ? '\\' : '/'
  return dir.replace(/[\\/]+$/, '') + sep + file
}

// Host ≥ 2.1.0 answers get_settings_paths (with mtimes); older hosts only
// give us the home folder the extension chose itself.
export const getPaths = async (): Promise<Paths | null> => {
  const api = getXModule2API()
  try {
    const p: any = await api.invoke('get_settings_paths', {})
    if (p && p.settingsPath) {
      return {
        homeDir: p.homeDir, settingsPath: p.settingsPath, keysPath: p.keysPath,
        settingsMtime: typeof p.settingsMtime === 'number' ? p.settingsMtime : null,
        keysMtime: typeof p.keysMtime === 'number' ? p.keysMtime : null
      }
    }
  } catch (e) { /* older host */ }
  const rootDir = (getXFile().getCachedConfig() || {}).rootDir
  if (!rootDir) return null
  return { homeDir: rootDir, settingsPath: joinPath(rootDir, SETTINGS_FILE), keysPath: joinPath(rootDir, KEYS_FILE), settingsMtime: null, keysMtime: null }
}

type ReadTextResult = { kind: 'found', text: string } | { kind: 'absent' } | { kind: 'error' }

const readText = async (path: string): Promise<ReadTextResult> => {
  const api = getXModule2API()
  try {
    const exists: any = await api.invoke('file_exists', { path })
    if (exists && typeof exists === 'object' && (exists.error || (exists.errorCode !== undefined && exists.errorCode !== 0))) return { kind: 'error' }
    if (exists === false || (exists && exists.exists === false)) return { kind: 'absent' }
    if (exists !== true && !(exists && exists.exists === true)) return { kind: 'error' }
    const r: any = await api.invoke('read_all_text', { path })
    if (r && typeof r === 'object' && (r.error || (r.errorCode !== undefined && r.errorCode !== 0))) return { kind: 'error' }
    const text = typeof r === 'string' ? r : (r && typeof r.content === 'string' ? r.content : null)
    return text === null ? { kind: 'error' } : { kind: 'found', text }
  } catch (e) {
    return { kind: 'error' }
  }
}

const parse = (text: string | null, what: string): { obj: any | null, error?: string } => {
  if (text === null) return { obj: null }
  try {
    const v = JSON.parse(text.replace(/^﻿/, ''))
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { obj: null, error: `${what} is not a JSON object — left untouched` }
    return { obj: v }
  } catch (e: any) {
    return { obj: null, error: `${what} has invalid JSON (${e.message}) — left untouched, fix it and save again` }
  }
}

const stable = (o: any): string => JSON.stringify(o, Object.keys(o).sort())

export type SyncResult = {
  direction: 'pulled' | 'pushed' | 'seeded' | 'none'
  changed: string[]
  errors: string[]
  paths: Paths | null
  skipped?: string[]
}

// Boot-time reconciliation. `updateConfig` receives the keys to change in
// config (called at most once). Returns what happened, for the Settings tab.
// Conflict policy (local-wins after a recorded baseline): the first
// successful pull records {fileHash, fileMtimes, configHash}. Later
// automatic pulls apply the files only while the local config is exactly
// the post-pull baseline — if the user edited settings locally since,
// the pull is skipped instead of letting a stale file overwrite the edit
// after a restart (push is disabled, so no new timestamp proves recency).
// An explicit user Sync (Desktop App tab button) applies the file again
// and routes any destination change through the journal transaction.
const SHARED_BASE_KEY = 'rpa_shared_settings_base_v1'
const HASH_EXCLUDED_KEYS = new Set(['storageMode', 'macroDir', 'storageReloadNonce', 'sharedSettingsWrittenAt'])

const canonical = (value: any): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) || 'null'
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}'
}

const hashString = (text: string): string => {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0
  return h.toString(36) + ':' + text.length
}

const hashConfig = (cfg: any): string => {
  const picked: any = {}
  for (const key of Object.keys(cfg || {})) {
    if (!HASH_EXCLUDED_KEYS.has(key)) picked[key] = cfg[key]
  }
  return hashString(canonical(picked))
}

export const pullSharedSettings = async (config: any, updateConfig: (patch: any) => void, options: { explicit?: boolean } = {}): Promise<SyncResult> => {
  const errors: string[] = []
  const paths = await getPaths()
  if (!paths) return { direction: 'none', changed: [], errors: ['no home folder yet'], paths: null }
  const explicit = !!(options && options.explicit)

  const sText = await readText(paths.settingsPath)
  const kText = await readText(paths.keysPath)
  const s = parse(sText.kind === 'found' ? sText.text : null, SETTINGS_FILE)
  const k = parse(kText.kind === 'found' ? kText.text : null, KEYS_FILE)
  if (sText.kind === 'error') errors.push(`${SETTINGS_FILE}: read failed`)
  if (kText.kind === 'error') errors.push(`${KEYS_FILE}: read failed`)
  if (s.error) errors.push(s.error)
  if (k.error) errors.push(k.error)
  if (sText.kind === 'absent' || kText.kind === 'absent') errors.push('Shared file writes disabled: native atomic/CAS capability unavailable')

  const latestRaw: any = await storage.get('config').catch(() => null)
  const latest: any = latestRaw && typeof latestRaw === 'object' && !Array.isArray(latestRaw) ? latestRaw : (config || {})
  const hasLocalConfig = !!latestRaw && typeof latestRaw === 'object' && Object.keys(latestRaw).length > 0
  const base: any = await storage.get(SHARED_BASE_KEY).catch(() => null)
  const localHash = hashConfig(latest)
  const conflict = !!base && typeof base === 'object' && typeof base.configHash === 'string' && base.configHash !== localHash
  const skipped: string[] = []

  // Destination keys: automatic pull never applies them. Explicit Sync
  // validates through the destination journal; a rejection skips only
  // the destination and still applies the remaining keys.
  if (s.obj && (s.obj.storageMode !== undefined || s.obj.macroDir !== undefined)) {
    if (!explicit) {
      if (s.obj.storageMode !== undefined) skipped.push('storageMode')
      if (s.obj.macroDir !== undefined) skipped.push('macroDir')
    } else {
      try {
        const mode = s.obj.storageMode === 'xfile' || s.obj.storageMode === 'browser'
          ? s.obj.storageMode
          : latest.storageMode || 'browser'
        const xfileCfg: any = await storage.get('xfile').catch(() => null)
        const rootDir = xfileCfg && typeof xfileCfg.rootDir === 'string' ? xfileCfg.rootDir : undefined
        await changeStorageMode(mode, {
          macroDir: typeof s.obj.macroDir === 'string' ? s.obj.macroDir : undefined,
          rootDir: mode === 'xfile' ? rootDir : undefined,
          source: 'explicit-sync'
        })
      } catch (e: any) {
        errors.push(`destination sync rejected: ${e && e.message ? e.message : e}`)
        if (s.obj.storageMode !== undefined) skipped.push('storageMode')
        if (s.obj.macroDir !== undefined) skipped.push('macroDir')
      }
    }
  }

  if (conflict && !explicit) {
    errors.push('Local settings changed since the last shared sync — pull skipped to avoid overwriting local edits')
    return { direction: 'none', changed: [], errors, paths, skipped }
  }

  const writtenAt: number = Number(latest.sharedSettingsWrittenAt || 0)
  const fileNewer = (mtime: number | null, baseMtime: any): boolean => {
    if (explicit) return true
    if (base) return mtime !== null && mtime > Number(baseMtime || 0) + 1500
    if (mtime === null) return !hasLocalConfig
    return mtime > writtenAt + 1500
  }
  const patch: any = {}
  const changed: string[] = []

  if (s.obj && fileNewer(paths.settingsMtime, base && base.settingsMtime)) {
    for (const key of SHARED_SETTINGS_KEYS) {
      if (s.obj[key] === undefined || stable({ v: s.obj[key] }) === stable({ v: latest[key] })) continue
      // Destination is handled above (skipped or journal-applied).
      if (key === 'storageMode' || key === 'macroDir') continue
      patch[key] = s.obj[key]; changed.push(key)
    }
  }
  if (k.obj && fileNewer(paths.keysMtime, base && base.keysMtime)) {
    for (const slot of Object.keys(KEY_SLOTS)) {
      if (k.obj[slot] === undefined) continue
      const raw = String(k.obj[slot] || '').trim()
      const val = slot === 'uivisionAi' && isFreeTierKey(raw) ? '' : raw
      const cfgKey = KEY_SLOTS[slot]
      if (val !== String(latest[cfgKey] || '').trim()) { patch[cfgKey] = val; changed.push(cfgKey) }
    }
    if (patch.uivisionProKey !== undefined) patch.uivisionTier = patch.uivisionProKey ? 'pro' : 'free'
  }
  if (changed.length) updateConfig(patch)

  if (s.obj || k.obj) {
    const fileHash = hashString(((sText.kind === 'found' ? sText.text : '') + '\u0000' + (kText.kind === 'found' ? kText.text : '')))
    await storage.set(SHARED_BASE_KEY, {
      fileHash,
      settingsMtime: paths.settingsMtime,
      keysMtime: paths.keysMtime,
      configHash: hashConfig({ ...latest, ...patch }),
      appliedAt: Date.now()
    }).catch(() => {})
  }
  if (changed.length) return { direction: 'pulled', changed, errors, paths, skipped }
  return { direction: 'none', changed, errors, paths, skipped }
}

// Native host lacks verified atomic compare-and-swap. Never seed or push
// shared files, including on legacy profiles, until that capability exists.
export const pushSharedSettings = async (_config: any): Promise<SyncResult> => ({
  direction: 'none', changed: [], errors: ['Shared file writes disabled: native atomic/CAS capability unavailable'], paths: null
})

// Keep the caller API but do not schedule any native filesystem writes.
export const scheduleSharedSettingsPush = (_config: any, _markWritten?: (ts: number) => void): void => {}
