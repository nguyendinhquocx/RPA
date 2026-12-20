'use strict'

// Drafts intentionally live outside React so switching macro/tab does not
// silently discard unsaved AGENTS.md text. Closing the whole panel/reloading
// the extension drops this in-memory map by design.
const drafts = new Map()

function isDirty(draft) {
  return !!draft && draft.text !== draft.baselineText
}

function getAgentContextDraft(homeKey) {
  return homeKey ? drafts.get(homeKey) || null : null
}

function ensureAgentContextDraft(homeKey, result, preloadText) {
  if (!homeKey) return null
  const existing = drafts.get(homeKey)
  if (existing) return existing
  const exists = !!(result && result.exists)
  const baselineText = exists ? String(result.content || '') : ''
  const draft = {
    homeKey,
    text: exists ? baselineText : String(preloadText || ''),
    baselineText,
    baselineRevision: result ? result.revision : null,
    exists,
    draftVersion: 0,
    saving: false,
    savingOpId: null,
    conflict: false,
    refreshAfterSave: false,
    updatedAt: Date.now()
  }
  drafts.set(homeKey, draft)
  return draft
}

function updateAgentContextDraftText(homeKey, text) {
  const draft = drafts.get(homeKey)
  if (!draft) return null
  draft.text = String(text)
  draft.draftVersion += 1
  draft.updatedAt = Date.now()
  return draft
}

function setAgentContextDraftSaving(homeKey, opId) {
  const draft = drafts.get(homeKey)
  if (!draft) return null
  draft.saving = true
  draft.savingOpId = opId
  draft.conflict = false
  draft.refreshAfterSave = false
  return draft
}

function completeAgentContextDraftSave(homeKey, opId, result) {
  const draft = drafts.get(homeKey)
  if (!draft || draft.savingOpId !== opId) return { draft, refreshAfterSave: false, updated: false }
  const refreshAfterSave = draft.refreshAfterSave
  draft.baselineText = String(result.submittedText)
  draft.baselineRevision = result.revision
  draft.exists = true
  draft.saving = false
  draft.savingOpId = null
  draft.conflict = false
  draft.refreshAfterSave = false
  draft.updatedAt = Date.now()
  return { draft, refreshAfterSave, updated: true }
}

function failAgentContextDraftSave(homeKey, opId, conflict) {
  const draft = drafts.get(homeKey)
  if (!draft || draft.savingOpId !== opId) return { draft, updated: false }
  draft.saving = false
  draft.savingOpId = null
  draft.conflict = !!conflict
  return { draft, updated: true }
}

function queueAgentContextRefresh(homeKey) {
  const draft = drafts.get(homeKey)
  if (!draft) return 'reload'
  if (draft.saving) {
    draft.refreshAfterSave = true
    return 'queued'
  }
  return isDirty(draft) ? 'dirty' : 'reload'
}

function replaceAgentContextDraftFromRead(homeKey, result, expectedVersion) {
  const draft = drafts.get(homeKey)
  if (draft && (draft.draftVersion !== expectedVersion || draft.saving || isDirty(draft))) return null
  const next = draft || ensureAgentContextDraft(homeKey, result, '')
  next.text = result.exists ? String(result.content || '') : ''
  next.baselineText = next.text
  next.baselineRevision = result.revision
  next.exists = !!result.exists
  next.conflict = false
  next.refreshAfterSave = false
  next.draftVersion += 1
  next.updatedAt = Date.now()
  return next
}

function discardAgentContextDraft(homeKey) {
  return drafts.delete(homeKey)
}

function dirtyAgentContextHomeExists(exceptHomeKey) {
  for (const [key, draft] of drafts) if (key !== exceptHomeKey && isDirty(draft)) return true
  return false
}

function listAgentContextDrafts() {
  return Array.from(drafts.values())
}

module.exports = {
  isDirty,
  getAgentContextDraft,
  ensureAgentContextDraft,
  updateAgentContextDraftText,
  setAgentContextDraftSaving,
  completeAgentContextDraftSave,
  failAgentContextDraftSave,
  queueAgentContextRefresh,
  replaceAgentContextDraftFromRead,
  discardAgentContextDraft,
  dirtyAgentContextHomeExists,
  listAgentContextDrafts
}
