import Ext from '@/common/web_extension'
import path from '@/common/lib/path'
import { getNativeFileSystemAPI } from '@/services/filesystem'
import { getStorageManager, StorageStrategyType } from '@/services/storage'
import { getXFile } from '@/services/xmodules/xfile'
import { createFileTrash } from '@/services/storage/trash/file_trash'
import { joinWithinRoot } from './macro_path_guard'
import log from '@/common/log'
import {
  AGENTS_BACKUP_KEEP,
  AGENTS_READ_MAX_BYTES,
  AGENTS_WRITE_CAP_BYTES,
  CATALOG_MAX_SKILLS,
  DESCRIPTION_MAX_CHARS,
  SKILL_ASSET_READ_CAP_BYTES,
  SKILL_FILE_CAP_BYTES,
  applyContextUpdate,
  buildAgentsBlock,
  buildSkillsCatalogBlock,
  formatSkillFile,
  parseSkillFrontmatter,
  validateSkillAssetPath,
  validateSlug
} from './prompt_context'

export const DEFAULT_AGENTS_MD_TEMPLATE = `# AGENTS.md — RPA sidebar agent

Đây là standing rules do owner và agent cùng cập nhật dần.

## Vai trò
Agent vận hành RPA trong sidebar (đọc/viết/chạy macro JS uiv.*, dùng skill khi có). Trả lời ngắn gọn bằng tiếng Việt, nêu đã làm gì, kết quả và bước tiếp theo; lỗi thì nêu lỗi thật và cách sửa.

## Quy tắc làm việc
- Trước khi sửa macro có sẵn: kiểm tra thư viện bằng list_macro_files khi cần, đọc bằng read_macro_file để lấy revision, rồi sửa bằng update_macro_file với đúng expectedRevision. Macro đang mở trong editor thì dùng get_macro/set_macro/run_macro.
- Dọn script nháp hoặc phiên bản cũ do mày tạo bằng delete_macro_file khi xong (vào Trash), trừ khi user bảo giữ. Không xoá macro có sẵn của user khi chưa được yêu cầu.
- Lưu script vào folder con chỉ định bên trong thư mục macro (ví dụ AI Generated/...), không ghi ra ngoài.
- Nếu skill khớp, gọi read_skill trước khi đoán. Tạo/sửa/xoá skill bằng write_skill/delete_skill khi user yêu cầu hoặc đã chốt quy trình tái dùng.
- Ghi rule/bài học mới vào file này chỉ khi user yêu cầu/chốt; giữ mục ngắn gọn và không ghi secret/key.
- Nếu turn bị ngắt giữa chừng, không coi là đã xong; kiểm tra lại trạng thái file/macro trước khi làm tiếp.
`

const CONTEXT_LOCK = 'uivision:rpa:agent-context:v1'
const SCAN_TOTAL_BYTES = 2 * 1024 * 1024
let fallbackLockTail: Promise<any> = Promise.resolve()
let singleton: AgentContextService | null = null
let backupSeq = 0

export type HomeSnapshot = { available: true; mode: 'XFile'; home: string; homeKey: string } | { available: false; mode: string; reason: string; home?: string; homeKey?: string }
export type AgentContextResult = { exists: boolean; content: string; revision: string | null; size: number }

function makeError(code: string, message?: string): Error & { code: string } {
  const err: any = new Error(message || code)
  err.code = code
  return err
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(String(text)).length
}

function canonicalHome(value: string): string {
  const raw = String(value || '')
  // Only Windows paths are case-insensitive: /home/me/RPA and /home/me/rpa
  // are different directories on a case-sensitive filesystem and must not
  // share a homeKey (drafts, catalog cache, snapshot asserts). Windows UNC
  // arrives as \\server\share or //server/share — forward-slash // is only
  // UNC on a Windows platform (POSIX // is just /), so gate it on platform.
  let platformWindows: boolean | null = null
  try {
    const plat = (typeof navigator !== 'undefined' && (navigator as any).platform) || (typeof process !== 'undefined' ? (process as any).platform : '')
    if (plat) platformWindows = /^win(32|64|dows)?$/i.test(String(plat))
  } catch (e) { /* fall through to syntax guess */ }
  const isWindows = /^[A-Za-z]:/.test(raw) || raw.startsWith('\\\\') || (raw.startsWith('//') && (platformWindows ?? true))
  const normalized = raw.replace(/[\\/]+/g, '\\').replace(/\\$/, '')
  return isWindows ? normalized.toLowerCase() : normalized
}

