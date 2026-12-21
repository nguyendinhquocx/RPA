'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { fifoLocks } = require('./fifo-locks.cjs')
const { createDestinationTx } = require('../../src/services/storage/fresh/destination-tx.js')
const { createFreshGate } = require('../../src/services/storage/fresh/gate.js')
const { createNativeGateway } = require('../../src/services/storage/fresh/native-gateway.js')
const { createBrowserEscape } = require('../../src/services/storage/fresh/browser-escape.js')

const OPS = 'rpa_storage_native_ops_v1'
const Q = 'rpa_xfile_quarantine_v1'
const AUTH = 'rpa_storage_authority_v1'
const TICKET = 'rpa_install_ticket_v1'

function storageFixture (initial = {}) {
  const state = structuredClone(initial)
  const storage = {
    async get (key) { await Promise.resolve(); return state[key] === undefined ? undefined : structuredClone(state[key]) },
    async set (key, value) { await Promise.resolve(); state[key] = structuredClone(value) },
    async remove (key) { await Promise.resolve(); delete state[key] },
    async getAll () { await Promise.resolve(); return structuredClone(state) }
  }
  return { state, storage, locks: fifoLocks() }
}

function hostFixture () {
  const dirs = new Set(['/'])
  const files = new Map()
  const norm = p => p.replace(/\/+/g, '/')
  const host = {
    async directoryExists (p) { return dirs.has(norm(p)) },
    async fileExists (p) { return files.has(norm(p)) },
    async createDirectory (p) { p = norm(p); if (dirs.has(p) || files.has(p)) return false; dirs.add(p); return true },
    async removeDirectory (p) { p = norm(p); if (!dirs.has(p)) return false; for (const d of dirs) if (d.startsWith(p + '/')) return false; for (const f of files.keys()) if (f.startsWith(p + '/')) return false; dirs.delete(p); return true },
    async deleteFile (p) { return files.delete(norm(p)) },
    async writeAllText (p, content) { files.set(norm(p), String(content)); return true },
    async readAllText (p) { return files.get(norm(p)) },
    async list (p) {
      p = norm(p); const out = []
      for (const d of dirs) if (d !== p && d.startsWith(p + '/')) out.push(d.slice(p.length + 1).split('/')[0])
      for (const f of files.keys()) if (f.startsWith(p + '/')) out.push(f.slice(p.length + 1).split('/')[0])
      return [...new Set(out)]
    }
  }
  const joinPath = (a, b) => norm(String(a).replace(/\/+$/, '') + '/' + String(b).replace(/^\/+/, ''))
  const pathPrefixes = p => { const parts = norm(p).split('/').filter(Boolean); const out = []; let cur = ''; for (const part of parts) { cur += '/' + part; out.push(cur) } return out.length ? out : ['/'] }
  const resolveMacroDirectory = (rootDir, macroDir) => {
    const target = macroDir ? (macroDir.startsWith('/') ? macroDir : joinPath(rootDir, macroDir)) : joinPath(rootDir, 'macros')
    if (!target.startsWith(norm(rootDir) + '/')) throw new Error('macro outside root')
    return target
  }
  return { host, joinPath, pathPrefixes, resolveMacroDirectory, dirs, files }
}

function destination (f, h) {
  return createDestinationTx({ locks: f.locks, storage: f.storage, host: h.host, joinPath: h.joinPath, pathPrefixes: h.pathPrefixes, resolveMacroDirectory: h.resolveMacroDirectory })
}

test('user mode change validates target and applies one journal to XFile', async () => {
  const f = storageFixture({ config: { storageMode: 'browser', theme: 'dark' }, xfile: { rootDir: '/fixture/root' } })
  const h = hostFixture()
  await destination(f, h).changeMode({ to: 'xfile' })
  assert.equal(f.state.config.storageMode, 'xfile')
  assert.equal(f.state.config.theme, 'dark')
  assert.equal(f.state.xfile.rootDir, '/fixture/root')
  assert.equal(f.state.rpa_storage_tx_v1, undefined)
  assert.equal(f.state[OPS], undefined)
  assert.ok(h.dirs.has('/fixture/root/macros'))
})

test('destination change is refused while a native marker is pending', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile' }, xfile: { rootDir: '/fixture/root' }, [OPS]: { t1: { ownerToken: 't1', kind: 'write' } } })
  const h = hostFixture()
  await assert.rejects(destination(f, h).changeMode({ to: 'browser' }), /pending-native-op/)
  assert.equal(f.state.config.storageMode, 'xfile')
})

