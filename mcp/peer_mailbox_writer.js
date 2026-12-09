'use strict'

// Mailbox writer for the Ui.Vision MCP bridge (SPEC-2026-12-07): the bridge
// process writes terminal event envelopes (`evt_`) and worker-pull messages
// (`inq_`) straight into the peer-sessions store that the Pi runtime reads.
//
// The peer-sessions extension is a READ-ONLY reference here: this module
// re-implements ONLY the write-side seams with identical shapes — PeerMessage
// v1 (peer-sessions/types.ts), safeId / writeJsonAtomic / atomic
// temp+rename (store.ts). Files are single-writer (unique message ids), and
// crash safety comes from the message-BEFORE-marker write order, which the
// reader's repair pass resurrects when a marker is missing.

const fs = require('fs')
const os = require('os')
const path = require('path')

const PEER_SCHEMA_VERSION = 1
const MESSAGE_TTL_MINUTES = 30
const MESSAGE_ID_RE = /^[a-zA-Z0-9_.-]{1,120}$/
const SESSION_ID_RE = /^[a-zA-Z0-9_.:-]{1,200}$/

const peerRoot = () =>
  (process.env.PI_PEER_SESSIONS_ROOT || '').trim() || path.join(os.homedir(), '.pi', 'agent', 'peer-sessions')

// Same charset rule as the reader's safeId — ids are REJECTED when they are
// not already safe (no silent sanitising, per SPEC-2026-12-07 Mailbox protocol).
const assertMessageId = (id) => {
  if (typeof id !== 'string' || !MESSAGE_ID_RE.test(id)) {
    throw new Error(`invalid message id (must match [a-zA-Z0-9_.-]{1,120}): ${String(id).slice(0, 40)}`)
  }
  return id
}

const assertSessionId = (id) => {
  if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) {
    throw new Error(`invalid session id (must match [a-zA-Z0-9_.:-]{1,200}): ${String(id).slice(0, 40)}`)
  }
  return id
}

const safeId = (value) => String(value).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120) || 'unknown'

const ensureInsideRoot = (file) => {
  const root = path.resolve(peerRoot())
  const target = path.resolve(file)
  if (target !== root && !target.startsWith(root + path.sep) && !target.startsWith(root + '/')) {
    throw new Error(`path escapes peer root: ${file}`)
  }
  return target
}