function unwrapText(response: any, code: string, label: string): string {
  if (response && typeof response === 'object' && typeof response.errorCode === 'number' && response.errorCode !== 0) {
    throw makeError(code, `${label} (native error ${response.errorCode}).`)
  }
  const value = response && typeof response === 'object' && Object.prototype.hasOwnProperty.call(response, 'content') ? response.content : response
  if (typeof value !== 'string') throw makeError(code, `${label} (native filesystem returned no text).`)
  return value
}

function pathEntryName(value: any): string {
  if (typeof value === 'string') return path.basename(value.replace(/[\\/]+$/, ''))
  if (value && typeof value.name === 'string') return value.name
  if (value && typeof value.path === 'string') return path.basename(value.path.replace(/[\\/]+$/, ''))
  return ''
}

function withContextLock<T>(fn: () => Promise<T>, locks?: any): Promise<T> {
  const activeLocks = locks === undefined ? (typeof navigator !== 'undefined' ? (navigator as any).locks : null) : locks
  if (activeLocks && typeof activeLocks.request === 'function') {
    return activeLocks.request(CONTEXT_LOCK, { mode: 'exclusive' }, fn)
  }
  const next = fallbackLockTail.then(fn, fn)
  fallbackLockTail = next.catch(() => undefined)
  return next
}

