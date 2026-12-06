import { ConversationAttachment, ConversationItem } from './ai_conversation'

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
  send: (prompt: string, attachments?: ConversationAttachment[]) => Promise<'accepted' | 'rejected:loading' | 'rejected:running' | 'rejected:empty' | 'rejected:pending' | 'rejected:consent' | 'rejected'>
  newChat: () => Promise<void>
  transcript: () => ConversationItem[]
  running: () => boolean
  // the panel's MCP emergency stop halts a chat run the agent started too
  stop: () => void
}

let handle: BridgeChatHandle | null = null

export const registerChatForBridge = (h: BridgeChatHandle | null): void => {
  handle = h
}

export const getChatForBridge = (): BridgeChatHandle | null => handle
