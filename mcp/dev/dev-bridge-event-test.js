'use strict'
// SPEC-2026-12-07-rpa-agent-event-channel — Task 5 script (parent-owned).
// Bridge event-channel matrix against the REAL bridge process:
// accept/reply contract, buffered events (event before accept), spoof drop,
// capability fail-closed, run_started:false rejection, flap + resume_proof
// revival, interrupted synthesis after the grace window. Envelopes are read
// back through the same schema the Pi runtime reads (full real-store reader
// matrix lives in dev-pull-loop-test.js).
//
// Run: node mcp/dev/dev-bridge-event-test.js   (~70s — grace windows included)
// Exit 0 = all checks pass. Nothing outside tmp dirs is touched.

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const WebSocket = require('ws')

const REPO = path.join(__dirname, '..', '..')
const BRIDGE = path.join(REPO, 'mcp', 'uivision-mcp-bridge.js')
const PORT = 50990 + (process.pid % 8)
const TARGET = 'sess_evt_target_1'
const ID_RE = /^[a-zA-Z0-9_.:-]{1,200}$/

let passed = 0
let failed = 0
const ok = (cond, label) => {
  if (cond) { passed++; console.log(`  ok  ${label}`) } else { failed++; console.log(`FAIL  ${label}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, timeoutMs) => {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const v = fn()
    if (v) return v
    await sleep(300)
  }
  return null
}

const waitForPort = (port, timeoutMs = 8000) => new Promise((resolve, reject) => {
  const net = require('net')
  const until = Date.now() + timeoutMs
  const tick = () => {
    const t = net.connect(port, '127.0.0.1')
    t.once('connect', () => { t.destroy(); resolve() })
    t.once('error', () => { t.destroy(); if (Date.now() > until) return reject(new Error('bridge port never opened')); setTimeout(tick, 250) })
  }
  tick()
})

const mkTmp = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rpa-evt-test-'))
  const peerRoot = path.join(root, 'peer-sessions')
  const stateDir = path.join(root, 'state')
  fs.mkdirSync(peerRoot, { recursive: true })
  fs.mkdirSync(stateDir, { recursive: true })
  const targets = path.join(root, 'rpa_peer_targets.json')
  fs.writeFileSync(targets, JSON.stringify({ targets: [{ session_id: TARGET, label: 'dev' }] }))
  return { root, peerRoot, stateDir, targets }
}

const spawnBridge = (tmp) => spawn(process.execPath, [BRIDGE, '--port', String(PORT)], {
  env: { ...process.env, UIVISION_MCP_STATE_DIR: tmp.stateDir, RPA_PEER_TARGETS_FILE: tmp.targets, PI_PEER_SESSIONS_ROOT: tmp.peerRoot },
  stdio: ['pipe', 'pipe', 'pipe']
})

const rpc = (child, pending, id, method, params) => new Promise((resolve) => {
  pending.set(id, resolve)
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
})
const parseToolResult = (res) => {
  const text = res && res.result && Array.isArray(res.result.content) ? res.result.content.map((c) => c.text || '').join('') : ''
  let parsed = null
  try { parsed = JSON.parse(text) } catch (e) { /* plain text */ }
  return { text, parsed, isError: !!(res && res.result && res.result.isError) }
}

// Fake extension socket. opts.features controls the advertised capability.
// tool_call.id IS the bridge-generated runId (see dispatchChatWithCallback),
// which is what lets us send an event frame BEFORE the accept reply.
const connectExt = (msgs, opts = {}) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`)
  const fail = setTimeout(() => reject(new Error('ws connect timeout')), 5000)
  ws.on('open', () => {
    ws.send(JSON.stringify({
      type: 'hello',
      devBrowser: true,
      client: 'uivision-extension',
      features: opts.features || ['send_chat.callback.v1'],
      instance_id: opts.instanceId,
      version: 'dev-test'
    }))
  })
  ws.on('message', (data) => {
    const m = JSON.parse(String(data))
    msgs.push(m)
    if (m.type === 'hello_ok') { clearTimeout(fail); resolve(ws) }
  })
  ws.on('error', (e) => { clearTimeout(fail); reject(e) })
})

