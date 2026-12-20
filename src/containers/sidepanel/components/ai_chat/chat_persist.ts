import Ext from '@/common/web_extension'
import { ConversationItem } from './ai_conversation'
import { HistorySnapshot } from '@/services/ai/macro_agent/service'

// Persist layer for the AI chat conversation (SPEC-2026-12-05 canonical v3).
//
// chrome.storage.session survives sidebar close/open within ONE browser
// session — by platform contract it is wiped by browser close AND extension
// reload/update/disable; that is documented behavior, not a bug.
//
// Concurrency contract (rev6):
//  - ONE module-scoped serial queue — saves never interleave, order of
//    enqueue is the order of effect, reset ops enqueue behind everything
//    already queued.
//  - The PRODUCER generation (owned by the UI component) is checked BEFORE
//    enqueue: a save captured before newChat/clearChat must be dropped even
//    if its debounce callback runs afterwards. A settled event that arrives
//    AFTER a clearChat re-captures the NEW generation and saves the
//    post-clear uiItems with the current serviceMessages — context kept.
//  - Multi-window is last-writer-wins by design (no cross-window epochs).

export const AI_CHAT_STORAGE_KEY = 'aiChatConversation'

// canonical v3 — the ONLY shape hydrate accepts
export interface CanonicalConversation {
  version: 3
  savedProviderKey: string
  uiItems: any[]
  serviceMessages: any[]
  images: Record<string, { dataUrl: string; width: number; height: number; name: string }>
}

const sessionArea = (): any => {
  // the web_extension allowlist exposes ONLY get/set for storage.session —
  // removal is expressed by writing a canonical with empty arrays instead
  const area = (Ext as any)?.storage?.session
  return area && typeof area.get === 'function' && typeof area.set === 'function' ? area : null
}

let queueTail: Promise<void> = Promise.resolve()

// serialize one storage operation behind everything already queued; a
// rejection in one op never poisons the queue itself
export const enqueueStorageOp = (op: () => Promise<void>): Promise<void> => {
  const run = queueTail.then(op)
  queueTail = run.catch(() => {})
  return run
}

// quota vs other storage errors — Chrome throws messages containing
// "QUOTA_BYTES"/"QuotaBytesExceeded"; Firefox DOMException name
// "QuotaExceededError". Anything else = storage error (keep attachments,
// surface attachSaveFailed, do not trim in vain).
export const isQuotaError = (e: any): boolean => {
  const name = String((e && e.name) || '')
  const msg = String((e && e.message) || '')
  return /quota/i.test(name) || /quota/i.test(msg)
}

// primary occupancy estimate (JSON length); getBytesInUse native would be
// tighter but the authoritative verdict is the catch on set() anyway
export const estimateCanonicalBytes = (canonical: CanonicalConversation): number => {
  try {
    return JSON.stringify(canonical).length * 2 // UTF-16 ~ 2 bytes/char worst case
  } catch (e) {
    return Infinity
  }
}

// canonical from service snapshot + committed uiItems. uiItems attachments
// carry ONLY the id reference — bytes live in `images` (one source), text
// files keep their content (needed by the text-only rebuild fallback).
export const buildCanonical = (snapshot: HistorySnapshot, uiItems: ConversationItem[]): CanonicalConversation => {
  return {
    version: 3,
    savedProviderKey: snapshot.samplingKey,
    uiItems: uiItems.map((it) => ({
      sender: it.sender,
      message: it.message,
      ...(Number.isFinite(it.historyTurnId) ? { historyTurnId: it.historyTurnId } : {}),
      ...(it.attachments && it.attachments.length
        ? {
            attachments: it.attachments
              .filter((a) => a.status === 'ready')
              .map((a) => ({
                id: a.id,
                seq: a.seq,
                kind: a.kind,
                name: a.name,
                ...(a.size != null ? { size: a.size } : {}),
                ...(a.kind === 'file' && typeof a.content === 'string' ? { content: a.content } : {})
              }))
          }
        : {})
    })),
    serviceMessages: snapshot.messages,
    images: snapshot.images
  }
}

export const readStoredCanonicalDetailed = async (): Promise<{ status: 'ok'; value: any | null } | { status: 'error'; error: any }> => {
  const area = sessionArea()
  if (!area) return { status: 'error', error: Object.assign(new Error('storage.session unavailable'), { name: 'StorageUnavailable' }) }
  try {
    const stored = await Promise.resolve(area.get(AI_CHAT_STORAGE_KEY))
    return { status: 'ok', value: (stored && stored[AI_CHAT_STORAGE_KEY]) || null }
  } catch (error) {
    return { status: 'error', error }
  }
}

// Compatibility wrapper for the original single-conversation hydrate path.
// Session migration uses the detailed result so a transient read failure is
// not confused with a confirmed empty storage slot.
export const readStoredCanonical = async (): Promise<any | null> => {
  const result = await readStoredCanonicalDetailed()
  return result.status === 'ok' ? result.value : null
}

export const writeStoredCanonical = async (canonical: CanonicalConversation): Promise<void> => {
  const area = sessionArea()
  if (!area) throw Object.assign(new Error('storage.session unavailable'), { name: 'StorageUnavailable' })
  await Promise.resolve(area.set({ [AI_CHAT_STORAGE_KEY]: canonical }))
}

export const clearStoredConversation = async (): Promise<void> => {
  const area = sessionArea()
  if (!area) return
  try {
    // no remove() in the wrapper allowlist — overwrite with an empty marker;
    // hydrate treats it as an empty conversation either way
    await Promise.resolve(area.set({ [AI_CHAT_STORAGE_KEY]: { version: 3, savedProviderKey: '', uiItems: [], serviceMessages: [], images: {} } }))
  } catch (e) { /* best-effort */ }
}
