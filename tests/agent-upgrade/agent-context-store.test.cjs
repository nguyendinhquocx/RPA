'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const webcrypto = require('node:crypto').webcrypto
const TextEncoder = global.TextEncoder

function makeLocks() {
  const tails = new Map()
  return { request(name, _options, fn) {
    const prior = tails.get(name) || Promise.resolve()
    const next = prior.then(fn, fn)
    tails.set(name, next.catch(() => {}))
    return next
  } }
}

function createFakeFs() {
  const files = new Map()
  const dirs = new Set(['/home', '/home/skills'])
  const reportedSizes = new Map()
  let writeCount = 0
  const parent = value => path.posix.dirname(value)
  const ensureParents = value => {
    const parts = value.split('/').filter(Boolean)
    let current = ''
    for (const part of parts.slice(0, -1)) {
      current += `/${part}`
      dirs.add(current)
    }
  }
  const directEntries = dir => {
    const entries = []
    for (const p of dirs) if (p !== dir && parent(p) === dir) entries.push({ name: path.posix.basename(p), isDirectory: true })
    for (const p of files.keys()) if (parent(p) === dir) entries.push({ name: path.posix.basename(p), isDirectory: false })
    return entries
  }
  return {
    files,
    dirs,
    reportedSizes,
    get writeCount() { return writeCount },
    async fileExists({ path: p }) { return files.has(p) },
    async directoryExists({ path: p }) { return dirs.has(p) },
    async getFileSystemEntryInfo({ path: p }) {
      const value = files.get(p)
      return { length: reportedSizes.has(p) ? reportedSizes.get(p) : value == null ? 0 : new TextEncoder().encode(value).length, isDirectory: dirs.has(p), lastWriteTime: 1 }
    },
    async readAllTextCompat({ path: p }) { return { errorCode: 0, content: files.get(p) } },
    async writeAllText({ path: p, content }) { writeCount++; ensureParents(p); files.set(p, content); return true },
    async ensureDir({ path: p }) {
      const parts = p.split('/').filter(Boolean)
      let current = ''
      for (const part of parts) { current += `/${part}`; dirs.add(current) }
      return true
    },
    async deleteFile({ path: p }) { return files.delete(p) },
    async removeDirectory({ path: p }) { dirs.delete(p); return true },
    async getDirectories({ path: p }) { return directEntries(p).filter(entry => entry.isDirectory).map(entry => entry.name) },
    async getFileSystemEntries({ path: p }) { return { errorCode: 0, entries: directEntries(p).map(entry => entry.name) } },
    async getEntries({ path: p }) { return { errorCode: 0, entries: directEntries(p) } }
  }
}

function loadService(overrides = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, '../../src/services/ai/macro_agent/agent_context.ts'), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, useDefineForClassFields: false
  } }).outputText
  const fakeFs = overrides.fs || createFakeFs()
  let home = overrides.home || '/home'
  let mode = overrides.mode || 'xfile'
  const calls = { trashPut: 0, trashRestore: 0, guardCalls: 0 }
  const trashFactory = options => ({
    async putTree(args) { calls.trashPut++; await args.guard(); calls.guardCalls++; return { trashId: 'trash-1' } },
    async restoreTree(id, opts) { calls.trashRestore++; await opts.guard(); calls.guardCalls++; return { restored: 'skills/new-skill' } }
  })
  const manager = { getCurrentStrategyType: () => mode }
  const mocks = {
    '@/common/web_extension': { __esModule: true, default: { storage: { local: {} } } },
    '@/common/lib/path': { __esModule: true, default: path.posix },
    '@/services/filesystem': { getNativeFileSystemAPI: () => fakeFs },
    '@/services/storage': { getStorageManager: () => manager, StorageStrategyType: { XFile: 'xfile', Browser: 'browser' } },
    '@/services/xmodules/xfile': { getXFile: () => ({ getCachedConfig: () => ({ rootDir: home }) }) },
    '@/services/storage/trash/file_trash': { createFileTrash: trashFactory },
    './macro_path_guard': require('../../src/services/ai/macro_agent/macro_path_guard'),
    '@/common/log': { __esModule: true, default: { warn: () => {} } },
    './prompt_context': require('../../src/services/ai/macro_agent/prompt_context')
  }
  const module = { exports: {} }
  vm.runInNewContext(js, {
    module, exports: module.exports,
    require: name => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : {},
    crypto: webcrypto, TextEncoder, console,
    navigator: overrides.navigator || {},
    Date
  }, { filename: 'agent_context.ts' })
  const service = module.exports.createAgentContextService({ fs: fakeFs, storage: {}, path: overrides.path || path.posix, getMode: () => mode, getHome: () => home, locks: overrides.locks === undefined ? makeLocks() : overrides.locks })
  return { service, fakeFs, calls, setHome: value => { home = value }, setMode: value => { mode = value } }
}