test('home save success applies root and macroDir only after native confirmation', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile', macroDir: '/fixture/old/macros' }, xfile: { rootDir: '/fixture/old' } })
  const h = hostFixture()
  let nativeRoot
  await destination(f, h).saveHome({ rootDir: '/fixture/new', macroDir: '/fixture/new/macro', setHomeDir: async p => { nativeRoot = p; return true } })
  assert.equal(nativeRoot, '/fixture/new')
  assert.equal(f.state.xfile.rootDir, '/fixture/new')
  assert.equal(f.state.config.macroDir, '/fixture/new/macro')
  assert.equal(f.state.rpa_storage_tx_v1, undefined)
})

test('home save refusal after send stays native-uncertain and changes nothing', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile', macroDir: '/fixture/old/macros' }, xfile: { rootDir: '/fixture/old' } })
  const h = hostFixture()
  await assert.rejects(destination(f, h).saveHome({ rootDir: '/fixture/new', macroDir: '/fixture/new/macro', setHomeDir: async () => false }), /home-uncertain/)
  assert.equal(f.state.xfile.rootDir, '/fixture/old')
  assert.equal(f.state.rpa_storage_tx_v1.kind, 'home-save')
  assert.equal(f.state.rpa_storage_tx_v1.phase, 'native-uncertain')
})

test('gateway write clears marker on settled response and keeps it on timeout', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile' }, xfile: { rootDir: '/fixture/root' } })
  const gw = createNativeGateway({ locks: f.locks, storage: f.storage, timeoutMs: 20 })
  assert.equal(await gw.write('write_all_text', { path: '/fixture/root/a.txt' }, async () => true), true)
  assert.equal(f.state[OPS], undefined)
  await assert.rejects(gw.write('write_all_text', { path: '/fixture/root/b.txt' }, () => new Promise(() => {})), /native-timeout/)
  assert.ok(f.state[OPS] && Object.keys(f.state[OPS]).length === 1)
  await assert.rejects(gw.read('read_all_text', { path: '/fixture/root/b.txt' }, async () => 'x'), /pending-native-op/)
})

test('pending marker escape reaches Browser with quarantine; gate reports quarantined Browser', async () => {
  const marker = { t1: { ownerToken: 't1', kind: 'write', targetPath: '/fixture/root/a.txt' } }
  const f = storageFixture({ config: { storageMode: 'xfile' }, xfile: { rootDir: '/fixture/root' }, [OPS]: marker })
  await createBrowserEscape(f).escapePending()
  assert.equal(f.state.config.storageMode, 'browser')
  assert.deepEqual(f.state[OPS], marker)
  assert.deepEqual(f.state[Q].nativeOps, marker)
  const h = hostFixture()
  const gate = createFreshGate({ locks: f.locks, storage: f.storage, collectEvidence: async () => null, getDesktopRoot: async () => '/fixture/root', validateTarget: async () => { throw new Error('must not probe') } })
  const result = await gate.resolveGate({ context: 'document' })
  assert.equal(result.status, 'ready')
  assert.equal(result.mode, 'browser')
  assert.equal(result.xfileQuarantined, true)
})

function freshGateFixture (validateTarget) {
  const ticket = { token: 'ticket-1', installedAt: 1, version: '10.0.0', extensionId: 'ext-fixture' }
  const f = storageFixture({ [TICKET]: ticket })
  const h = hostFixture()
  const tx = destination(f, h)
  const gate = createFreshGate({
    locks: f.locks,
    storage: f.storage,
    collectEvidence: async () => ({
      browser: 'chrome', production: true, extensionId: ticket.extensionId, version: ticket.version,
      ticket: structuredClone(ticket), local: await f.storage.getAll(), sync: {}, browserFiles: 'empty', indexedDb: 'empty'
    }),
    getDesktopRoot: async () => '/fixture/root',
    validateTarget: validateTarget || ((root, macro, guard) => tx.validateTarget(root, macro, guard))
  })
  return { f, h, gate, ticket }
}

test('fresh gate commits XFile once and restart does not reprobe', async () => {
  const { f, gate } = freshGateFixture()
  const first = await gate.resolveGate({ context: 'document' })
  assert.equal(first.status, 'ready')
  assert.equal(first.mode, 'xfile')
  assert.equal(f.state.config.storageMode, 'xfile')
  assert.equal(f.state.xfile.rootDir, '/fixture/root')
  assert.equal(f.state[AUTH].decision, 'xfile')
  assert.equal(f.state[TICKET], undefined)
  const second = await gate.resolveGate({ context: 'document' })
  assert.equal(second.mode, 'xfile')
})

