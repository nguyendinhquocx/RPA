'use strict'
// SPEC-2026-12-07-rpa-agent-event-channel — Task 5 parent-owned unit test.
// Exercises the same CallbackRunTracker class used by AiChat without browser,
// provider, storage, or peer-mailbox side effects. Runtime integration remains
// covered by the external CDP harness.
//
// Run: node mcp/dev/dev-extension-terminal-test.js
// Exit 0 = all assertions pass.

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const ts = require(path.join(__dirname, '..', '..', 'node_modules', 'typescript', 'lib', 'typescript.js'))
const source = path.join(__dirname, '..', '..', 'src', 'containers', 'sidepanel', 'components', 'ai_chat', 'callback_run_tracker.ts')
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'rpa-terminal-tracker-'))
const compiled = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: source
}).outputText
const modulePath = path.join(out, 'callback_run_tracker.js')
fs.writeFileSync(modulePath, compiled)
const { CallbackRunTracker } = require(modulePath)
let passed = 0
const check = (label, condition) => { assert.ok(condition, label); passed++; console.log(`  ok  ${label}`) }

// Fast preflight error: tracker exists before service.run rejects; terminal
// waits for persistence, then returns the error outcome with its run id.
{
  const tracker = new CallbackRunTracker()
  tracker.track(1, 'evt_preflight')
  check('preflight run is tracked synchronously', tracker.has(1))
  check('error terminal waits for save observer', tracker.markTerminal(1, 'error', true) === null)
  const result = tracker.observeSave(1, true)
  check('preflight error is released after save settles', !!result && result.runId === 'evt_preflight' && result.terminal === 'error' && !result.saveFailed)
}

// Persistence observer can win the race before the Promise's .then/.catch.
{
  const tracker = new CallbackRunTracker()
  tracker.track(2, 'evt-save-first')
  check('early failed-save receipt does not emit before terminal', tracker.observeSave(2, false) === null)
  const result = tracker.markTerminal(2, 'done', true)
  check('terminal after early failed-save receipt emits immediately', !!result && result.terminal === 'done' && result.saveFailed)
}

// Terminal can also win the race. A reset-raced/skipped save must call the
// observer with false, release the run, and never alter done to error/stopped.
{
  const tracker = new CallbackRunTracker()
  tracker.track(3, 'evt-save-pending')
  check('done waits while its save is pending', tracker.markTerminal(3, 'done', true) === null)
  const result = tracker.observeSave(3, false)
  check('skipped/failed save releases done with save_failed', !!result && result.terminal === 'done' && result.saveFailed)
  check('released run cannot emit twice', tracker.markTerminal(3, 'error', false) === null && !tracker.has(3))
}

// Stop/newChat is terminal-first; a later provider settle cannot overwrite it.
{
  const tracker = new CallbackRunTracker()
  tracker.track(4, 'evt-stopped')
  const stopped = tracker.markTerminal(4, 'stopped', false)
  check('stop emits immediately', !!stopped && stopped.terminal === 'stopped')
  check('late done after stop is ignored', tracker.markTerminal(4, 'done', true) === null && !tracker.has(4))
}

// The bridge-hook queue holds replies that arrive before the AI Chat pane
// mounts/hydrates; it must replay them to the newly registered chat, bounded.
const hookSource = path.join(__dirname, '..', '..', 'src', 'containers', 'sidepanel', 'components', 'ai_chat', 'bridge_hook.ts')
const hookCompiled = ts.transpileModule(fs.readFileSync(hookSource, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: hookSource
}).outputText
const hookPath = path.join(out, 'bridge_hook.js')
fs.writeFileSync(hookPath, hookCompiled)
const { queuePeerNoteUntilChatReady, registerChatForBridge } = require(hookPath)
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

const testPendingPeerNotes = async () => {
  const first = { fromSessionId: 'peer-1', messageId: 'reply-1', threadId: 't1', inReplyTo: 'inq-1', createdAt: new Date().toISOString(), body: 'first queued note' }
  const queued = queuePeerNoteUntilChatReady(first)
  check('reply arriving before chat mount is queued', queued.queued && !queued.droppedOldest)
  const delivered = []
  registerChatForBridge({ ready: Promise.resolve(), deliverPeerNote: n => delivered.push(n) })
  await tick()
  check('queued reply flushes after chat registration/hydration', delivered.length === 1 && delivered[0].messageId === 'reply-1')

  registerChatForBridge(null)
  let last = null
  for (let i = 1; i <= 21; i++) {
    last = queuePeerNoteUntilChatReady({ ...first, messageId: `reply-${i + 1}`, body: `note-${i}` })
  }
  check('pending note queue reports oldest-drop at capacity 20', !!(last && last.droppedOldest))
  const bounded = []
  registerChatForBridge({ ready: Promise.resolve(), deliverPeerNote: n => bounded.push(n) })
  await tick()
  check('bounded queue flushes only the newest 20 notes', bounded.length === 20 && bounded[0].messageId === 'reply-3' && bounded[19].messageId === 'reply-22')
  registerChatForBridge(null)
}

testPendingPeerNotes().then(() => {
  fs.rmSync(out, { recursive: true, force: true })
  console.log(`\n${passed} passed, 0 failed`)
}).catch(error => {
  console.error('extension terminal harness failed:', error.message)
  process.exitCode = 1
})
