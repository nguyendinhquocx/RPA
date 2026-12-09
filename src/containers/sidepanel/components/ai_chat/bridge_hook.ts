import { ConversationAttachment, ConversationItem } from './ai_conversation'

// Terminal event emitted by the chat's per-runId state machine (SPEC-2026-12-07
// T2). `kind` is one of done/error/stopped — `interrupted` is synthesized by
// the bridge and never emitted here. One event per runId, atomic transition.
export interface ChatRunTerminalEvent {
  runId: string
  kind: 'done' | 'error' | 'stopped'
  // last AI text of THIS run (≤2 KiB UTF-8), '' when there is none
  summary: string
  // persistence (quota/save) failed during the run — outcome kind unchanged
  saveFailed: boolean
  endedAt: string
}

// The MCP bridge client registers this sink; the chat calls it exactly once
// per tracked runId. Absent sink (no bridge client) = owner chat runs emit
// nothing — the 0-envelope guarantee for hand-typed chats.
export interface ChatEventSink {
  onRunTerminal: (ev: ChatRunTerminalEvent) => void
}

let handle: BridgeChatHandle | null = null
let eventSink: ChatEventSink | null = null
const MAX_PENDING_PEER_NOTES = 20
const pendingPeerNotes: Array<Parameters<NonNullable<BridgeChatHandle['deliverPeerNote']>>[0]> = []
let flushingPeerNotes = false

const flushPendingPeerNotes = async (): Promise<void> => {
  const target = handle
  if (!target || !target.deliverPeerNote || flushingPeerNotes || !pendingPeerNotes.length) return
  flushingPeerNotes = true
  try {
    await target.ready
    while (handle === target && pendingPeerNotes.length) {
      const note = pendingPeerNotes.shift()!
      target.deliverPeerNote(note)
    }
  } catch (e) {
    // Keep queued notes for the next registration/hydration attempt.
  } finally {
    flushingPeerNotes = false
  }
}

export const queuePeerNoteUntilChatReady = (note: Parameters<NonNullable<BridgeChatHandle['deliverPeerNote']>>[0]): { queued: boolean; droppedOldest: boolean } => {
  let droppedOldest = false
  if (pendingPeerNotes.length >= MAX_PENDING_PEER_NOTES) { pendingPeerNotes.shift(); droppedOldest = true }
  pendingPeerNotes.push(note)
  void flushPendingPeerNotes()
  return { queued: true, droppedOldest }
}

// Self-test hook: lets the MCP bridge drive the REAL in-panel chat — same
// model, same tools, same prompts a user gets — so an agent regression can be
// reproduced and re-verified from outside without a human typing into the
// composer. The chat component registers itself on mount; null means the AI
// Chat pane has not been mounted in this panel yet (the pane mounts on first
// activation of its tab).
//
// Readiness contract (SPEC-2026-12-05): `ready` resolves once the persisted
// conversation finished hydrating (or decided to stay empty). send_chat /
// new_chat MUST await it — one shared 5s deadline in the bridge client covers
// registration AND hydration. Sending earlier would silently drop the model's
// memory of the reopened conversation.
//
// Send contract: `send` resolves the moment the run is accepted (never waits
// for the model's reply — poll get_chat for running:false). A 'rejected:*'
// string names the guard that refused (running / empty / pending attachments /
// consent), so the bridge can answer a SPECIFIC error.
export interface BridgeChatHandle {
  // resolves when hydration settled — await before any send/new_chat
  ready: Promise<void>
  send: (prompt: string, attachments?: ConversationAttachment[], callbackRunId?: string) => Promise<'accepted' | 'accepted:no-run' | 'rejected:loading' | 'rejected:running' | 'rejected:empty' | 'rejected:pending' | 'rejected:consent' | 'rejected'>
  newChat: () => Promise<void>
  transcript: () => ConversationItem[]
  running: () => boolean
  // the panel's MCP emergency stop halts a chat run the agent started too
  stop: () => void
  // SPEC-2026-12-07: pass the bridge runId into send() so the component creates
  // its tracking entry synchronously before starting service.run(). This also
  // covers a preflight error that settles before the caller resumes after await.
  // worker-pull reply (inbound_message): shown as a labelled UNVERIFIED note in
  // the transcript and stored as a normal service history message.
  deliverPeerNote?: (n: { fromSessionId: string; messageId: string; threadId: string; inReplyTo: string; createdAt: string; body: string }) => void
}

export const registerChatForBridge = (h: BridgeChatHandle | null): void => {
  handle = h
  if (h) void flushPendingPeerNotes()
}

export const getChatForBridge = (): BridgeChatHandle | null => handle

export const registerChatEventSink = (s: ChatEventSink | null): void => {
  eventSink = s
}

export const getChatEventSink = (): ChatEventSink | null => eventSink