test('fresh gate falls back to terminal Browser when host validation fails', async () => {
  const { f, gate } = freshGateFixture(async () => { throw new Error('host offline') })
  const result = await gate.resolveGate({ context: 'document' })
  assert.equal(result.mode, 'browser')
  assert.equal(f.state[AUTH].source, 'fresh-fallback')
  assert.equal(f.state.xfile, undefined)
})

test('gateway write resolving false keeps marker for non-idempotent writes', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile' }, xfile: { rootDir: '/fixture/root' } })
  const gw = createNativeGateway({ locks: f.locks, storage: f.storage, timeoutMs: 50 })
  await assert.rejects(gw.write('write_all_text', { path: '/fixture/root/a.txt' }, async () => false), /native-result-uncertain/)
  assert.ok(f.state[OPS] && Object.keys(f.state[OPS]).length === 1)
})

test('changeMode resolves the default root when none is persisted', async () => {
  const f = storageFixture({ config: { storageMode: 'browser' } })
  const h = hostFixture()
  const tx = createDestinationTx({
    locks: f.locks, storage: f.storage, host: h.host, joinPath: h.joinPath,
    pathPrefixes: h.pathPrefixes, resolveMacroDirectory: h.resolveMacroDirectory,
    getDefaultRoot: async () => '/fixture/default-root'
  })
  await tx.changeMode({ to: 'xfile' })
  assert.equal(f.state.config.storageMode, 'xfile')
  assert.equal(f.state.xfile.rootDir, '/fixture/default-root')
})

test('legacy config without storageMode heals to Browser instead of bricking', async () => {
  const f = storageFixture({ config: { theme: 'dark' }, other: 1 })
  const gate = createFreshGate({ locks: f.locks, storage: f.storage, collectEvidence: async () => null, getDesktopRoot: async () => '/x', validateTarget: async () => { throw new Error('must not probe') } })
  const healed = await gate.resolveGate({ context: 'document' })
  assert.equal(healed.status, 'ready')
  assert.equal(healed.mode, 'browser')

  const bad = storageFixture({ config: { storageMode: 'bogus' } })
  const badGate = createFreshGate({ locks: bad.locks, storage: bad.storage, collectEvidence: async () => null, getDesktopRoot: async () => '/x', validateTarget: async () => { throw new Error('must not probe') } })
  const blocked = await badGate.resolveGate({ context: 'document' })
  assert.equal(blocked.status, 'blocked')
  assert.equal(blocked.reason, 'invalid-config')
})

test('orphan ticket with non-fresh evidence is cleared lazily', async () => {
  const ticket = { token: 'ticket-orphan', installedAt: 1, version: '10.0.0', extensionId: 'ext-fixture' }
  const f = storageFixture({ [TICKET]: ticket, config: { storageMode: 'browser' }, extra: 1 })
  const gate = createFreshGate({
    locks: f.locks, storage: f.storage,
    collectEvidence: async () => ({
      browser: 'chrome', production: true, extensionId: ticket.extensionId, version: ticket.version,
      ticket: structuredClone(ticket), local: await f.storage.getAll(), sync: {}, browserFiles: 'empty', indexedDb: 'empty'
    }),
    getDesktopRoot: async () => '/fixture/root',
    validateTarget: async () => { throw new Error('must not probe') }
  })
  const result = await gate.resolveGate({ context: 'document' })
  assert.equal(result.mode, 'browser')
  assert.equal(f.state[TICKET], undefined)
  assert.equal(f.state[AUTH], undefined)
})

test('gateway mkdir/delete false settles while move false keeps marker', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile' }, xfile: { rootDir: '/fixture/root' } })
  const gw = createNativeGateway({ locks: f.locks, storage: f.storage, timeoutMs: 50 })
  assert.equal(await gw.write('create_directory', { path: '/fixture/root/x' }, async () => false), false)
  assert.equal(f.state[OPS], undefined)
  await assert.rejects(gw.write('move_file', { sourcePath: '/fixture/root/a', targetPath: '/fixture/root/b' }, async () => false), /native-result-uncertain/)
  assert.ok(f.state[OPS] && Object.keys(f.state[OPS]).length === 1)
})