export function createAgentContextService(deps: any = {}): AgentContextService {
  const manager = deps.manager || getStorageManager()
  const getFileSystem = deps.getFileSystem || (() => getNativeFileSystemAPI())
  const getHome = deps.getHome || (() => String((getXFile().getCachedConfig() as any).rootDir || ''))
  const getMode = deps.getMode || (() => manager.getCurrentStrategyType())
  let fsInstance: any = deps.fs || null
  const nativeFs = () => fsInstance || (fsInstance = getFileSystem())
  // Keep XFile host connection lazy: rendering the AGENTS row in Browser
  // storage must not start a native filesystem connection.
  const fs: any = deps.fs || new Proxy({}, { get: (_target, key) => {
    const value = nativeFs()[key as any]
    return typeof value === 'function' ? value.bind(nativeFs()) : value
  } })
  const storage = deps.storage || (Ext as any).storage.local
  const pathApi = deps.path || path
  const lockApi = deps.locks
  const listeners = new Set<(event: any) => void>()
  let skillsDirty = true
  let catalogCache: { homeKey: string; text: string } | null = null

  const getHomeSnapshot = (): HomeSnapshot => {
    let mode: any
    try { mode = getMode() } catch (e) { mode = 'unknown' }
    const modeName = mode === StorageStrategyType.XFile || mode === 'xfile' ? 'XFile' : mode === StorageStrategyType.Browser || mode === 'browser' ? 'Browser' : String(mode || 'Unavailable')
    if (modeName !== 'XFile') return { available: false, mode: modeName, reason: 'agents-md-requires-xfile' }
    let home = ''
    try { home = String(getHome() || '') } catch (e) { home = '' }
    if (!home || (typeof pathApi.isAbsolute === 'function' && !pathApi.isAbsolute(home))) {
      return { available: false, mode: 'XFile', reason: 'agents-md-requires-xfile' }
    }
    const homeKey = canonicalHome(home)
    return { available: true, mode: 'XFile', home, homeKey }
  }

  const assertSnapshot = (expected: HomeSnapshot): void => {
    if (!expected.available) throw makeError(expected.reason || 'agents-md-requires-xfile', 'AGENTS.md and skills require XFile storage.')
    const current = getHomeSnapshot()
    if (!current.available || current.homeKey !== expected.homeKey || current.mode !== expected.mode) {
      throw makeError('home-changed', 'XFile home changed during the operation; no further files were modified.')
    }
  }

  const resolveInHome = (snapshot: Extract<HomeSnapshot, { available: true }>, relative: string): string => {
    // Lexical containment only. The native host exposes no realpath/no-follow metadata.
    const separator = pathApi.sep || (snapshot.home.includes('\\') ? '\\' : '/')
    return joinWithinRoot(snapshot.home, relative, separator)
  }

  const sha256Hex = async (text: string): Promise<string> => {
    if (typeof crypto === 'undefined' || !crypto.subtle) throw makeError('crypto-unavailable', 'crypto.subtle is unavailable; SHA-256 revision cannot be computed.')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(digest)).map(value => value.toString(16).padStart(2, '0')).join('')
  }

  const readAgentFor = async (snapshot: Extract<HomeSnapshot, { available: true }>): Promise<AgentContextResult> => {
    const target = resolveInHome(snapshot, 'AGENTS.md')
    if (!(await fs.fileExists({ path: target }))) return { exists: false, content: '', revision: null, size: 0 }
    const info = await fs.getFileSystemEntryInfo({ path: target })
    const size = Number(info && info.length) || 0
    if (size > AGENTS_READ_MAX_BYTES) throw makeError('agents-md-too-large-to-load', `AGENTS.md is ${size} bytes; maximum readable size is ${AGENTS_READ_MAX_BYTES} bytes.`)
    const content = unwrapText(await fs.readAllTextCompat({ path: target }), 'agents-md-read-failed', 'Could not read AGENTS.md.')
    const actualSize = utf8Length(content)
    if (actualSize > AGENTS_READ_MAX_BYTES) throw makeError('agents-md-too-large-to-load', `AGENTS.md is ${actualSize} bytes; maximum readable size is ${AGENTS_READ_MAX_BYTES} bytes.`)
    return { exists: true, content, revision: await sha256Hex(content), size: actualSize }
  }

  const emit = (event: any) => {
    for (const listener of Array.from(listeners)) {
      try { listener(event) } catch (e) { /* observers cannot break a durable write */ }
    }
  }

  const writeAt = async (snapshot: Extract<HomeSnapshot, { available: true }>, target: string, content: string): Promise<void> => {
    assertSnapshot(snapshot)
    const result = await fs.writeAllText({ path: target, content })
    if (result === false) throw makeError('native-operation-failed', 'Native filesystem returned false while writing text.')
  }

  const ensureDirAt = async (snapshot: Extract<HomeSnapshot, { available: true }>, target: string): Promise<void> => {
    assertSnapshot(snapshot)
    const result = await fs.ensureDir({ path: target })
    if (result === false) throw makeError('native-operation-failed', `Could not create directory ${target}.`)
  }

  const keepLatestBackups = async (snapshot: Extract<HomeSnapshot, { available: true }>, dir: string): Promise<void> => {
    try {
      const response = await fs.getEntries({ path: dir, extensions: [], brief: false })
      if (!response || (typeof response.errorCode === 'number' && response.errorCode !== 0)) return
      const entries = (response.entries || []).filter((entry: any) => entry && !entry.isDirectory && /^AGENTS\.\d+-\d+\.bak$/.test(String(entry.name || ''))).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)))
      for (const entry of entries.slice(0, Math.max(0, entries.length - AGENTS_BACKUP_KEEP))) {
        assertSnapshot(snapshot)
        await fs.deleteFile({ path: pathApi.join(dir, entry.name) })
      }
    } catch (e: any) {
      if (e && e.code === 'home-changed') throw e
      // Retention is best effort, as is backup creation; do not block the owner's save.
    }
  }

  const backupText = async (snapshot: Extract<HomeSnapshot, { available: true }>, kind: 'context' | 'skills', slug: string | null, content: string, backupRel?: string): Promise<void> => {
    // With backupRel (raw skill-file writes) backups keep their file identity:
    // mirrored subdir + `<stamp>-<basename>.bak`, retention scoped per file.
    const relativeDir = kind === 'context'
      ? '.rpa-trash/context'
      : backupRel
        ? `.rpa-trash/skills-backup/${slug}${pathApi.dirname(backupRel) !== '.' ? `/${pathApi.dirname(backupRel)}` : ''}`
        : `.rpa-trash/skills-backup/${slug}`
    const dir = resolveInHome(snapshot, relativeDir)
    try {
      await ensureDirAt(snapshot, dir)
      const stamp = `${Date.now()}-${++backupSeq}`
      const name = kind === 'context' ? `AGENTS.${stamp}.bak` : backupRel ? `${stamp}-${pathApi.basename(backupRel)}.bak` : `${stamp}.md`
      await writeAt(snapshot, pathApi.join(dir, name), content)
      if (kind === 'context') await keepLatestBackups(snapshot, dir)
      else {
        const response = await fs.getEntries({ path: dir, extensions: [], brief: false })
        const nameRe = backupRel ? /^\d+-\d+-.+\.bak$/ : /^\d+-\d+\.md$/
        const backupBase = backupRel ? pathApi.basename(backupRel) : null
        // Exact basename capture after `<stamp>-<seq>-`: endsWith would let
        // `foo-a.js` backups be pruned by `a.js` writes (suffix collision).
        const entries = (response && response.entries || []).filter((entry: any) => entry && !entry.isDirectory && nameRe.test(String(entry.name || '')) && (!backupRel || (String(entry.name || '').match(/^\d+-\d+-(.+)\.bak$/) || [])[1] === backupBase)).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)))
        for (const entry of entries.slice(0, Math.max(0, entries.length - AGENTS_BACKUP_KEEP))) {
          assertSnapshot(snapshot)
          await fs.deleteFile({ path: pathApi.join(dir, entry.name) })
        }
      }
    } catch (e: any) {
      if (e && e.code === 'home-changed') throw e
      log.warn('Agent context backup failed; continuing with the requested write.', e)
    }
  }

  const writeAgentFor = async (snapshot: Extract<HomeSnapshot, { available: true }>, content: string, expectedRevision: string | null): Promise<AgentContextResult> => {
    if (typeof content !== 'string') throw makeError('invalid-content', 'AGENTS.md content must be a string.')
    if (utf8Length(content) > AGENTS_WRITE_CAP_BYTES) throw makeError('agents-md-too-large', `AGENTS.md writes are limited to ${AGENTS_WRITE_CAP_BYTES} bytes.`)
    const current = await readAgentFor(snapshot)
    if (current.revision !== expectedRevision) throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — call read_agent_context then retry.`)
    const target = resolveInHome(snapshot, 'AGENTS.md')
    if (current.exists) await backupText(snapshot, 'context', null, current.content)
    await writeAt(snapshot, target, content)
    const written = await readAgentFor(snapshot)
    if (!written.exists || written.content !== content) throw makeError('agents-md-write-verification-failed', 'AGENTS.md read-back did not match the requested content.')
    emit({ type: 'agents', homeKey: snapshot.homeKey, revision: written.revision })
    return written
  }

  const listSkillsFor = async (snapshot: Extract<HomeSnapshot, { available: true }>): Promise<{ skills: any[]; skipped: number }> => {
    const root = resolveInHome(snapshot, 'skills')
    if (!(await fs.directoryExists({ path: root }))) return { skills: [], skipped: 0 }
    // List via getFileSystemEntries (the API the macro tree uses daily);
    // getDirectories' native return shape was never verified against the
    // real host and yielded an empty catalog in Brave UAT.
    const listing = await fs.getFileSystemEntries({ path: root })
    const rawNames = listing && Array.isArray(listing.entries) ? listing.entries : []
    const names = rawNames.map(pathEntryName).filter(Boolean).sort()
    const uniqueNames = Array.from(new Set(names))
    let skipped = 0
    const skills: any[] = []
    let totalBytes = 0
    // The catalog cap counts VALID skills only: filter junk names first so
    // hidden/invalid directories ahead of a real skill cannot crowd it out.
    for (const slug of uniqueNames) {
      if (slug.startsWith('.') || (() => { try { validateSlug(slug); return false } catch (e) { return true } })()) { skipped++; continue }
      if (skills.length >= CATALOG_MAX_SKILLS) { skipped++; continue }
      const skillPath = resolveInHome(snapshot, `skills/${slug}/SKILL.md`)
      try {
        if (!(await fs.fileExists({ path: skillPath }))) { skipped++; continue }
        const info = await fs.getFileSystemEntryInfo({ path: skillPath })
        const size = Number(info && info.length)
        if (!Number.isFinite(size) || size < 0 || size > SKILL_ASSET_READ_CAP_BYTES || totalBytes + size > SCAN_TOTAL_BYTES) { skipped++; continue }
        totalBytes += size
        const raw = unwrapText(await fs.readAllTextCompat({ path: skillPath }), 'skill-read-failed', 'Could not read skill metadata.')
        const parsed = parseSkillFrontmatter(raw)
        const description = String(parsed.description || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DESCRIPTION_MAX_CHARS) || '(no description)'
        skills.push({ slug, description })
      } catch (e) { skipped++ }
    }
    return { skills, skipped }
  }

  const getTrash = () => createFileTrash({
    storage,
    fs,
    path: pathApi,
    join: pathApi.join.bind(pathApi),
    sep: pathApi.sep,
    resolveRootIdentity: (namespace: string) => {
      const current = getHomeSnapshot()
      return current.available ? { namespace, backend: 'xfile', home: current.home } : null
    }
  })

  const service: AgentContextService = {
    getHomeSnapshot,
    resolveInHome,
    async ensureAgentContextSeed() {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) return { available: false, reason: snapshot.reason }
      return withContextLock(async () => {
        assertSnapshot(snapshot)
        const target = resolveInHome(snapshot, 'AGENTS.md')
        if (await fs.fileExists({ path: target })) return readAgentFor(snapshot)
        assertSnapshot(snapshot)
        const result = await fs.writeAllText({ path: target, content: DEFAULT_AGENTS_MD_TEMPLATE })
        if (result === false) throw makeError('native-operation-failed', 'Could not seed AGENTS.md.')
        const written = await readAgentFor(snapshot)
        if (!written.exists || written.content !== DEFAULT_AGENTS_MD_TEMPLATE) throw makeError('agents-md-write-verification-failed', 'Seeded AGENTS.md did not verify.')
        emit({ type: 'agents', homeKey: snapshot.homeKey, revision: written.revision })
        return written
      }, lockApi)
    },
    async readAgentContext() {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'AGENTS.md requires XFile (Hard Drive) storage.')
      return readAgentFor(snapshot)
    },
    async writeAgentContext(content: string, options: { expectedRevision: string | null }) {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'AGENTS.md requires XFile (Hard Drive) storage.')
      if (!options || !Object.prototype.hasOwnProperty.call(options, 'expectedRevision')) {
        const current = await readAgentFor(snapshot)
        throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — call read_agent_context then retry.`)
      }
      return withContextLock(() => {
        assertSnapshot(snapshot)
        return writeAgentFor(snapshot, content, options.expectedRevision)
      }, lockApi)
    },
    async updateAgentContext(input: any) {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'AGENTS.md requires XFile (Hard Drive) storage.')
      if (!input || !Object.prototype.hasOwnProperty.call(input, 'expectedRevision')) {
        const current = await readAgentFor(snapshot)
        throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — call read_agent_context then retry.`)
      }
      return withContextLock(async () => {
        assertSnapshot(snapshot)
        const current = await readAgentFor(snapshot)
        if (current.revision !== input.expectedRevision) throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — call read_agent_context then retry.`)
        const content = applyContextUpdate(current.content, input)
        return writeAgentFor(snapshot, content, input.expectedRevision)
      }, lockApi)
    },
    async readSkill(name: string, relativePath?: string) {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'Skills require XFile (Hard Drive) storage.')
      const slug = validateSlug(name)
      const rel = validateSkillAssetPath(relativePath || 'SKILL.md')
      const target = resolveInHome(snapshot, `skills/${slug}/${rel}`)
      if (!(await fs.fileExists({ path: target }))) throw makeError(rel === 'SKILL.md' ? 'skill-not-found' : 'asset-not-found', `Skill asset not found: ${slug}/${rel}`)
      const info = await fs.getFileSystemEntryInfo({ path: target })
      const size = Number(info && info.length)
      if (!Number.isFinite(size) || size < 0) throw makeError('skill-asset-size-unknown', 'Could not determine skill asset size safely.')
      if (size > SKILL_ASSET_READ_CAP_BYTES) throw makeError('skill-asset-too-large', `Skill asset is ${size} bytes; maximum readable size is ${SKILL_ASSET_READ_CAP_BYTES} bytes.`)
      const content = unwrapText(await fs.readAllTextCompat({ path: target }), 'skill-read-failed', 'Could not read skill asset.')
      const actualSize = utf8Length(content)
      if (actualSize > SKILL_ASSET_READ_CAP_BYTES) throw makeError('skill-asset-too-large', `Skill asset grew to ${actualSize} bytes while reading; content was discarded.`)
      return { name: slug, path: `${slug}/${rel}`, revision: await sha256Hex(content), content, size: actualSize }
    },
    async listSkillTree() {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) return { available: false, skills: [] as any[], partial: false, errors: 0 }
      const root = resolveInHome(snapshot, 'skills')
      if (!(await fs.directoryExists({ path: root }))) return { available: true, skills: [] as any[], partial: false, errors: 0 }
      const listing = await fs.getFileSystemEntries({ path: root })
      const names = (listing && Array.isArray(listing.entries) ? listing.entries : []).map(pathEntryName).filter(Boolean).sort()
      const skills: any[] = []
      let attempted = 0
      // Bounded scan: shared stat budget + per-directory entry cap so a
      // pathological skills folder cannot stall the Files tab; anything cut
      // short surfaces as partial=true instead of silently vanishing.
      let statBudget = 600
      let partial = false
      let errors = 0
      const statEntry = async (p: string) => {
        if (statBudget-- <= 0) { partial = true; return null }
        try { return await fs.getFileSystemEntryInfo({ path: p }) } catch (e) { errors++; return null }
      }
      for (const slug of names) {
        if (slug.startsWith('.')) continue
        try { validateSlug(slug) } catch (e) { continue }
        if (skills.length >= CATALOG_MAX_SKILLS || attempted++ >= 200) { partial = true; break }
        const files: string[] = []
        const addFile = (rel: string) => { try { validateSkillAssetPath(rel); files.push(rel) } catch (e) { /* unsupported extension */ } }
        try {
          const dirPath = resolveInHome(snapshot, `skills/${slug}`)
          const dirInfo = await statEntry(dirPath)
          if (!dirInfo || !dirInfo.isDirectory) continue
          const collect = async (dir: string, prefix: string) => {
            const inner = await fs.getFileSystemEntries({ path: dir })
            const innerNames = (inner && Array.isArray(inner.entries) ? inner.entries : []).map(pathEntryName).filter(Boolean).sort()
            if (innerNames.length > 200) partial = true
            for (const name of innerNames.slice(0, 200)) {
              const info = await statEntry(resolveInHome(snapshot, `skills/${slug}/${prefix}${name}`))
              if (info && !info.isDirectory) addFile(`${prefix}${name}`)
            }
          }
          await collect(dirPath, '')
          const assetsPath = resolveInHome(snapshot, `skills/${slug}/assets`)
          if (await fs.directoryExists({ path: assetsPath })) await collect(assetsPath, 'assets/')
        } catch (e) { errors++ }
        files.sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)))
        if (files.length) skills.push({ slug, files })
      }
      return { available: true, skills, partial, errors }
    },
    async writeSkillFile(name: string, relativePath: string, content: string, expectedRevision: string | null, expectedHomeKey?: string | null) {
      try {
        const snapshot = getHomeSnapshot()
        if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'Skills require XFile (Hard Drive) storage.')
        // Fail closed when the caller captured a different home (e.g. a
        // queued UI save whose home switched while it waited): never let
        // content captured under home A land under home B.
        if (expectedHomeKey != null && snapshot.homeKey !== expectedHomeKey) throw makeError('home-changed', 'XFile home changed before the write started; nothing was written.')
        if (typeof content !== 'string') throw makeError('invalid-content', 'Skill file content must be a string.')
        if (utf8Length(content) > SKILL_FILE_CAP_BYTES) throw makeError('skill-too-large', `Skill file writes are limited to ${SKILL_FILE_CAP_BYTES} bytes.`)
        const slug = validateSlug(name)
        const rel = validateSkillAssetPath(relativePath)
        return await withContextLock(async () => {
          assertSnapshot(snapshot)
          const target = resolveInHome(snapshot, `skills/${slug}/${rel}`)
          let current: any = { exists: false, revision: null, content: '' }
          if (await fs.fileExists({ path: target })) {
            const info = await fs.getFileSystemEntryInfo({ path: target })
            const existingSize = Number(info && info.length)
            if (!Number.isFinite(existingSize) || existingSize < 0) throw makeError('skill-asset-size-unknown', 'Could not determine existing skill file size safely.')
            if (existingSize > SKILL_ASSET_READ_CAP_BYTES) throw makeError('skill-asset-too-large', 'Existing skill file is too large to revision-check safely.')
            const existing = unwrapText(await fs.readAllTextCompat({ path: target }), 'skill-read-failed', 'Could not read existing skill file.')
            current = { exists: true, content: existing, revision: await sha256Hex(existing) }
          }
          if (current.revision !== expectedRevision) throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — reload the file then retry.`)
          if (current.exists) await backupText(snapshot, 'skills', slug, current.content, rel)
          await ensureDirAt(snapshot, pathApi.dirname(target))
          await writeAt(snapshot, target, content)
          const actual = unwrapText(await fs.readAllTextCompat({ path: target }), 'skill-read-failed', 'Could not verify written skill file.')
          if (actual !== content) throw makeError('skill-write-verification-failed', 'Skill file read-back did not match the requested content.')
          skillsDirty = true
          emit({ type: 'skills', homeKey: snapshot.homeKey })
          return { name: slug, path: `${slug}/${rel}`, revision: await sha256Hex(actual) }
        }, lockApi)
      } finally {
        skillsDirty = true
      }
    },
    async writeSkill(input: any) {
      try {
        const snapshot = getHomeSnapshot()
        if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'Skills require XFile (Hard Drive) storage.')
        if (!input || !Object.prototype.hasOwnProperty.call(input, 'expectedRevision')) throw makeError('revision-required', 'expectedRevision is required; pass null when creating a skill.')
        const slug = validateSlug(input.name)
        const description = String(input.description || '').replace(/\x00/g, '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
        if (typeof input.content !== 'string') throw makeError('invalid-content', 'Skill content must be a string.')
        if (!description || description.length > 200) throw makeError('invalid-skill-description', 'description must be one non-empty line of at most 200 characters.')
        const body = String(input.content == null ? '' : input.content)
        const full = formatSkillFile({ slug, description, body })
        if (utf8Length(full) > SKILL_FILE_CAP_BYTES) throw makeError('skill-too-large', `SKILL.md writes are limited to ${SKILL_FILE_CAP_BYTES} bytes.`)
        return await withContextLock(async () => {
          assertSnapshot(snapshot)
          const target = resolveInHome(snapshot, `skills/${slug}/SKILL.md`)
          let current: any = { exists: false, revision: null, content: '' }
          if (await fs.fileExists({ path: target })) {
            const info = await fs.getFileSystemEntryInfo({ path: target })
            const existingSize = Number(info && info.length)
            if (!Number.isFinite(existingSize) || existingSize < 0) throw makeError('skill-asset-size-unknown', 'Could not determine existing SKILL.md size safely.')
            if (existingSize > SKILL_ASSET_READ_CAP_BYTES) throw makeError('skill-asset-too-large', 'Existing SKILL.md is too large to revision-check safely.')
            current = { exists: true, ...(await (async () => {
              const content = unwrapText(await fs.readAllTextCompat({ path: target }), 'skill-read-failed', 'Could not read existing SKILL.md.')
              return { content, revision: await sha256Hex(content) }
            })()) }
          }
          if (current.revision !== input.expectedRevision) throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — call read_skill then retry.`)
          if (current.exists) await backupText(snapshot, 'skills', slug, current.content)
          const dir = resolveInHome(snapshot, `skills/${slug}`)
          await ensureDirAt(snapshot, dir)
          await writeAt(snapshot, target, full)
          const actual = unwrapText(await fs.readAllTextCompat({ path: target }), 'skill-read-failed', 'Could not verify written SKILL.md.')
          if (actual !== full) throw makeError('skill-write-verification-failed', 'SKILL.md read-back did not match the requested content.')
          const revision = await sha256Hex(actual)
          skillsDirty = true
          emit({ type: 'skills', homeKey: snapshot.homeKey })
          return { name: slug, revision, path: `skills/${slug}/SKILL.md` }
        }, lockApi)
      } finally {
        // Refresh even if a native write became uncertain or failed after mutation began.
        skillsDirty = true
      }
    },
    async deleteSkill(input: any) {
      try {
        const snapshot = getHomeSnapshot()
        if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'Skills require XFile (Hard Drive) storage.')
        const slug = validateSlug(input && input.name)
        if (!input || typeof input.expectedRevision !== 'string') throw makeError('revision-required', 'expectedRevision is required to delete a skill.')
        return await withContextLock(async () => {
          assertSnapshot(snapshot)
          const skillDir = resolveInHome(snapshot, `skills/${slug}`)
          const target = resolveInHome(snapshot, `skills/${slug}/SKILL.md`)
          if (!(await fs.fileExists({ path: target }))) throw makeError('skill-not-found', `Skill not found: ${slug}`)
          const current = await service.readSkill(slug)
          if (current.revision !== input.expectedRevision) throw makeError('stale-revision', `stale-revision (current: ${current.revision}) — call read_skill then retry.`)
          const trash = getTrash()
          const result = await trash.putTree({
            namespace: 'skills',
            sourceDir: skillDir,
            originalPath: `skills/${slug}`,
            name: slug,
            rootIdentity: { namespace: 'skills', backend: 'xfile', home: snapshot.home },
            guard: () => assertSnapshot(snapshot)
          })
          return { deleted: slug, trashId: result.trashId }
        }, lockApi)
      } finally {
        skillsDirty = true
        emit({ type: 'skills', homeKey: getHomeSnapshot().homeKey || null })
      }
    },
    async restoreSkill(trashId: string) {
      try {
        const snapshot = getHomeSnapshot()
        if (!snapshot.available) throw makeError('agents-md-requires-xfile', 'Skills require XFile (Hard Drive) storage.')
        return await withContextLock(async () => {
          assertSnapshot(snapshot)
          const result = await getTrash().restoreTree(trashId, { guard: () => assertSnapshot(snapshot) })
          const restored = String(result && result.restored || '')
          const name = restored.split('/').pop() || ''
          return { restored, name }
        }, lockApi)
      } finally {
        skillsDirty = true
        emit({ type: 'skills', homeKey: getHomeSnapshot().homeKey || null })
      }
    },
    markSkillsDirty() { skillsDirty = true },
    onAgentContextChanged(listener: (event: any) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async refreshPromptSnapshot(options: { forceSkills?: boolean } = {}) {
      const snapshot = getHomeSnapshot()
      if (!snapshot.available) {
        return {
          agentsBlock: '', skillsBlock: '', homeKey: snapshot.homeKey || '',
          workspaceLine: buildWorkspaceLine(snapshot), errors: { agents: snapshot.reason, skills: snapshot.reason }
        }
      }
      let agentsBlock = ''
      let skillsBlock = ''
      const errors: any = {}
      try {
        const context = await service.ensureAgentContextSeed()
        assertSnapshot(snapshot)
        agentsBlock = buildAgentsBlock(context)
      } catch (e: any) { errors.agents = e && (e.code || e.message) || 'agents-read-failed' }
      try {
        if (options.forceSkills || skillsDirty || !catalogCache || catalogCache.homeKey !== snapshot.homeKey) {
          const scanned = await listSkillsFor(snapshot)
          assertSnapshot(snapshot)
          catalogCache = { homeKey: snapshot.homeKey, text: buildSkillsCatalogBlock(scanned.skills) }
          skillsDirty = false
        }
        skillsBlock = catalogCache && catalogCache.homeKey === snapshot.homeKey ? catalogCache.text : ''
      } catch (e: any) {
        errors.skills = e && (e.code || e.message) || 'skills-scan-failed'
        catalogCache = { homeKey: snapshot.homeKey, text: '' }
        skillsDirty = false
      }
      return { agentsBlock, skillsBlock, homeKey: snapshot.homeKey, workspaceLine: buildWorkspaceLine(snapshot), errors }
    }
  }
  return service
}