// Atomic temp+rename within the same directory — the exact write seam the
// reader uses (store.ts writeJsonAtomic), so its crash behaviour matches.
const writeJsonAtomic = (file, value) => {
  const target = ensureInsideRoot(file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temp = path.join(path.dirname(target), `${Date.now()}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`)
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  try {
    fs.renameSync(temp, target)
  } catch (e) {
    try { fs.unlinkSync(temp) } catch (e2) { /* best effort */ }
    throw e
  }
}

const messageDir = (messageId) => ensureInsideRoot(path.join(peerRoot(), 'messages', safeId(assertMessageId(messageId))))
const messageInboxDir = (sessionId) => ensureInsideRoot(path.join(peerRoot(), 'sessions', safeId(assertSessionId(sessionId)), 'message-inbox'))

const readMessage = (messageId) => {
  try { return JSON.parse(fs.readFileSync(path.join(messageDir(messageId), 'message.json'), 'utf8')) } catch (e) { return null }
}

const readMarker = (sessionId, messageId) => {
  try { return JSON.parse(fs.readFileSync(path.join(messageInboxDir(sessionId), `${safeId(assertMessageId(messageId))}.json`), 'utf8')) } catch (e) { return null }
}

const readTargetProfile = (sessionId) => {
  try {
    const file = ensureInsideRoot(path.join(peerRoot(), 'sessions', safeId(assertSessionId(sessionId)), 'profile.json'))
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) { return null }
}

// Bounded rotating scan. Sorting + a cursor means a mailbox with >2000 dirs
// advances across poll cycles instead of rescanning an arbitrary tail forever.
const MESSAGE_SCAN_LIMIT = 2000
let messageScanCursor = ''
const listMessageDirNames = () => {
  try {
    const names = fs.readdirSync(path.join(peerRoot(), 'messages')).sort()
    if (names.length <= MESSAGE_SCAN_LIMIT) { messageScanCursor = ''; return names }
    let start = messageScanCursor ? names.findIndex((name) => name > messageScanCursor) : 0
    if (start < 0) start = 0
    const batch = names.slice(start, start + MESSAGE_SCAN_LIMIT)
    messageScanCursor = start + batch.length >= names.length ? '' : batch[batch.length - 1]
    return batch
  } catch (e) { return [] }
}
const listInboxMarkerNames = (sessionId) => {
  try { return fs.readdirSync(messageInboxDir(sessionId)).filter((f) => f.endsWith('.json')) } catch (e) { return [] }
}

// Write one PeerMessage v1 envelope + its inbox marker. `kind` is 'push'
// (terminal event, one per runId — idempotent on rewrite) or 'message'
// (worker-pull). Initial state: only an EXPLICIT auto_receive:false target
// profile pins 'manual'; a missing/GC'd profile reads as 'pending' — callback
// targets are live Pi sessions by contract and a stale-profile 'manual'
// would silently break the ≤10s auto-delivery SLA. (peer-relay.ts reads the
// missing case as 'manual' for cross-host envelopes where liveness is not
// guaranteed; the bridge writes only to configured/live targets.)
const writeEnvelope = ({ messageId, kind, fromSessionId, toSessionId, threadId, body, now }) => {
  assertMessageId(messageId)
  assertSessionId(fromSessionId)
  assertSessionId(toSessionId)
  if (kind !== 'push' && kind !== 'message') throw new Error(`invalid envelope kind: ${kind}`)
  if (typeof body !== 'string' || !body) throw new Error('envelope body must be a non-empty string')
  const created = now || new Date().toISOString()
  const profile = readTargetProfile(toSessionId)
  const state = profile && profile.auto_receive === false ? 'manual' : 'pending'
  const createdAtMs = Date.parse(created)
  const expiresAt = new Date((Number.isFinite(createdAtMs) ? createdAtMs : Date.now()) + MESSAGE_TTL_MINUTES * 60000).toISOString()
  const message = {
    schema_version: PEER_SCHEMA_VERSION,
    message_id: messageId,
    kind,
    from_session_id: fromSessionId,
    to_session_id: toSessionId,
    thread_id: threadId,
    in_reply_to: null,
    hop_count: 0,
    body,
    context_refs: [],
    created_at: created,
    expires_at: expiresAt,
    updated_at: created,
    state,
    attempts: 0,
    last_error: null,
    send_attempted_at: null,
    manual_read_at: null
  }
  // message FIRST, marker SECOND: a crash between the two leaves a message
  // without an inbox marker, which the reader's repair pass resurrects.
  writeJsonAtomic(path.join(messageDir(messageId), 'message.json'), message)
  const marker = {
    schema_version: PEER_SCHEMA_VERSION,
    message_id: messageId,
    from_session_id: fromSessionId,
    to_session_id: toSessionId,
    created_at: created,
    expires_at: expiresAt,
    state,
    attempts: 0,
    send_attempted_at: null,
    manual_read_at: null,
    last_error: null
  }
  writeJsonAtomic(path.join(messageInboxDir(toSessionId), `${safeId(messageId)}.json`), marker)
  return { state, message }
}

// Delete one own-record pair. Marker FIRST, envelope dir second: any crash
// leaves a state the next cleanup cycle converges from (a leftover envelope
// with no marker is invisible to readers and still matched by the predicate;
// a deleted envelope never resurrects its marker because readMessage fails).
const deleteMessageAndMarker = (messageId, toSessionId) => {
  const out = { marker: true, message: true }
  try { fs.unlinkSync(path.join(messageInboxDir(assertSessionId(toSessionId)), `${safeId(assertMessageId(messageId))}.json`)) } catch (e) { if (e.code !== 'ENOENT') out.marker = false }
  try { fs.rmSync(messageDir(messageId), { recursive: true, force: true }) } catch (e) { out.message = false }
  return out
}

// Pseudo-session profile (SPEC-2026-12-07 Mailbox protocol): exists ONLY so
// peer_reply can resolve the bridge as a sender target. Re-created when
// missing/GC'd; never fakes Pi heartbeats (session_path points at a real
// dir the bridge touches every poll cycle instead).
const ensurePseudoProfile = ({ pseudoId, sessionPath, cwd }) => {
  const created = new Date().toISOString()
  const existing = readTargetProfile(pseudoId)
  const profile = {
    schema_version: PEER_SCHEMA_VERSION,
    session_id: pseudoId,
    session_path: sessionPath,
    title: 'Ui.Vision RPA bridge',
    cwd: cwd || '',
    mode: 'worker',
    model: null,
    capabilities: ['other'],
    auto_accept: false,
    auto_receive: true,
    created_at: existing && existing.created_at ? existing.created_at : created,
    updated_at: created
  }
  const stale = !existing || existing.session_id !== pseudoId || existing.session_path !== sessionPath
  if (stale) {
    writeJsonAtomic(path.join(peerRoot(), 'sessions', safeId(pseudoId), 'profile.json'), profile)
    return { written: true, profile }
  }
  return { written: false, profile: existing }
}

// Inbound worker-pull reply validation (routing filter, NOT authentication —
// a same-user process can forge any from_session_id; everything passing this
// check is still UNVERIFIED data downstream).
const validateInboundReply = (message, { pseudoId, isOwnedTarget }) => {
  if (!message || message.schema_version !== PEER_SCHEMA_VERSION) return 'not a v1 message'
  if (message.kind !== 'reply') return 'not a reply'
  if (message.to_session_id !== pseudoId) return 'not addressed to the bridge pseudo-session'
  if (!message.in_reply_to || typeof message.in_reply_to !== 'string') return 'missing in_reply_to'
  const parent = readMessage(message.in_reply_to)
  if (!parent || parent.message_id !== message.in_reply_to) return 'parent pull message not found'
  const parentExp = Date.parse(parent.expires_at)
  if (!Number.isFinite(parentExp) || parentExp <= Date.now()) return 'parent pull thread no longer valid (expired)'
  if (parent.kind !== 'message' || !String(parent.message_id).startsWith('inq_')) return 'parent is not a pull-thread message (evt_ threads are read-only)'
  if (parent.to_session_id !== message.from_session_id) return 'reply sender is not the pull target'
  if (parent.thread_id !== message.thread_id) return 'thread mismatch with the parent pull message'
  if (!isOwnedTarget(message.from_session_id)) return 'sender outside the configured target allowlist (routing filter)'
  return null
}

// Cleanup — the ONE predicate (SPEC-2026-12-07 fix M1): prefix evt_/inq_ AND
// from === pseudo-session AND target bridge-owned AND past expires_at + grace.
const CLEANUP_GRACE_MS = 10 * 60 * 1000

// Worker-pull target config (mcp/rpa_peer_targets.json or the env override):
// {"targets":[{"session_id":"...","label?","default?"}]}. Unreadable/missing
// config is an ERROR (fail closed); entries with invalid session ids are
// filtered. Default resolution: explicit request > default:true > the only
// entry; ambiguity without a default is an error, not a guess.
const loadPeerTargets = (file, sessionIdRe) => {
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { list: Array.isArray(cfg.targets) ? cfg.targets.filter((t) => t && typeof t.session_id === 'string' && sessionIdRe.test(t.session_id)) : [] }
  } catch (e) {
    return { list: [], error: 'rpa_peer_targets.json missing or unreadable — configure at least one {"session_id": "<pi session id>", "default": true} entry in mcp/' }
  }
}