const readEnvelope = (tmp, messageId) => {
  try { return JSON.parse(fs.readFileSync(path.join(tmp.peerRoot, 'messages', messageId, 'message.json'), 'utf8')) } catch (e) { return null }
}
const bodyOf = (tmp, messageId) => {
  const m = readEnvelope(tmp, messageId)
  return m && typeof m.body === 'string' ? m.body : null
}
const unwrapCodeSpan = (value) => {
  const fence = (String(value || '').match(/^`+/) || [])[0]
  return fence && value.endsWith(fence) ? value.slice(fence.length, -fence.length) : null
}
const bodyKind = (body) => {
  const prefix = '## Ui.Vision run: '
  const line = (body || '').split('\n').find((row) => row.startsWith(prefix))
  return line ? unwrapCodeSpan(line.slice(prefix.length)) : null
}
const bodyField = (body, label) => {
  const prefix = `- **${label}:** `
  const line = (body || '').split('\n').find((row) => row.startsWith(prefix))
  return line ? unwrapCodeSpan(line.slice(prefix.length)) : null
}
const allEnvelopeIds = (tmp) => {
  try { return fs.readdirSync(path.join(tmp.peerRoot, 'messages')) } catch (e) { return [] }
}

const main = async () => {
  ok(ID_RE.test(TARGET), 'target session id passes the bridge SESSION_ID_RE (setup sanity)')
  const tmp = mkTmp()
  const child = spawnBridge(tmp)
  child.stderr.on('data', () => { /* bridge log — noise */ })
  const pending = new Map()
  let rpcSeq = 10
  child.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (!line.trim()) continue
      let m = null
      try { m = JSON.parse(line) } catch (e) { continue }
      if (m && m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
    }
  })
  await waitForPort(PORT)

  const msgs1 = []
  const ws1 = await connectExt(msgs1, { instanceId: 'inst-alpha' })
  ok(!!ws1, 'extension socket connected (capability advertised)')
  const bridgeStatus = parseToolResult(await rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'bridge_status', arguments: {} }))
  ok(bridgeStatus.text.includes('extension-capability: send_chat.callback.v1=1'), 'bridge_status exposes the exact callback capability line')

  // --- CASE 1: accept contract + Markdown v2 terminal envelope ---
  const c1p = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'open example.com', callback_mailbox: TARGET } })
  const call1 = await waitFor(() => msgs1.find((m) => m.type === 'tool_call') || null, 6000)
  void (await Promise.race([c1p, sleep(0)]))
  ok(!!call1 && call1.tool === 'send_chat' && call1.args && call1.args.callback_mailbox === TARGET, 'bridge routed tool_call (send_chat + callback_mailbox) to the extension socket')
  ws1.send(JSON.stringify({ type: 'tool_result', id: call1.id, text: JSON.stringify({ accepted: true, run_started: true }) }))
  const runId1 = call1.id
  const c1b = parseToolResult(await c1p)
  ok(!!(c1b.parsed && c1b.parsed.accepted === true && c1b.parsed.run_started === true && c1b.parsed.run_id === runId1), 'send_chat reply is {accepted, run_started, run_id evt_*} — and run_id == the tool_call id')
  ws1.send(JSON.stringify({ type: 'event', run_id: runId1, kind: 'done', summary: 'opened example.com\r\n**Title:** Example Domain\rSecond line', ended_at: '2026-12-09T07:13:32.729Z`spoof\r\n## CRLF injected\r## CR injected\n## LF injected', seq: 1 }))
  const env1 = await waitFor(() => readEnvelope(tmp, runId1), 12000)
  ok(!!env1, 'terminal envelope written after the done event')
  const body1 = bodyOf(tmp, runId1)
  const endedLine = (body1 || '').split('\n').find((line) => line.startsWith('- **Ended at:** ')) || ''
  const encodedEnded = endedLine.slice('- **Ended at:** '.length)
  const endedFence = (encodedEnded.match(/^`+/) || [])[0] || ''
  const endedInner = endedFence && encodedEnded.endsWith(endedFence) ? encodedEnded.slice(endedFence.length, -endedFence.length) : ''
  const longestBacktickRun = Math.max(0, ...(endedInner.match(/`+/g) || []).map((run) => run.length))
  const safeEndedField = endedFence.length > longestBacktickRun && bodyField(body1, 'Ended at') === '2026-12-09T07:13:32.729Z`spoof ## CRLF injected ## CR injected ## LF injected'
  const quotedSummary = body1 && body1.includes('> opened example.com\n> **Title:** Example Domain\n> Second line')
  ok(!!(body1 && bodyKind(body1) === 'done' && bodyField(body1, 'Run ID') === runId1 && bodyField(body1, 'Event format') === 'rpa_event.v2' && safeEndedField && body1.startsWith('## Ui.Vision run:') && body1.split('\n').filter((line) => line.startsWith('## ')).length === 1 && quotedSummary), 'Markdown body normalizes bare CR/CRLF/LF and safely fences backtick metadata')
  ok(!!(env1 && env1.kind === 'push' && /^rpa_bridge_[0-9a-f]{8}$/.test(env1.from_session_id) && env1.to_session_id === TARGET && env1.in_reply_to === null && env1.attempts === 0 && env1.state === 'pending'), 'envelope PeerMessage fields: push / pseudo-session from / pending / attempts 0')

  // --- CASE 2: event arriving BEFORE the accept reply is buffered, then flushed ---
  const c2p = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'buffer run', callback_mailbox: TARGET } })
  const call2 = await waitFor(() => msgs1.filter((m) => m.type === 'tool_call').length >= 2 ? msgs1.filter((m) => m.type === 'tool_call')[1] : null, 6000)
  const runId2 = call2 && call2.id
  ok(typeof runId2 === 'string' && runId2.startsWith('evt_'), 'tool_call id carries the bridge runId (pre-accept event possible)')
  ws1.send(JSON.stringify({ type: 'event', run_id: runId2, kind: 'error', summary: 'early failure', ended_at: new Date().toISOString(), seq: 1 }))
  await sleep(500) // event lands while the record is still pending_accept
  ws1.send(JSON.stringify({ type: 'tool_result', id: runId2, text: JSON.stringify({ accepted: true, run_started: true }) }))
  const c2 = parseToolResult(await c2p)
  ok(!!(c2.parsed && c2.parsed.accepted === true && c2.parsed.run_started === true), 'accept reply after the early event still succeeds')
  const body2 = await waitFor(() => bodyOf(tmp, runId2), 12000)
  ok(!!(bodyKind(body2) === 'error' && body2.includes('> early failure')), 'buffered pre-accept event flushed to the mailbox after accept')

  // --- CASE 2B: stopped terminal body remains Markdown ---
  const stoppedRequest = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'stopped markdown format', callback_mailbox: TARGET } })
  const stoppedCall = await waitFor(() => msgs1.filter((m) => m.type === 'tool_call').length >= 3 ? msgs1.filter((m) => m.type === 'tool_call')[2] : null, 6000)
  ws1.send(JSON.stringify({ type: 'tool_result', id: stoppedCall.id, text: JSON.stringify({ accepted: true, run_started: true }) }))
  await stoppedRequest
  ws1.send(JSON.stringify({ type: 'event', run_id: stoppedCall.id, kind: 'stopped', summary: 'stopped by user', ended_at: new Date().toISOString(), seq: 1 }))
  const stoppedBody = await waitFor(() => bodyOf(tmp, stoppedCall.id), 12000)
  ok(!!(bodyKind(stoppedBody) === 'stopped' && bodyField(stoppedBody, 'Run ID') === stoppedCall.id), 'stopped event body uses the Markdown v2 contract')

  // --- CASE 2C: save_failed is represented in readable Markdown ---
  const failedSaveRequest = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'save-failure markdown format', callback_mailbox: TARGET } })
  const failedSaveCall = await waitFor(() => msgs1.filter((m) => m.type === 'tool_call').length >= 4 ? msgs1.filter((m) => m.type === 'tool_call')[3] : null, 6000)
  ws1.send(JSON.stringify({ type: 'tool_result', id: failedSaveCall.id, text: JSON.stringify({ accepted: true, run_started: true }) }))
  await failedSaveRequest
  ws1.send(JSON.stringify({ type: 'event', run_id: failedSaveCall.id, kind: 'done', summary: 'transcript write failed', save_failed: true, ended_at: new Date().toISOString(), seq: 1 }))
  const failedSaveBody = await waitFor(() => bodyOf(tmp, failedSaveCall.id), 12000)
  ok(!!(bodyKind(failedSaveBody) === 'done' && bodyField(failedSaveBody, 'Transcript save') === 'failed'), 'save_failed:true appears as a readable Markdown field')

  // --- CASE 3: spoof drop — a non-owner socket cannot inject events ---
  const betaMsgs = []
  const wsBeta = await connectExt(betaMsgs, { instanceId: 'inst-beta' })
  const beforeSpoof = allEnvelopeIds(tmp).length
  wsBeta.send(JSON.stringify({ type: 'event', run_id: runId1, kind: 'error', summary: 'spoofed by beta', ended_at: new Date().toISOString(), seq: 9 }))
  await sleep(1200)
  ok(allEnvelopeIds(tmp).length === beforeSpoof, 'spoof event from a non-owner socket produced no envelope')

  // --- CASE 4: capability fail-closed before dispatch ---
  const noCapMsgs = []
  await connectExt(noCapMsgs, { instanceId: 'inst-nocap', features: [] })
  const c4 = parseToolResult(await rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'x', callback_mailbox: TARGET } }))
  ok(!!(c4.isError && c4.parsed && c4.parsed.accepted === false && c4.parsed.run_started === false && /send_chat\.callback\.v1/.test(c4.text)), 'no-capability socket: fail-closed {accepted:false, run_started:false}')

  // newest hello became the active conn — re-hello an alpha socket so later
  // dispatches route to a capable owner again
  const alphaMsgs = []
  const ws1b = await connectExt(alphaMsgs, { instanceId: 'inst-alpha' })

  // --- CASE 5: run_started:false -> record dropped (no interrupted later) ---
  const c5p = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'debug-only question', callback_mailbox: TARGET } })
  const call5 = await waitFor(() => { const calls = alphaMsgs.filter((m) => m.type === 'tool_call'); return calls.length >= 1 ? calls[0] : null }, 6000)
  ws1b.send(JSON.stringify({ type: 'tool_result', id: call5.id, text: JSON.stringify({ accepted: true, run_started: false }) }))
  const c5 = parseToolResult(await c5p)
  ok(!!(c5.parsed && c5.parsed.accepted === true && c5.parsed.run_started === false), 'debug/no-run answer: {accepted:true, run_started:false}')
  const droppedRunId = call5.id

  // --- CASE 6: terminal burst is never rate-dropped ---
  const burstRunIds = []
  for (let i = 0; i < 10; i++) {
    const priorCalls = alphaMsgs.filter(m => m.type === 'tool_call').length
    const request = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: `burst-${i}`, callback_mailbox: TARGET } })
    const toolCall = await waitFor(() => { const calls = alphaMsgs.filter(m => m.type === 'tool_call'); return calls.length > priorCalls ? calls[calls.length - 1] : null }, 6000)
    if (!toolCall) throw new Error(`burst tool_call ${i} did not arrive`)
    ws1b.send(JSON.stringify({ type: 'tool_result', id: toolCall.id, text: JSON.stringify({ accepted: true, run_started: true }) }))
    const reply = parseToolResult(await request)
    burstRunIds.push(toolCall.id)
    ws1b.send(JSON.stringify({ type: 'event', run_id: toolCall.id, kind: 'done', summary: `burst-${i}`, ended_at: new Date().toISOString(), seq: 1 }))
    if (!(reply.parsed && reply.parsed.run_started === true)) failed++
  }
  const burstDelivered = await waitFor(() => burstRunIds.every(id => !!readEnvelope(tmp, id)) ? true : null, 15000)
  ok(!!burstDelivered && burstRunIds.every(id => bodyKind(bodyOf(tmp, id)) === 'done'), '10 terminal events in a burst are all written (terminal queue never drops)')

  // --- CASE 7: flap + resume_proof revival (same instance reconnects inside grace) ---
  const callsBefore6 = alphaMsgs.filter((m) => m.type === 'tool_call').length
  const c6p = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'flap run', callback_mailbox: TARGET } })
  await waitFor(() => alphaMsgs.filter((m) => m.type === 'tool_call').length > callsBefore6 ? true : null, 6000)
  const c6id = alphaMsgs.filter((m) => m.type === 'tool_call').slice(-1)[0].id
  ws1b.send(JSON.stringify({ type: 'tool_result', id: c6id, text: JSON.stringify({ accepted: true, run_started: true }) }))
  const c6 = parseToolResult(await c6p)
  const runId6 = c6.parsed && c6.parsed.run_id
  ok(typeof runId6 === 'string' && runId6.startsWith('evt_'), 'flap-run dispatch accepted')
  ws1b.close()
  await sleep(300)
  const reMsgs = []
  const wsRe = await connectExt(reMsgs, { instanceId: 'inst-alpha' })
  wsRe.send(JSON.stringify({ type: 'resume_proof', instance_id: 'inst-alpha', active_run_ids: [runId6] }))
  await sleep(700)
  wsRe.send(JSON.stringify({ type: 'event', run_id: runId6, kind: 'done', summary: 'survived the flap', ended_at: new Date().toISOString(), seq: 1 }))
  const body6 = await waitFor(() => bodyOf(tmp, runId6), 12000)
  ok(!!(bodyKind(body6) === 'done' && body6.includes('> survived the flap')), 'resume_proof revives the run; terminal delivered after the flap')
  wsBeta.close()

  // --- CASE 8: interrupted synthesized after grace with no reconnect ---
  const c7p = rpc(child, pending, ++rpcSeq, 'tools/call', { name: 'send_chat', arguments: { message: 'doomed run', callback_mailbox: TARGET } })
  await waitFor(() => reMsgs.filter((m) => m.type === 'tool_call').length >= 1 ? true : null, 6000)
  const c7id = reMsgs.filter((m) => m.type === 'tool_call')[0].id
  wsRe.send(JSON.stringify({ type: 'tool_result', id: c7id, text: JSON.stringify({ accepted: true, run_started: true }) }))
  const c7 = parseToolResult(await c7p)
  const runId7 = c7.parsed && c7.parsed.run_id
  ok(typeof runId7 === 'string' && runId7.startsWith('evt_'), 'doomed-run dispatch accepted before the socket dies')
  const spoofMsgs = []
  const wsSpoof = await connectExt(spoofMsgs, { instanceId: 'inst-impostor' })
  wsSpoof.send(JSON.stringify({ type: 'resume_proof', instance_id: 'inst-alpha', active_run_ids: [runId7] }))
  wsSpoof.send(JSON.stringify({ type: 'event', run_id: runId7, kind: 'done', summary: 'spoofed after proof', ended_at: new Date().toISOString(), seq: 2 }))
  await sleep(1000)
  ok(!readEnvelope(tmp, runId7), 'resume_proof cannot claim a run from a socket with a different hello instance_id')
  wsRe.close()
  const body7 = await waitFor(() => bodyOf(tmp, runId7), 24000)
  ok(!!(bodyKind(body7) === 'interrupted' && bodyField(body7, 'Outcome') === 'unknown'), 'interrupted (outcome unknown) synthesized after the 15s grace')

  // --- CASE 9: dropped records never become envelopes ---
  await sleep(2000)
  const stray = allEnvelopeIds(tmp).filter((id) => id === droppedRunId || bodyKind(bodyOf(tmp, id)) === 'interrupted' && id !== runId7)
  ok(stray.length === 0, `no stray/interrupted envelopes from dropped records (${droppedRunId || '?'})`)

  wsSpoof.close()
  child.kill()
  await sleep(300)
  fs.rmSync(tmp.root, { recursive: true, force: true })
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error('harness error:', e.message); process.exit(2) })