test('AGENTS revision distinguishes missing from empty and updates are revision guarded', async () => {
  const { service } = loadService()
  const missing = await service.readAgentContext()
  assert.deepEqual(JSON.parse(JSON.stringify(missing)), { exists: false, content: '', revision: null, size: 0 })
  const created = await service.updateAgentContext({ mode: 'append', content: '## Keep\nrule', expectedRevision: null })
  assert.equal(created.exists, true)
  assert.equal(created.content, '## Keep\nrule\n')
  await assert.rejects(service.updateAgentContext({ mode: 'append', content: 'stale', expectedRevision: null }), e => e.code === 'stale-revision')
  const emptied = await service.writeAgentContext('', { expectedRevision: created.revision })
  assert.equal(emptied.exists, true)
  assert.equal(emptied.content, '')
  assert.equal(emptied.revision, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  const updated = await service.updateAgentContext({ mode: 'replace_all', content: 'fresh', expectedRevision: emptied.revision })
  assert.equal(updated.content, 'fresh\n')
})

test('two writers sharing the same revision serialize and only one can commit', async () => {
  const { service } = loadService()
  const results = await Promise.allSettled([
    service.writeAgentContext('writer A', { expectedRevision: null }),
    service.writeAgentContext('writer B', { expectedRevision: null })
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const rejected = results.find(result => result.status === 'rejected')
  assert.equal(rejected.reason.code, 'stale-revision')
})

test('seed creates once, preserves a pre-existing empty file, and concurrent calls serialize', async () => {
  const { service, fakeFs } = loadService()
  const [first, second] = await Promise.all([service.ensureAgentContextSeed(), service.ensureAgentContextSeed()])
  assert.equal(first.content, second.content)
  assert.match(first.content, /^# AGENTS\.md — RPA sidebar agent/)
  assert.equal(fakeFs.writeCount, 1)
  const empty = loadService()
  empty.fakeFs.files.set('/home/AGENTS.md', '')
  const before = empty.fakeFs.writeCount
  const preserved = await empty.service.ensureAgentContextSeed()
  assert.equal(preserved.content, '')
  assert.equal(preserved.revision, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(empty.fakeFs.writeCount, before)
})

test('home snapshot is rechecked immediately before writes; Browser mode stays unavailable', async () => {
  const dynamic = loadService()
  let switched = false
  const originalExists = dynamic.fakeFs.fileExists.bind(dynamic.fakeFs)
  dynamic.fakeFs.fileExists = async args => {
    const result = await originalExists(args)
    if (args.path === '/home/AGENTS.md' && !switched) { switched = true; dynamic.setHome('/other') }
    return result
  }
  await assert.rejects(dynamic.service.writeAgentContext('must not write', { expectedRevision: null }), e => e.code === 'home-changed')
  assert.equal(dynamic.fakeFs.writeCount, 0)
  dynamic.setMode('browser')
  await assert.rejects(dynamic.service.readAgentContext(), e => e.code === 'agents-md-requires-xfile')
})

test('skill catalog, write/read, oversized refusal, delete Trash and restore all use guarded XFile paths', async () => {
  const { service, fakeFs, calls } = loadService()
  await fakeFs.ensureDir({ path: '/home/skills/example' })
  fakeFs.files.set('/home/skills/example/SKILL.md', '---\nname: "example"\ndescription: "A useful skill"\n---\n\nBody\n')
  const snapshot = await service.refreshPromptSnapshot()
  assert.match(snapshot.skillsBlock, /example — A useful skill/)
  assert.match(snapshot.workspaceLine, /storage mode = XFile/)
  const read = await service.readSkill('example')
  assert.equal(read.path, 'example/SKILL.md')
  assert.equal(Object.hasOwn(read, 'truncated'), false)
  const created = await service.writeSkill({ name: 'new-skill', description: 'New workflow', content: 'Steps', expectedRevision: null })
  assert.equal(created.path, 'skills/new-skill/SKILL.md')
  assert.equal((await service.readSkill('new-skill')).content.includes('Steps'), true)
  fakeFs.reportedSizes.set('/home/skills/example/large.txt', 131073)
  fakeFs.files.set('/home/skills/example/large.txt', 'small actual text')
  await assert.rejects(service.readSkill('example', 'large.txt'), e => e.code === 'skill-asset-too-large')
  const current = await service.readSkill('new-skill')
  const deleted = await service.deleteSkill({ name: 'new-skill', expectedRevision: current.revision })
  assert.deepEqual(JSON.parse(JSON.stringify(deleted)), { deleted: 'new-skill', trashId: 'trash-1' })
  const restored = await service.restoreSkill('trash-1')
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), { restored: 'skills/new-skill', name: 'new-skill' })
  assert.equal(calls.trashPut, 1)
  assert.equal(calls.trashRestore, 1)
  assert.equal(calls.guardCalls, 2)
})

test('homeKey case folding follows platform: posix/mac preserve, windows folds drives and UNC', async () => {
  const posixSvc = loadService({ home: '/home/me/RPA' })
  const first = await posixSvc.service.refreshPromptSnapshot()
  assert.ok(first.homeKey)
  posixSvc.setHome('/home/me/rpa')
  const second = await posixSvc.service.refreshPromptSnapshot()
  assert.notEqual(first.homeKey, second.homeKey)

  // Windows drive homes fold (win32 path api so snapshots are available)
  const winSvc = loadService({ home: 'D:\\Work\\RPA', path: path.win32, navigator: { platform: 'Win32' } })
  const winFirst = await winSvc.service.refreshPromptSnapshot()
  assert.ok(winFirst.homeKey)
  winSvc.setHome('d:\\work\\rpa')
  const winSecond = await winSvc.service.refreshPromptSnapshot()
  assert.equal(winFirst.homeKey, winSecond.homeKey)
  // Forward-slash UNC folds on a Windows platform.
  winSvc.setHome('//Server/Share')
  const uncWinFirst = await winSvc.service.refreshPromptSnapshot()
  assert.ok(uncWinFirst.homeKey)
  winSvc.setHome('//server/share')
  const uncWinSecond = await winSvc.service.refreshPromptSnapshot()
  assert.equal(uncWinFirst.homeKey, uncWinSecond.homeKey)

  // macOS: // is POSIX, case preserved ('darwin' must not match win detection)
  const macSvc = loadService({ home: '//Server/Share', navigator: { platform: 'MacIntel' } })
  const macFirst = await macSvc.service.refreshPromptSnapshot()
  assert.ok(macFirst.homeKey)
  macSvc.setHome('//server/share')
  const macSecond = await macSvc.service.refreshPromptSnapshot()
  assert.notEqual(macFirst.homeKey, macSecond.homeKey)
})

test('catalog cap counts only valid skills: junk dirs ahead cannot crowd out a real skill', async () => {
  const { service, fakeFs } = loadService()
  for (let i = 0; i < 100; i++) await fakeFs.ensureDir({ path: `/home/skills/.junk-${i}` })
  await fakeFs.ensureDir({ path: '/home/skills/good-one' })
  fakeFs.files.set('/home/skills/good-one/SKILL.md', '---\nname: "good-one"\ndescription: "Valid skill"\n---\n\nBody\n')
  const snapshot = await service.refreshPromptSnapshot()
  assert.match(snapshot.skillsBlock, /good-one — Valid skill/)
})

test('catalog listing uses getFileSystemEntries names; plain files in skills root are ignored', async () => {
  const { service, fakeFs } = loadService()
  fakeFs.files.set('/home/skills/README.txt', 'not a skill')
  await fakeFs.ensureDir({ path: '/home/skills/good-two' })
  fakeFs.files.set('/home/skills/good-two/SKILL.md', '---\nname: "good-two"\ndescription: "Second valid"\n---\n\nBody\n')
  const snapshot = await service.refreshPromptSnapshot()
  assert.match(snapshot.skillsBlock, /good-two — Second valid/)
  assert.doesNotMatch(snapshot.skillsBlock, /README/)
})

test('listSkillTree enumerates skill files and writeSkillFile roundtrips with revision guard', async () => {
  const { service, fakeFs } = loadService()
  await fakeFs.ensureDir({ path: '/home/skills/demo/assets' })
  fakeFs.files.set('/home/skills/demo/SKILL.md', '---\nname: "demo"\ndescription: "Demo"\n---\n\nBody\n')
  fakeFs.files.set('/home/skills/demo/assets/tool.js', 'console.log(1)')
  fakeFs.files.set('/home/skills/demo/evil.exe', 'MZ')
  const tree = await service.listSkillTree()
  assert.equal(tree.available, true)
  assert.deepEqual(JSON.parse(JSON.stringify(tree.skills)), [{ slug: 'demo', files: ['SKILL.md', 'assets/tool.js'] }])
  const read = await service.readSkill('demo', 'assets/tool.js')
  await service.writeSkillFile('demo', 'assets/tool.js', 'console.log(2)', read.revision)
  assert.equal((await service.readSkill('demo', 'assets/tool.js')).content, 'console.log(2)')
  await assert.rejects(service.writeSkillFile('demo', 'assets/tool.js', 'x', read.revision), e => e.code === 'stale-revision')
  await assert.rejects(service.writeSkillFile('demo', '../outside.md', 'x', null), e => e.code === 'invalid-skill-path')
  await assert.rejects(service.writeSkillFile('Bad Slug', 'SKILL.md', 'x', null))
  // Wrong-home capture fails closed and writes nothing (queued-save race).
  const before = (await service.readSkill('demo', 'assets/tool.js')).content
  await assert.rejects(service.writeSkillFile('demo', 'assets/tool.js', 'console.log(3)', read.revision, 'some-other-home'), e => e.code === 'home-changed')
  assert.equal((await service.readSkill('demo', 'assets/tool.js')).content, before)
})

test('listSkillTree caps entries and reports partial instead of stalling', async () => {
  const { service, fakeFs } = loadService()
  await fakeFs.ensureDir({ path: '/home/skills/big/assets' })
  fakeFs.files.set('/home/skills/big/SKILL.md', '---\nname: "big"\ndescription: "Big"\n---\n\nBody\n')
  for (let i = 0; i < 250; i++) fakeFs.files.set(`/home/skills/big/assets/f${String(i).padStart(3, '0')}.txt`, 'x')
  const tree = await service.listSkillTree()
  assert.equal(tree.partial, true)
  const big = (tree.skills || []).find(s => s.slug === 'big')
  assert.ok(big, 'big skill present')
  assert.ok(big.files.length <= 201, `expected capped files, got ${big.files.length}`)
  assert.ok(big.files.includes('SKILL.md'))
})

test('writeSkillFile backups keep per-file identity (SKILL.md vs assets)', async () => {
  const { service, fakeFs } = loadService()
  await fakeFs.ensureDir({ path: '/home/skills/demo/assets' })
  fakeFs.files.set('/home/skills/demo/SKILL.md', 'v1-skill')
  fakeFs.files.set('/home/skills/demo/assets/tool.js', 'v1-tool')
  const skillRead = await service.readSkill('demo')
  await service.writeSkillFile('demo', 'SKILL.md', 'v2-skill', skillRead.revision)
  const toolRead = await service.readSkill('demo', 'assets/tool.js')
  await service.writeSkillFile('demo', 'assets/tool.js', 'v2-tool', toolRead.revision)
  const backupPaths = Array.from(fakeFs.files.keys()).filter(p => p.includes('.rpa-trash/skills-backup/demo/'))
  assert.ok(backupPaths.some(p => p.endsWith('-SKILL.md.bak')), backupPaths.join(','))
  assert.ok(backupPaths.some(p => p.includes('/assets/') && p.endsWith('-tool.js.bak')), backupPaths.join(','))
  const skillBackup = backupPaths.find(p => p.endsWith('-SKILL.md.bak'))
  assert.equal(fakeFs.files.get(skillBackup), 'v1-skill')
})

test('backup retention is scoped per basename (other asset backup survives pruning)', async () => {
  const { service, fakeFs } = loadService()
  await fakeFs.ensureDir({ path: '/home/skills/demo/assets' })
  fakeFs.files.set('/home/skills/demo/assets/a.js', 'a0')
  fakeFs.files.set('/home/skills/demo/assets/b.js', 'b0')
  fakeFs.files.set('/home/skills/demo/assets/foo-a.js', 'fa0')
  const writeFresh = async (rel, text) => { const r = await service.readSkill('demo', rel); await service.writeSkillFile('demo', rel, text, r.revision) }
  await writeFresh('assets/b.js', 'b1')
  await writeFresh('assets/foo-a.js', 'fa1')
  for (let i = 1; i <= 6; i++) await writeFresh('assets/a.js', `a${i}`)
  const backups = Array.from(fakeFs.files.keys()).filter(p => p.includes('.rpa-trash/skills-backup/demo/assets/'))
  assert.ok(backups.some(p => p.endsWith('-b.js.bak')), backups.join(','))
  assert.ok(backups.some(p => /foo-a\.js\.bak$/.test(p)), backups.join(','))
  assert.equal(backups.filter(p => /^\d+-\d+-a\.js\.bak$/.test(p.split('/').pop())).length, 5)
  assert.equal(backups.filter(p => /^\d+-\d+-foo-a\.js\.bak$/.test(p.split('/').pop())).length, 1)
})