test('gateway remove_directory is rmdir kind, not move (no sourcePath demand)', async () => {
  const f = storageFixture({ config: { storageMode: 'xfile' }, xfile: { rootDir: '/fixture/root' } })
  const gw = createNativeGateway({ locks: f.locks, storage: f.storage, timeoutMs: 50 })
  // Regression: 'remove_directory' contains 'move' — substring markerKind
  // demanded sourcePath and broke every skills-tree directory removal.
  assert.equal(await gw.write('remove_directory', { path: '/fixture/root/x' }, async () => true), true)
  assert.equal(f.state[OPS], undefined)
  await assert.rejects(gw.write('move_file', { path: '/fixture/root/a', targetPath: '/fixture/root/b' }, async () => true), /invalid native source path/)
})

test('expired probing claim and its ticket are both cleared lazily', async () => {
  const ticket = { token: 'ticket-expired', installedAt: 1, version: '10.0.0', extensionId: 'ext-fixture' }
  const claim = {
    state: 'probing', profileFresh: true, token: 'b'.repeat(32),
    installTicketToken: ticket.token, installTicket: structuredClone(ticket),
    startedAt: 1000, probeDeadlineAt: 6000, leaseExpiresAt: 11000
  }
  const f = storageFixture({ [TICKET]: ticket, [AUTH]: claim, config: { storageMode: 'browser' }, extra: 1 })
  const gate = createFreshGate({
    locks: f.locks, storage: f.storage,
    collectEvidence: async () => ({
      browser: 'chrome', production: true, extensionId: ticket.extensionId, version: ticket.version,
      ticket: structuredClone(ticket), local: await f.storage.getAll(), sync: {}, browserFiles: 'empty', indexedDb: 'empty'
    }),
    getDesktopRoot: async () => '/fixture/root',
    validateTarget: async () => { throw new Error('must not probe') }
  })
  const result = await gate.resolveGate({ context: 'document' })
  assert.equal(result.mode, 'browser')
  assert.equal(f.state[TICKET], undefined)
  assert.equal(f.state[AUTH], undefined)
})

test('fresh gate uses preferred repo home and macroDir when the host offers it', async () => {
  const ticket = { token: 'ticket-1', installedAt: 1, version: '10.0.0', extensionId: 'ext-fixture' }
  const f = storageFixture({ [TICKET]: ticket })
  const h = hostFixture()
  const tx = destination(f, h)
  const gate = createFreshGate({
    locks: f.locks, storage: f.storage,
    collectEvidence: async () => ({
      browser: 'chrome', production: true, extensionId: ticket.extensionId, version: ticket.version,
      ticket: structuredClone(ticket), local: await f.storage.getAll(), sync: {}, browserFiles: 'empty', indexedDb: 'empty'
    }),
    getDesktopRoot: async () => ({ rootDir: '/fixture/repo', macroDir: '/fixture/repo/macro' }),
    validateTarget: (root, macro, guard) => tx.validateTarget(root, macro, guard)
  })
  const result = await gate.resolveGate({ context: 'document' })
  assert.equal(result.mode, 'xfile')
  assert.equal(f.state.xfile.rootDir, '/fixture/repo')
  assert.equal(f.state.config.macroDir, '/fixture/repo/macro')
  assert.ok(h.dirs.has('/fixture/repo/macro'))
})

test('changeMode defaults macroDir for the preferred home only', async () => {
  const f = storageFixture({ config: { storageMode: 'browser' } })
  const h = hostFixture()
  const tx = createDestinationTx({
    locks: f.locks, storage: f.storage, host: h.host, joinPath: h.joinPath,
    pathPrefixes: h.pathPrefixes, resolveMacroDirectory: h.resolveMacroDirectory,
    getDefaultRoot: async () => '/fixture/repo',
    getDefaultMacroDir: async root => root === '/fixture/repo' ? '/fixture/repo/macro' : undefined
  })
  await tx.changeMode({ to: 'xfile' })
  assert.equal(f.state.xfile.rootDir, '/fixture/repo')
  assert.equal(f.state.config.macroDir, '/fixture/repo/macro')
})

test('legacy profile passes gate without creating authority', async () => {
  const f = storageFixture({ config: { storageMode: 'browser', theme: 'dark' }, other: 1 })
  const gate = createFreshGate({ locks: f.locks, storage: f.storage, collectEvidence: async () => null, getDesktopRoot: async () => '/x', validateTarget: async () => { throw new Error('must not probe') } })
  const result = await gate.resolveGate({ context: 'document' })
  assert.equal(result.mode, 'browser')
  assert.equal(result.legacy, true)
  assert.equal(f.state[AUTH], undefined)
})