export function buildWorkspaceLine(snapshot: HomeSnapshot): string {
  const mode = snapshot.mode === 'XFile' ? 'XFile' : snapshot.mode === 'Browser' ? 'Browser' : snapshot.mode
  const available = !!snapshot.available
  return `WORKSPACE: storage mode = ${mode}; macro files = ${mode === 'Browser' ? 'browser storage (not disk files)' : 'real files under the workspace macro folder'}; AGENTS.md = ${available ? 'available' : 'unavailable (needs XFile/hard-drive storage)'}; skills = ${available ? 'available' : 'unavailable'}.`
}

export type AgentContextService = {
  getHomeSnapshot: () => HomeSnapshot
  resolveInHome: (snapshot: Extract<HomeSnapshot, { available: true }>, relative: string) => string
  ensureAgentContextSeed: () => Promise<any>
  readAgentContext: () => Promise<AgentContextResult>
  writeAgentContext: (content: string, options: { expectedRevision: string | null }) => Promise<AgentContextResult>
  updateAgentContext: (input: any) => Promise<AgentContextResult>
  readSkill: (name: string, relativePath?: string) => Promise<any>
  listSkillTree: () => Promise<any>
  writeSkillFile: (name: string, relativePath: string, content: string, expectedRevision: string | null, expectedHomeKey?: string | null) => Promise<any>
  writeSkill: (input: any) => Promise<any>
  deleteSkill: (input: any) => Promise<any>
  restoreSkill: (trashId: string) => Promise<any>
  markSkillsDirty: () => void
  onAgentContextChanged: (listener: (event: any) => void) => () => boolean
  refreshPromptSnapshot: (options?: { forceSkills?: boolean }) => Promise<any>
}

export function getAgentContextService(): AgentContextService {
  if (!singleton) singleton = createAgentContextService()
  return singleton
}