const pickPullTarget = (list, requested) => {
  if (requested) {
    const hit = list.find((t) => t.session_id === requested)
    return hit ? { target: hit.session_id } : { error: `target "${requested}" is not configured in rpa_peer_targets.json` }
  }
  const def = list.find((t) => t.default === true)
  if (def) return { target: def.session_id }
  if (list.length === 1) return { target: list[0].session_id }
  return { error: `no default target — pass "target" explicitly (${list.map((t) => t.session_id).join(', ')})` }
}

const cleanupOwnRecords = ({ pseudoId, isOwnedTarget, ownedTargetIds, now }) => {
  const at = typeof now === 'number' ? now : Date.now()
  let removed = 0
  let failed = 0
  for (const dirName of listMessageDirNames()) {
    const message = readMessage(dirName)
    if (!message) continue
    const id = String(message.message_id || '')
    if (id !== dirName) continue
    if (!id.startsWith('evt_') && !id.startsWith('inq_')) continue
    if (message.from_session_id !== pseudoId) continue
    if (!isOwnedTarget(message.to_session_id)) continue
    const exp = Date.parse(message.expires_at)
    if (!Number.isFinite(exp) || exp + CLEANUP_GRACE_MS > at) continue
    const r = deleteMessageAndMarker(id, message.to_session_id)
    if (r.marker && r.message) removed++
    else failed++
  }
  // Convergence pass uses the SAME ownership/namespace/expiry predicate for
  // orphan markers. A marker alone is not authority to delete: it must name an
  // evt_/inq_ record from this pseudo-session, addressed to this owned target,
  // and past expiry + grace. Corrupt/foreign/live markers are left untouched.
  for (const target of (Array.isArray(ownedTargetIds) ? ownedTargetIds : []).filter((t) => isOwnedTarget(t))) {
    for (const name of listInboxMarkerNames(target)) {
      const mid = name.replace(/\.json$/, '')
      if (!mid.startsWith('evt_') && !mid.startsWith('inq_')) continue
      if (readMessage(mid)) continue
      const marker = readMarker(target, mid)
      if (!marker || marker.message_id !== mid || marker.from_session_id !== pseudoId || marker.to_session_id !== target) continue
      const exp = Date.parse(marker.expires_at)
      if (!Number.isFinite(exp) || exp + CLEANUP_GRACE_MS > at) continue
      try { fs.unlinkSync(path.join(messageInboxDir(target), name)); removed++ } catch (e) { if (e.code !== 'ENOENT') failed++ }
    }
  }
  return { removed, failed }
}

module.exports = {
  PEER_SCHEMA_VERSION,
  MESSAGE_TTL_MINUTES,
  peerRoot,
  safeId,
  writeJsonAtomic,
  assertMessageId,
  assertSessionId,
  readMessage,
  readMarker,
  readTargetProfile,
  listMessageDirNames,
  listInboxMarkerNames,
  writeEnvelope,
  deleteMessageAndMarker,
  ensurePseudoProfile,
  validateInboundReply,
  cleanupOwnRecords,
  loadPeerTargets,
  pickPullTarget
}
