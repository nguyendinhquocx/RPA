import AIEnginePicker from '@/components/ai_engine_picker'
import { isXModuleOcrAvailable } from '@/modules/ocr'
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { store } from '@/redux'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { State } from '@/reducers/state'
import './ai-chat.scss'
import { ConversationAttachment, ConversationImage, ConversationItem, Sender } from './ai_conversation'
import { registerChatForBridge, getChatEventSink } from './bridge_hook'
import { CallbackRunTracker, type CallbackRunEntry, type CallbackTerminalKind } from './callback_run_tracker'
import { ATTACH_ACCEPT, ATTACH_MAX_FILES, ATTACH_MAX_TOTAL_TEXT_BYTES, formatSize, ingestDataUrlImage, ingestFile } from './attachments'
import { buildCanonical, isQuotaError, readStoredCanonicalDetailed } from './chat_persist'
import { getSessionStore } from './session_store'
import { type HistorySnapshot, type SettledEvent } from '@/services/ai/macro_agent/service'

import { getVarsInstance } from '@/common/variables'
import { captureScreenShot } from '@/modules/helper'
import { getAIProviderConfig } from '@/services/ai/computer_use/service'
import { isFreeTierConsentPending } from '@/services/ai/uivision_free_tier'
import { MacroAgentService } from '@/services/ai/macro_agent/service'
import { ComputerUseMessageType } from '@/services/ai/computer_use/model'
import { MacroResultStatus } from '@/services/kv_data/macro_extra_data'
import { Button, Dropdown, Input, message, Modal, Popconfirm, Tooltip } from 'antd'
import { t } from '@/i18n'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
// Deep-path imports keep webpack from bundling the whole icon set (tree-shaking
// is disabled by the CommonJS babel transform in webpack.prod.config.js)
import { faArrowUp } from '@fortawesome/free-solid-svg-icons/faArrowUp'
import { faStop } from '@fortawesome/free-solid-svg-icons/faStop'
import { faPlus } from '@fortawesome/free-solid-svg-icons/faPlus'
import { openSettings } from '@/ext/common/tab'

const SessionCore: any = require('./session_core')

// Sender names shown in the transcript. The internal keys stay English
// (they drive className/logic); only the rendered label is localized.
const SENDER_LABELS: Record<string, string> = {
  You: t('aiChat.senderYou'),
  AI: t('aiChat.senderAi'),
  Action: t('aiChat.senderAction'),
  Error: t('aiChat.senderError')
}

interface AiChatState {
  processRunning: boolean
  conversation: ConversationItem[]
  aiPromptText: string
  // live one-liner shown in the status bar while the agent works ("Waiting
  // for AI answer", tool being executed, ...) so the chat never looks hung
  statusText: string
  // true right after the free-tier opt-in — greets once in the welcome screen
  freeTierJustChosen: boolean
  debugProviderChoice: boolean
  // composer attachments — one ordered list, pending chips keep their slot
  attachments: ConversationAttachment[]
  dragOver: boolean
  // open file-content modal (transcript file chips)
  fileModal: { name: string; content: string; attachId: string } | null
  isHydrated: boolean
  activeSessionId: string | null
  activeMeta: any | null
  sessionPanelOpen: boolean
  actionsMenuOpen: boolean
  enginePickerOpen: boolean
  sessionList: any[]
  sessionListLoading: boolean
  sessionListHasMore: boolean
  sessionListError: boolean
  sessionRenameId: string | null
  sessionRenameValue: string
  sessionTransition: boolean
  restoredPending: boolean
  persistenceUnavailable: boolean
}

interface AiChatStateProps {
  config: { [key: string]: any }
  editing: { script?: string; commands: any[]; meta: { src: null | { id: string; name: string } } }
  ui?: { [key: string]: any }
  logs?: any[]
  macrosExtra?: { [id: string]: any }
  updateUI?: (data: { [key: string]: any }) => void
  updateConfig?: (config: { [key: string]: any }) => void
  renderStatus: (statusText: string) => void
}

// Minimal inline markdown for AI answers — just **bold** and `code`, the two
// forms the model actually uses in chat. Output is React nodes (no HTML
// injection); real newlines are preserved by white-space: pre-wrap in the scss.
const renderInlineMarkdown = (text: string): React.ReactNode => {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={i}>{part.slice(1, -1)}</code>
    }
    return part
  })
}

// On-screen size for an inline vision image. Crops arrive in raw device
// pixels, so a toolbar icon is ~30px — too small to judge — while a button
// crop from a HiDPI shot can be wider than the panel. Scale tiny ones UP to
// MIN_SIDE and large ones down to fit, aspect ratio preserved; an upscaled
// crop renders pixelated so icon edges stay readable instead of smearing.
const VISION_IMAGE_MIN_SIDE = 64
const VISION_IMAGE_MAX_WIDTH = 260
const VISION_IMAGE_MAX_HEIGHT = 220

const visionImageStyle = ({ width, height }: ConversationImage): React.CSSProperties => {
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  const up = Math.max(1, VISION_IMAGE_MIN_SIDE / Math.max(w, h))
  const scale = up * Math.min(1, VISION_IMAGE_MAX_WIDTH / (w * up), VISION_IMAGE_MAX_HEIGHT / (h * up))
  const rendering: 'pixelated' | 'auto' = scale > 1 ? 'pixelated' : 'auto'
  // WIDTH ONLY, height comes from the CSS (height: auto). The panel can be
  // dragged to its 260px minimum, narrower than this width plus the 56px of
  // container insets, and the stylesheet's max-width: 100% is what stops the
  // crop from putting a horizontal scrollbar across the whole transcript.
  // An inline height would beat that rule's height: auto and squash the
  // aspect ratio the moment max-width clamped the width — so the height is
  // left to the intrinsic ratio, which yields the same box when nothing
  // clamps (the scale below already honours both caps) and the right one when
  // something does. Floor at 1px: a crop clamped against the capture edge can
  // come back 600x1, and rounding its short side to 0 would render nothing.
  return {
    width: Math.max(1, Math.round(w * scale)),
    imageRendering: rendering
  }
}

// Open a chat image full-size in its own tab. The inline rendering is a few
// hundred px wide — fine for "is the red box on the right icon", useless for
// reading a full-desktop run screenshot. A data: URL cannot be a top-level
// page in Chrome, so it goes out as a blob URL; not revoked, because the tab
// may live (and be reloaded) long after any timer we could pick, and the
// backing bytes are already held in chat state anyway.
const openImageFullSize = (dataUrl: string) => {
  try {
    const [meta, b64] = dataUrl.split(',')
    const mime = (meta.match(/^data:([^;]+)/) || [])[1] || 'image/png'
    const bytes = atob(b64)
    const arr = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i)
    const url = URL.createObjectURL(new Blob([arr], { type: mime }))
    window.open(url, '_blank')
  } catch (e) {
    // a broken image is not worth an error dialog
  }
}

// ingest rejection codes → literal t() keys (the audit cannot verify
// dynamic keys, so the mapping lives HERE with literals)
const attachErrorText = (code: 'imageTooLarge' | 'imageRead' | 'textTooLarge' | 'textRead' | 'unsupported', name: string): string => {
  switch (code) {
    case 'imageTooLarge': return t('aiChat.attachErrImageTooLarge', { name })
    case 'imageRead': return t('aiChat.attachErrImageRead', { name })
    case 'textTooLarge': return t('aiChat.attachErrTextTooLarge', { name })
    case 'textRead': return t('aiChat.attachErrTextRead', { name })
    default: return t('aiChat.attachErrUnsupported', { name })
  }
}

// transcript file-chip meta line — built OUTSIDE JSX (audit hygiene) with an
// i18n interpolation
const fileMetaLabel = (a: ConversationAttachment): string => {
  const size = formatSize(a.size)
  if (typeof a.content !== 'string') return size
  return t('aiChat.attachFileMeta', { count: String(a.content.split('\n').length), size })
}

// static glyph for text-file chips (constant, not an inline JSX string)
const FILE_CHIP_GLYPH = 'TXT'

// UTF-8-byte-bounded truncation for the callback summary (≤2 KiB) — slicing
// code units could split a surrogate pair, so shrink by whole characters.
const CALLBACK_SUMMARY_MAX_BYTES = 2048
// Appended when the AI's final message exceeds the cap, so the receiving
// agent can tell a capped summary from a genuinely unfinished one (rev3.3).
const CALLBACK_SUMMARY_TRUNCATED_MARK = '\n\n_(bị cắt ở 2 KiB — bản đầy đủ trong sidebar)_'

const utf8ByteLength = (text: string): number => {
  try {
    return new TextEncoder().encode(text).length
  } catch (e) {
    return text.length
  }
}

const truncateUtf8 = (text: string, maxBytes: number): string => {
  let s = typeof text === 'string' ? text : ''
  try {
    const enc = new TextEncoder()
    while (s.length > 0 && enc.encode(s).length > maxBytes) s = s.slice(0, Math.max(0, Math.floor(s.length * 0.9)))
  } catch (e) {
    s = s.slice(0, maxBytes)
  }
  return s
}

// AI chat = macro assistant. The agent reads/edits the macro in the editor,
// runs it through the player, inspects the page and iterates — it does not
// click around via computer use (that mode was removed from the chat; the
// aiComputerUse macro command still exists).
class AiChat extends React.Component<AiChatStateProps, AiChatState> {
  macroAgentService: MacroAgentService | null = null
  conversationRef: React.RefObject<HTMLDivElement>
  surfaceRef: React.RefObject<HTMLDivElement> = React.createRef<HTMLDivElement>()
  // Phase 3 focus fencing: one-shot tab-click focus requests (consumed in
  // mount + update, validated against the live Redux epoch at callback
  // time) and the user-send refocus intent (see helpers near onComposerPaste)
  lastConsumedFocusRequest = 0
  pendingFocus: { req: number; epoch: number } | null = null
  sendFocusIntent: { id: number; runSeq: number; tabEpoch: number; baseSessionId: string | null; ownSessionId: string | null } | null = null
  sendIntentSeq = 0
  sendFocusListenerBound = false
  // instance flag, not state: setState is batched, and the agent loop checks
  // this synchronously right after Send is clicked
  running = false
  // which run the promise handlers in send() belong to — "new chat" bumps it
  // so an abandoned run resolving late cannot flip processRunning or drop an
  // error message into the fresh conversation
  runSeq = 0
  // Current service turn identity is shared by every transcript row and the
  // matching provider-history messages; quota trim uses it after hydrate.
  activeHistoryTurnId: number | null = null
  activeUiRunSeq: number | null = null
  // Callback runId tracking is per mounted AiChat instance; every run gets
  // its own record until terminal emit/save completion removes it.
  trackedRuns = new CallbackRunTracker()
  turnRunSeq = new Map<number, number>()
  // Last history state that crossed the settled commit point. A live turn can
  // mutate service.messages before it settles, so saves must use this snapshot.
  committedSnapshot: HistorySnapshot | null = null
  // SPEC-2026-12-07 callback tracking: the bridge client tags an accepted run
  // with its evt_ runId; the terminal state machine below owns ONE atomic
  // transition per runSeq — done/error/stopped. `interrupted` is synthesized
  // by the bridge and never emitted here. Keyed by runSeq (not a single
  // pointer) so a save-op of run N can never flag run N+1. Settle-path
  // outcomes (done/error) hold `awaitSave` until the settle-save op reports
  // back, so `save_failed` reflects the REAL persistence outcome (fact d);
  // stop/newChat outcomes emit immediately.
  // fixed per mount so the randomly picked creation chip in the welcome
  // screen doesn't change on every re-render
  welcomeChipSeed = Math.random()
  // stick-to-bottom: keep the newest message in view unless the user
  // scrolled up to read older ones (scrolling back down re-enables it)
  stickToBottom = true

  // ------------------------------------------------------------ persist state
  // producer generation (rev6): bumped by every newChat/clearChat/reset —
  // a save captured before a reset must be dropped even when its callback
  // runs afterwards; a settled event arriving AFTER a clear re-captures the
  // NEW generation and saves the post-clear uiItems with the current history
  saveGeneration = 0
  saveTimer: ReturnType<typeof setTimeout> | null = null
  // hydrate barrier: the bridge awaits this promise (ONE 5s deadline covers
  // registration + hydrate) before any send_chat/new_chat acts
  readyPromise: Promise<void> = Promise.resolve()
  resolveReady: (() => void) = () => {}
  hydrated = false
  mounted = false
  // monotonically increasing seq — fixes chip order across async ingests
  attachmentSeq = 0
  // In-flight file reads/decodes are cancellable when a pending chip is removed.
  ingestControllers = new Map<string, AbortController>()
  // Synchronous byte reservations prevent two text-file completions in one
  // React batch from jointly exceeding the aggregate 500 KiB limit.
  textAttachmentBytes = new Map<string, number>()
  attachFileInput: HTMLInputElement | null = null
  // element to hand focus back to when the file-content modal closes
  fileChipFocusReturn: HTMLElement | null = null
  // attachId of the chip whose modal is/was open (focus re-query target)
  fileModalAttachId: string | null = null
  // Session identity is captured on each run; callbacks must never follow a
  // later active-session switch. Durable order comes from IndexedDB, not runSeq.
  activeSessionId: string | null = null
  activeMeta: any | null = null
  sessionTransitionReserved: string | null = null
  sessionSaveTails = new Map<string, Promise<any>>()
  runCheckpoint = new Map<number, { pendingId: string; order: number; sessionId: string }>()
  sessionPersistenceWarned = false
  legacyMigrated = false

  constructor(props: AiChatStateProps) {
    super(props)
    this.conversationRef = React.createRef<HTMLDivElement>()
    this.appendMessage = this.appendMessage.bind(this)
  }

  state: AiChatState = {
    processRunning: false,
    conversation: [],
    aiPromptText: ``,
    statusText: '',
    debugProviderChoice: window.location.hash === '#debugbluebutton',
    freeTierJustChosen: false,
    attachments: [],
    dragOver: false,
    actionsMenuOpen: false,
    enginePickerOpen: false,
    fileModal: null,
    isHydrated: false,
    activeSessionId: null,
    activeMeta: null,
    sessionPanelOpen: false,
    sessionList: [],
    sessionListLoading: false,
    sessionListHasMore: false,
    sessionListError: false,
    sessionRenameId: null,
    sessionRenameValue: '',
    sessionTransition: false,
    restoredPending: false,
    persistenceUnavailable: false
  }

  // entry point for other parts of the app ("Fix with AI" in the status bar):
  // they set ui.aiChatPrefill and switch to this tab; the text lands in the
  // composer for the user to review and send
  maybeConsumePrefill = () => {
    const prefill = this.props.ui && this.props.ui.aiChatPrefill
    if (!prefill || !this.props.updateUI) return

    this.props.updateUI({ aiChatPrefill: null })
    this.setState({ aiPromptText: prefill })
  }

  onDebugHashChange = () => {
    this.setState({ debugProviderChoice: window.location.hash === '#debugbluebutton' })
  }

  dismissDebugProviderChoice = () => {
    this.setState({ debugProviderChoice: false })
    if (window.location.hash === '#debugbluebutton') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }
  }

  componentDidMount() {
    this.mounted = true
    window.addEventListener('hashchange', this.onDebugHashChange)
    // best-effort flush when the panel/tab goes away — the commit-point saves
    // (turn settle + debounce) are the primary mechanism; this is a bonus
    window.addEventListener('pagehide', this.onPageHide)
    this.readyPromise = new Promise<void>((resolve) => { this.resolveReady = resolve })
    this.maybeConsumePrefill()
    this.hydrateConversation()
    // the bridge drives THIS instance — the closures read live state, so the
    // handle never goes stale while the pane stays mounted (antd keeps
    // inactive panes mounted once activated)
    registerChatForBridge({
      ready: this.readyPromise,
      send: (p: string, attachments?: ConversationAttachment[], callbackRunId?: string) => this.send(p, attachments, callbackRunId, { origin: 'bridge' }),
      newChat: this.newChat,
      transcript: () => this.state.conversation,
      running: () => this.state.processRunning,
      stop: this.stop,
      deliverPeerNote: this.deliverPeerNote,
    })
    this.consumeFocusRequest()
  }

  componentWillUnmount() {
    this.mounted = false
    window.removeEventListener('hashchange', this.onDebugHashChange)
    window.removeEventListener('pagehide', this.onPageHide)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.pendingFocus = null
    this.clearSendFocusIntent()
    this.cancelPendingAttachments()
    registerChatForBridge(null)
  }

  onPageHide = () => {
    // best-effort only. Save the last settled service snapshot, never a live
    // turn even if Stop already changed `running` to false.
    if (this.hydrated && this.activeUiRunSeq == null) {
      const snapshot = this.committedSnapshot || this.getMacroAgentService().exportHistorySnapshot()
      this.commitSave(snapshot, this.saveGeneration)
    }
  }

  // ------------------------------------------------------------ sessions + hydrate

  warnPersistenceUnavailable = () => {
    if (this.sessionPersistenceWarned) return
    this.sessionPersistenceWarned = true
    if (this.mounted) message.error(t('aiChat.sessionLoadFailed'))
  }

  reserveTransition = (kind: string): boolean => {
    if (!SessionCore.reserveTransition(this, kind)) return false
    if (this.mounted) this.setState({ sessionTransition: true })
    return true
  }

  releaseTransition = (kind: string) => {
    if (!SessionCore.releaseTransition(this, kind)) return
    if (this.mounted) this.setState({ sessionTransition: false })
  }

  enqueueSessionSave = (id: string, operation: () => Promise<any>): Promise<any> => {
    const previous = this.sessionSaveTails.get(id) || Promise.resolve()
    const next = previous.catch(() => {}).then(operation)
    this.sessionSaveTails.set(id, next)
    next.finally(() => { if (this.sessionSaveTails.get(id) === next) this.sessionSaveTails.delete(id) }).catch(() => {})
    return next
  }

  flushCurrentSession = async (): Promise<boolean> => {
    const id = this.activeSessionId
    if (!id) return true
    const tail = this.sessionSaveTails.get(id)
    if (!tail) return true
    try { return (await tail) !== false } catch (e) { return false }
  }

  createActiveSession = async (firstPrompt: string): Promise<string | null> => {
    if (this.activeSessionId) return this.activeSessionId
    try {
      const id = SessionCore.makeSessionId()
      const providerKey = this.getMacroAgentService().currentSamplingKey()
      const now = Date.now()
      const snapshot = this.getMacroAgentService().exportHistorySnapshot()
      const payload = buildCanonical(snapshot, [])
      const meta = {
        id,
        title: SessionCore.deriveTitle(firstPrompt),
        createdAt: now,
        updatedAt: now,
        lastActiveAt: now,
        providerKey,
        originProviderKey: providerKey,
        status: 'idle',
        messageCount: 0,
        orderCounter: 0,
        lastPayloadOrder: 0
      }
      const store = getSessionStore()
      await store.putSession({ meta, payload })
      await store.saveState({ activeSessionId: id })
      this.activeSessionId = id
      this.activeMeta = meta
      this.setState({ activeSessionId: id, activeMeta: meta })
      return id
    } catch (error) {
      this.warnPersistenceUnavailable()
      this.setState({ persistenceUnavailable: true })
      return null
    }
  }

  applyStoredSession = async (record: any) => {
    const service = this.getMacroAgentService()
    const payload = record && record.payload
    const currentKey = service.currentSamplingKey()
    const mismatch = !!(payload && payload.savedProviderKey && payload.savedProviderKey !== currentKey)
    service.createNewChat()
    let items: ConversationItem[] = []
    if (payload) {
      const outcome = await service.importHistory(payload, currentKey)
      if (outcome.status !== 'empty' && Array.isArray(payload.uiItems)) {
        const images = outcome.images || {}
        for (const it of payload.uiItems) {
          if (!it || typeof it.sender !== 'string' || typeof it.message !== 'string') continue
          const atts: ConversationAttachment[] = (Array.isArray(it.attachments) ? it.attachments : [])
            .map((a: any, idx: number) => {
              const img = a && a.kind === 'image' ? images[a.id] : null
              if (a && a.kind === 'image' && !img) return null
              return {
                id: String(a.id || `hydrated_${idx}`),
                seq: Number(a.seq) || idx,
                kind: a.kind,
                name: String(a.name || 'file'),
                ...(a.size != null ? { size: Number(a.size) } : {}),
                status: 'ready' as const,
                ...(img ? { dataUrl: img.dataUrl, width: img.width, height: img.height } : {}),
                ...(a && typeof a.content === 'string' ? { content: a.content } : {})
              }
            })
            .filter((a: any): a is ConversationAttachment => !!a)
          items.push({
            sender: it.sender,
            message: it.message,
            historyTurnId: typeof it.historyTurnId === 'number' && Number.isFinite(it.historyTurnId) && it.historyTurnId > 0 ? it.historyTurnId : 1,
            ...(atts.length ? { attachments: atts } : {})
          })
        }
        if (outcome.toastKey) message.info(t('aiChat.attachHydrateFallback'))
      }
    }
    this.activeSessionId = record && record.meta ? record.meta.id : null
    this.activeMeta = record && record.meta ? record.meta : null
    this.committedSnapshot = service.exportHistorySnapshot()
    this.saveGeneration++
    if (this.mounted) {
      await new Promise<void>(resolve => this.setState({
        conversation: items,
        aiPromptText: '',
        attachments: [],
        fileModal: null,
        activeSessionId: this.activeSessionId,
        activeMeta: this.activeMeta,
        restoredPending: false
      }, resolve))
    }
    if (mismatch) {
      message.info(t('aiChat.sessionProviderMismatch', {
        origin: record.meta.originProviderKey || payload.savedProviderKey,
        current: currentKey
      }))
      // importHistory has rebuilt this record into the current provider's
      // text-only shape. Persist that rebuild, but leave originProviderKey as
      // the immutable provider identity from session creation.
      if (this.activeSessionId) {
        try {
          const store = getSessionStore()
          const order = await store.allocateOrder(this.activeSessionId)
          if (order.ok) {
            const rebuilt = buildCanonical(service.exportHistorySnapshot(), items)
            await store.saveSettled({
              id: this.activeSessionId,
              payload: rebuilt,
              metaPatch: { providerKey: rebuilt.savedProviderKey, messageCount: items.length, updatedAt: Date.now(), lastActiveAt: Date.now() },
              order: order.order
            })
            this.activeMeta = await store.getMeta(this.activeSessionId)
            if (this.mounted) this.setState({ activeMeta: this.activeMeta })
          }
        } catch (error) { this.warnPersistenceUnavailable() }
      }
    }
  }

  hydrateConversation = async () => {
    try {
      const store = getSessionStore()
      const migratedState = await store.migrateLegacyIfNeeded()
      this.legacyMigrated = !!migratedState.legacyMigrated
      const page = await store.listSessionsPage({ offset: 0, limit: 50 })
      const metas = page.items || []
      const activeId = SessionCore.resolveActiveSessionId(migratedState, metas)
      if (activeId !== migratedState.activeSessionId) await store.saveState({ activeSessionId: activeId })
      this.setState({ sessionList: metas, sessionListHasMore: !!page.hasMore })
      if (activeId) {
        let record = await store.getRecord(activeId)
        if (record) {
          const interrupted = SessionCore.toInterrupted(record.meta)
          if (interrupted !== record.meta) {
            await store.updateMeta(activeId, interrupted)
            record = { ...record, meta: interrupted }
          }
          await this.applyStoredSession(record)
        } else {
          const fallbackId = SessionCore.pickNextActiveId(metas, activeId)
          const fallback = fallbackId ? await store.getRecord(fallbackId) : null
          if (fallback) {
            await store.saveState({ activeSessionId: fallbackId })
            await this.applyStoredSession(fallback)
          } else {
            this.activeSessionId = null
            this.activeMeta = null
            await store.saveState({ activeSessionId: null })
            this.setState({ activeSessionId: null, activeMeta: null, conversation: [] })
          }
        }
      } else {
        this.activeSessionId = null
        this.activeMeta = null
        const service = this.getMacroAgentService()
        service.createNewChat()
        this.committedSnapshot = service.exportHistorySnapshot()
        this.setState({ activeSessionId: null, activeMeta: null, conversation: [] })
      }
    } catch (error) {
      this.warnPersistenceUnavailable()
      this.setState({ persistenceUnavailable: true })
      // IDB unavailable degrades to RAM, but the still-live legacy v3 payload
      // may be read for continuity. A failed read is never marked migrated.
      try {
        const legacy = await readStoredCanonicalDetailed()
        if (legacy.status === 'ok' && legacy.value) {
          await this.applyStoredSession({ meta: SessionCore.buildLegacyMeta({ legacy: legacy.value }), payload: legacy.value })
        } else {
          this.getMacroAgentService().createNewChat()
        }
      } catch (e) { this.getMacroAgentService().createNewChat() }
    }
    this.committedSnapshot = this.getMacroAgentService().exportHistorySnapshot()
    this.hydrated = true
    if (this.mounted) await new Promise<void>(resolve => this.setState({ isHydrated: true }, resolve))
    this.resolveReady()
  }

  loadSessionPage = async (reset = false) => {
    const offset = reset ? 0 : this.state.sessionList.length
    this.setState({ sessionListLoading: true, sessionListError: false })
    try {
      const page = await getSessionStore().listSessionsPage({ offset, limit: 50 })
      this.setState(prev => ({
        sessionList: reset ? page.items : [...prev.sessionList, ...page.items],
        sessionListHasMore: !!page.hasMore,
        sessionListLoading: false
      }))
    } catch (error) {
      this.setState({ sessionListLoading: false, sessionListError: true, persistenceUnavailable: true })
      this.warnPersistenceUnavailable()
    }
  }

  openSessionPanel = () => {
    this.setState({ sessionPanelOpen: true })
    this.loadSessionPage(true)
  }

  switchSession = async (id: string) => {
    if (!this.reserveTransition('switch')) return
    try {
      if (this.running || this.activeUiRunSeq != null) {
        message.warning(t('aiChat.sessionBusy'))
        return
      }
      if (id === this.activeSessionId) {
        this.setState({ sessionPanelOpen: false })
        return
      }
      if (!(await this.flushCurrentSession())) {
        message.error(t('aiChat.sessionSaveFailed'))
        return
      }
      const store = getSessionStore()
      let record = await store.getRecord(id)
      if (!record) {
        await this.loadSessionPage(true)
        return
      }
      const interrupted = SessionCore.toInterrupted(record.meta)
      if (interrupted !== record.meta) {
        await store.updateMeta(id, interrupted)
        record = { ...record, meta: interrupted }
      }
      await this.applyStoredSession(record)
      await store.updateMeta(id, { lastActiveAt: Date.now() })
      await store.saveState({ activeSessionId: id })
      this.activeMeta = await store.getMeta(id)
      this.setState({ activeMeta: this.activeMeta, sessionPanelOpen: false })
    } catch (error) {
      message.error(t('aiChat.sessionLoadFailed'))
    } finally {
      this.releaseTransition('switch')
    }
  }

  beginRenameSession = (meta: any) => {
    this.setState({ sessionRenameId: meta.id, sessionRenameValue: meta.title || '' })
  }

  cancelRenameSession = () => this.setState({ sessionRenameId: null, sessionRenameValue: '' })

  confirmRenameSession = async () => {
    const id = this.state.sessionRenameId
    if (!id || !this.reserveTransition('rename')) return
    if (this.running || this.activeUiRunSeq != null) {
      this.releaseTransition('rename')
      message.warning(t('aiChat.sessionBusy'))
      return
    }
    try {
      const title = SessionCore.validateTitle(this.state.sessionRenameValue)
      const meta = await getSessionStore().updateMeta(id, { title, updatedAt: Date.now() })
      if (!meta) throw new Error('session-not-found')
      this.setState(prev => ({
        sessionRenameId: null,
        sessionRenameValue: '',
        sessionList: prev.sessionList.map(item => item.id === id ? meta : item),
        ...(this.activeSessionId === id ? { activeMeta: meta } : {})
      }))
      if (this.activeSessionId === id) this.activeMeta = meta
    } catch (error) {
      message.error(t('aiChat.sessionRenameInvalid'))
    } finally {
      this.releaseTransition('rename')
    }
  }

  deleteStoredSession = async (id: string) => {
    if (this.running || this.activeUiRunSeq != null) {
      message.warning(t('aiChat.sessionBusy'))
      return
    }
    if (!this.reserveTransition('delete')) return
    try {
      if (id === this.activeSessionId && !(await this.flushCurrentSession())) {
        message.error(t('aiChat.sessionSaveFailed'))
        return
      }
      const store = getSessionStore()
      const page = await store.listSessionsPage({ offset: 0, limit: 50 })
      await store.deleteSession(id)
      const nextId = id === this.activeSessionId ? SessionCore.pickNextActiveId(page.items, id) : this.activeSessionId
      if (id === this.activeSessionId) {
        if (nextId) {
          let next = await store.getRecord(nextId)
          if (next) {
            const interrupted = SessionCore.toInterrupted(next.meta)
            if (interrupted !== next.meta) {
              await store.updateMeta(nextId, interrupted)
              next = { ...next, meta: interrupted }
            }
            await this.applyStoredSession(next)
          } else { this.activeSessionId = null; this.activeMeta = null; this.setState({ activeSessionId: null, activeMeta: null, conversation: [] }) }
        } else {
          this.activeSessionId = null
          this.activeMeta = null
          this.getMacroAgentService().createNewChat()
          this.committedSnapshot = this.getMacroAgentService().exportHistorySnapshot()
          this.setState({ activeSessionId: null, activeMeta: null, conversation: [] })
        }
        await store.saveState({ activeSessionId: nextId })
      }
      await this.loadSessionPage(true)
    } catch (error) {
      message.error(t('aiChat.sessionSaveFailed'))
    } finally {
      this.releaseTransition('delete')
    }
  }

  exportStoredSession = async (id: string, format: 'md' | 'json') => {
    try {
      const result = await getSessionStore().exportSession(id, format)
      message.success(result.kind === 'file'
        ? t('aiChat.sessionExportSaved', { path: result.path })
        : t('aiChat.sessionExportDownload', { name: result.filename }))
    } catch (error) {
      message.error(t('aiChat.sessionSaveFailed'))
    }
  }

  restoreInterruptedPrompt = () => {
    const pending = this.activeMeta && this.activeMeta.pendingTurn
    if (!pending || this.state.restoredPending) return
    const attachments: ConversationAttachment[] = (Array.isArray(pending.attachments) ? pending.attachments : []).map((attachment: any, index: number) => ({
      ...attachment,
      id: `restored_${Date.now()}_${index}`,
      seq: ++this.attachmentSeq,
      status: 'ready' as const
    }))
    this.textAttachmentBytes.clear()
    for (const attachment of attachments) {
      if (attachment.kind === 'file' && attachment.size != null) this.textAttachmentBytes.set(attachment.id, attachment.size)
    }
    this.setState({ aiPromptText: String(pending.prompt || ''), attachments, restoredPending: true }, () => {
      const input = document.querySelector('.chat-footer textarea')
      if (input instanceof HTMLElement) input.focus()
    })
  }

  dismissInterruptedPrompt = async () => {
    const id = this.activeSessionId
    const pendingId = this.activeMeta && this.activeMeta.pendingTurn && this.activeMeta.pendingTurn.pendingId
    if (!id || !pendingId) return
    await SessionCore.dismissPendingTurnIfCurrent({
      owner: this,
      store: getSessionStore(),
      id,
      pendingId,
      onError: () => message.error(t('aiChat.sessionSaveFailed'))
    })
  }

  // "Open AI settings" links: settings live on the options page — one
  // surface for sidebar and IDE alike
  openAiSettings = () => {
    this.dismissDebugProviderChoice()
    openSettings('ai')
  }

  componentDidUpdate(prevProps: AiChatStateProps, prevState: AiChatState) {
    this.maybeConsumePrefill()

    // Phase 3 focus fences: any tab/epoch transition (incl. programmatic
    // ones React may batch) kills a pending focus request and a pending
    // send refocus intent before they can fire against the wrong tab.
    const uiNow: any = this.props.ui || {}
    const uiPrev: any = prevProps.ui || {}
    if ((uiNow.sidebarTabEpoch || 0) !== (uiPrev.sidebarTabEpoch || 0) || uiNow.sidebarTab !== uiPrev.sidebarTab) {
      // Only kill a pending focus whose epoch is no longer current — the
      // tab click that minted the request also bumps the epoch, and the
      // mount-time consume may already have scheduled against the NEW
      // epoch before this update lands.
      if (this.pendingFocus && ((uiNow.sidebarTabEpoch || 0) !== this.pendingFocus.epoch || uiNow.sidebarTab !== 'AiChat')) {
        this.pendingFocus = null
      }
      this.clearSendFocusIntent()
    }
    if (this.isAnyModalOpen()) this.clearSendFocusIntent()
    // rc-select closes silently when disabled (run started) or unmounted
    // without the toggle callback — never let enginePickerOpen stick at
    // true and block the pane forever. Cover every condition under which
    // the picker renders nothing: disabled during a run, provider switched
    // away from uivision (picker returns null), the debug provider-choice
    // screen, or pending free-tier consent (both unmount it at the call site).
    if (this.state.enginePickerOpen && (this.state.processRunning || this.props.config?.aiProvider !== 'uivision' || this.state.debugProviderChoice || isFreeTierConsentPending(this.props.config))) {
      this.setState({ enginePickerOpen: false })
    }
    const prevMetaId = (prevState.activeMeta && prevState.activeMeta.id) || null
    const nowMetaId = (this.state.activeMeta && this.state.activeMeta.id) || null
    if (prevMetaId !== nowMetaId) {
      const intent = this.sendFocusIntent
      // The send that minted the intent may itself create the first session
      // (null -> its own new id) — that is not a competing switch. Only a
      // move away from the mint session (or the send's own new session)
      // invalidates the intent. Real switches are also blocked by
      // reserveTransition/running guards while a send is in flight.
      if (intent && intent.baseSessionId != null && nowMetaId !== intent.baseSessionId && nowMetaId !== intent.ownSessionId) {
        this.clearSendFocusIntent()
      }
    }
    this.consumeFocusRequest()

    // auto-scroll on every new message — and again when the chat tab comes
    // back into view: while it is hidden (the agent switches to the Macro tab
    // during run_macro) the pane has no height, so scrolling there is a no-op
    // and must be redone on return
    const tabBecameVisible =
      this.props.ui &&
      this.props.ui.sidebarTab === 'AiChat' &&
      (!prevProps.ui || prevProps.ui.sidebarTab !== 'AiChat')

    if ((prevState.conversation !== this.state.conversation && this.stickToBottom) || tabBecameVisible) {
      this.scrollToBottom()
      // once more after layout settles (long messages wrap, fonts load)
      setTimeout(this.scrollToBottom, 100)
    }
  }

  scrollToBottom = () => {
    const el = this.conversationRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    // fallback for layouts where the tabs content holder ends up scrolling
    // instead of the conversation div
    const holder = el.closest('.ant-tabs-content-holder')
    if (holder) holder.scrollTop = holder.scrollHeight
  }

  onConversationScroll = () => {
    const el = this.conversationRef.current
    if (!el || el.clientHeight === 0) return // hidden pane — not a user scroll
    this.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
  }

  appendMessage = (
    message: string,
    type: ComputerUseMessageType | null = null,
    isActionOrResult: 'action' | 'result' | null = null,
    image?: ConversationImage
  ) => {
    // keep the status bar current: API waits are the long silent stretches,
    // everything else (actions, tool results) shows as "what runs right now"
    if (type === 'status') {
      const calling = /^Calling API \((.+)\)$/.exec(message)
      this.setState({ statusText: calling ? t('aiChat.waitingForAi', { provider: calling[1] }) : message })
    } else if (isActionOrResult) {
      this.setState({ statusText: message })
    }

    if (type === 'ai') {
      if (isActionOrResult === 'action') {
        this.addConversation('Action', message)
      } else if (isActionOrResult === 'result') {
        // tool results are fed back to the model; don't clutter the chat
      } else {
        this.addConversation('AI', message)
      }
    } else if (type === 'user') {
      if (isActionOrResult === 'result') {
        this.addConversation('Action', message, false, image)
      } else if (isActionOrResult !== 'action') {
        this.addConversation('You', message)
      }
    } else if (type === 'status') {
      this.props.renderStatus(message)
    }
  }

  getMacroAgentService = (): MacroAgentService => {
    if (!this.macroAgentService) {
      const captureScreenShotFunction = async (opts?: { desktop?: boolean }) => {
        const vars = getVarsInstance()
        // an explicit scope from the tool wins in BOTH directions (the MCP
        // screenshot tool promises "the browser tab unless scope: desktop");
        // only a call without one follows the CV scope setting like the
        // classic commands do (OPEN-ISSUES 20.3)
        const isDesktop = (opts && typeof opts.desktop === 'boolean') ? opts.desktop : this.props.config.cvScope === 'desktop'
        const shot = await captureScreenShot({
          vars,
          isDesktop
        })
        if (!shot) throw new Error('screenshot capture failed')
        return shot
      }

      this.macroAgentService = new MacroAgentService({
        logMessage: this.appendMessage,
        shouldStop: () => !this.running,
        captureScreenShotFunction,
        // snapshot-at-emit: the service fires this synchronously when a turn
        // settles; the actual save runs only after send()'s handlers + React
        // commit, guarded by runSeq and the producer generation
        onSettled: (ev: SettledEvent) => this.handleSettled(ev)
      })
    }
    return this.macroAgentService
  }

  addConversation = (sender: Sender, message: string, isError?: boolean, image?: ConversationImage, runSeq?: number, attachments?: ConversationAttachment[], historyTurnId?: number) => {
    // Functional update — several log calls can land before a re-render, and
    // spreading this.state.conversation would drop all but the last of them.
    // Every row emitted during a run inherits the same persisted service turn.
    const turnId = historyTurnId ?? this.activeHistoryTurnId ?? undefined
    const uiRunSeq = runSeq ?? (turnId != null ? this.activeUiRunSeq ?? undefined : undefined)
    this.setState((prev) => ({
      conversation: [
        ...prev.conversation,
        {
          sender,
          message,
          image,
          ...(uiRunSeq != null ? { runSeq: uiRunSeq } : {}),
          ...(turnId != null ? { historyTurnId: turnId } : {}),
          ...(attachments && attachments.length ? { attachments } : {})
        }
      ]
    }))
    // scrolling happens in componentDidUpdate (stick-to-bottom)
  }

  // Result codes for the bridge contract: resolve immediately after the run
  // is ACCEPTED (never wait for the model's reply — send_chat polls get_chat).
  // 'rejected:*' names the guard that refused, so the bridge can answer a
  // SPECIFIC error instead of a generic one.
  send = async (prompt_?: string, attachmentsOverride?: ConversationAttachment[], callbackRunId?: string, opts?: { origin?: 'user' | 'bridge' }): Promise<'accepted' | 'accepted:no-run' | 'rejected:loading' | 'rejected:running' | 'rejected:empty' | 'rejected:pending' | 'rejected:consent' | 'rejected'> => {
    const origin = opts && opts.origin === 'bridge' ? 'bridge' : 'user'
    const prompt = (prompt_ != null ? prompt_ : this.state.aiPromptText)
    const atts = attachmentsOverride || this.state.attachments
    const text = typeof prompt === 'string' ? prompt : ''
    const readyAtts = atts.filter((a) => a.status === 'ready')

    // MUTABLE-REF reserve (rev6): this.running is an instance flag, not
    // state — two send() calls in the same tick resolve exactly one winner
    // (setState is batched and would let both through)
    if (!this.hydrated) return 'rejected:loading'
    if (this.running || this.activeUiRunSeq != null) return 'rejected:running'
    if (text.trim() === '' && readyAtts.length === 0) return 'rejected:empty'
    // pending attachments block sending — their bytes do not exist yet
    if (atts.some((a) => a.status === 'pending')) return 'rejected:pending'

    // Reopen onboarding for review without resetting the saved provider or transcript.
    if (text.trim().toLowerCase() === '#debugbluebutton') {
      this.setState({ debugProviderChoice: true, aiPromptText: '' })
      return callbackRunId ? 'accepted:no-run' : 'accepted'
    }
    if (this.state.debugProviderChoice) return 'rejected'

    // QA hook: type debugshowaiprobanner to render the daily-limit error with
    // its AI PRO banner — the SAME error text and match path a real E703
    // takes, so what this shows is exactly what users get. No AI call is made.
    if (text.trim().toLowerCase() === 'debugshowaiprobanner') {
      this.setState({ aiPromptText: '' })
      this.addConversation('Error', t('aiChat.debugLimit'), true)
      return callbackRunId ? 'accepted:no-run' : 'accepted'
    }

    // consent gate: without an explicit choice the default provider would be
    // the free tier, and nothing may be sent to its server before the opt-in
    if (isFreeTierConsentPending(this.props.config)) {
      this.addConversation('AI', t('aiChat.consentNeeded'))
      return 'rejected:consent'
    }

    if (!this.reserveTransition('send')) return 'rejected:pending'
    const nextRunSeq = this.runSeq + 1
    // Phase 3 send focus intent: minted synchronously before the first
    // await (session create/checkpoint) so a tab switch during that barrier
    // invalidates it via componentDidUpdate. Bridge sends never mint one.
    this.clearSendFocusIntent()
    if (origin === 'user') this.beginSendFocusIntent(nextRunSeq)
    try {
      const sessionId = await this.createActiveSession(text)
      if (sessionId && this.sendFocusIntent && this.sendFocusIntent.runSeq === nextRunSeq) {
        this.sendFocusIntent.ownSessionId = sessionId
      }
      if (sessionId) {
        const pendingId = SessionCore.makePendingId()
        const pendingTurn = {
          pendingId,
          prompt: text,
          attachments: SessionCore.capAttachmentsSerialize(readyAtts),
          startedAt: Date.now()
        }
        try {
          const checkpoint = await getSessionStore().writeCheckpoint({ id: sessionId, pendingTurn })
          if (checkpoint && checkpoint.ok) {
            this.runCheckpoint.set(nextRunSeq, { pendingId, order: checkpoint.order, sessionId })
            this.activeMeta = { ...(this.activeMeta || {}), pendingTurn, status: 'running' }
            this.setState({ activeMeta: this.activeMeta })
          } else {
            this.warnPersistenceUnavailable()
            this.setState({ persistenceUnavailable: true })
          }
        } catch (error) {
          this.warnPersistenceUnavailable()
          this.setState({ persistenceUnavailable: true })
        }
      }
    } finally {
      this.releaseTransition('send')
    }
    if (!this.mounted) return 'rejected'

    this.running = true
    const runSeq = ++this.runSeq
    this.activeUiRunSeq = runSeq
    this.activeHistoryTurnId = null
    // Register before invoking service.run(): a synchronous preflight throw can
    // settle before a bridge caller resumes after await this.send().
    if (callbackRunId) this.beginTrackedRun(callbackRunId)
    this.addConversation('You', text, undefined, undefined, runSeq, readyAtts)
    this.textAttachmentBytes.clear()
    this.setState({
      processRunning: true,
      aiPromptText: '',
      statusText: t('aiChat.starting'),
      attachments: []
    })

    // map UI attachments to the service contract (id/seq/kind/name/bytes)
    const serviceAtts = readyAtts.map((a) => ({
      id: a.id,
      seq: a.seq,
      kind: a.kind,
      name: a.name,
      ...(a.size != null ? { size: a.size } : {}),
      ...(a.dataUrl ? { dataUrl: a.dataUrl } : {}),
      ...(a.width != null ? { width: a.width } : {}),
      ...(a.height != null ? { height: a.height } : {}),
      ...(typeof a.content === 'string' ? { content: a.content } : {})
    }))

    this.getMacroAgentService()
      .run(text, serviceAtts, (historyTurnId) => {
        this.activeHistoryTurnId = historyTurnId
        this.turnRunSeq.set(historyTurnId, runSeq)
        this.setState((prev) => ({
          conversation: prev.conversation.map((item) =>
            item.sender === 'You' && item.runSeq === runSeq ? { ...item, historyTurnId } : item
          )
        }))
      })
      .then(() => {
        if (runSeq !== this.runSeq) return
        // settle guard (F1): a stopped/newChat'ed runId keeps its terminal —
        // done only on a clean finish of the tracked run. awaitSave: the
        // envelope waits for the settle-save op (its observer) so save_failed
        // reflects the REAL persistence outcome of THIS run.
        this.markTerminal(runSeq, 'done', { awaitSave: true })
        this.running = false
        this.activeHistoryTurnId = null
        this.activeUiRunSeq = null
        this.setState({ processRunning: false, statusText: '' })
      })
      .catch((error) => {
        if (runSeq !== this.runSeq) return
        console.log('error:>> ', error)
        this.markTerminal(runSeq, 'error', { awaitSave: true })
        this.running = false
        this.setState({ processRunning: false, statusText: '' })
        this.addConversation('Error', error.message, true)
        this.activeHistoryTurnId = null
        this.activeUiRunSeq = null
      })
    this.maybeRefocusAfterSend()
    // resolve NOW — the turn continues in the background (settled event saves)
    return 'accepted'
  }

  stop = () => {
    const runSeq = this.activeUiRunSeq
    this.markTerminal(runSeq, 'stopped')
    this.running = false
    this.setState({ processRunning: false, statusText: '' })
    if (runSeq != null) this.persistTerminalRun(runSeq).catch(() => {})
  }

  // ------------------------------------------------------------ callback run tracking (SPEC-2026-12-07)

  // Called by the bridge client right after send() accepted a callback
  // dispatch — same synchronous task, so this.activeUiRunSeq is the run.
  beginTrackedRun = (runId: string) => {
    if (!this.running || this.activeUiRunSeq == null) return
    this.trackedRuns.track(this.activeUiRunSeq, runId)
  }

  // ONE atomic transition per runSeq.
  markTerminal = (runSeq: number | null, kind: CallbackTerminalKind, opts?: { awaitSave?: boolean }) => {
    if (runSeq == null) return
    const entry = this.trackedRuns.markTerminal(runSeq, kind, !!(opts && opts.awaitSave))
    if (entry) this.emitTrackedEntry(runSeq, entry)
  }

  // The settle-save op reports through here (see commitSave's saveObserver):
  // first hand the persistence truth to the run's own entry (never a later
  // run's), then release a waiting done/error envelope.
  observeSave = (runSeq: number | undefined, ok: boolean) => {
    if (runSeq == null) return
    const entry = this.trackedRuns.observeSave(runSeq, ok)
    if (entry) this.emitTrackedEntry(runSeq, entry)
  }

  emitTrackedEntry = (runSeq: number, entry: CallbackRunEntry) => {
    if (!entry.terminal) return
    const kind = entry.terminal
    try {
      getChatEventSink()?.onRunTerminal({ runId: entry.runId, kind, summary: this.captureRunSummary(runSeq), saveFailed: entry.saveFailed, endedAt: new Date().toISOString() })
    } catch (e) { /* never break the chat on sink errors */ }
  }

  // Summary of THIS run only (its own runSeq prefix) at settle time — never
  // the "last transcript turn", which could belong to a newer run (F6).
  captureRunSummary = (runSeq: number): string => {
    const items = this.state.conversation.filter((it) => it.runSeq === runSeq)
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.sender === 'AI' && it.message) {
        const raw = it.message
        if (utf8ByteLength(raw) <= CALLBACK_SUMMARY_MAX_BYTES) return raw
        // Cut + mark: total stays ≤2 KiB UTF-8 and the receiver knows the
        // summary was capped, not genuinely unfinished (spec rev3.3).
        const budget = CALLBACK_SUMMARY_MAX_BYTES - utf8ByteLength(CALLBACK_SUMMARY_TRUNCATED_MARK)
        return truncateUtf8(raw, budget) + CALLBACK_SUMMARY_TRUNCATED_MARK
      }
    }
    return ''
  }

  // Worker-pull reply (inbound_message): labelled UNVERIFIED note in the
  // transcript + a normal service history message, persisted like any turn.
  deliverPeerNote = (n: { fromSessionId: string; messageId: string; threadId: string; inReplyTo: string; createdAt: string; body: string }) => {
    const header = t('aiChat.peerNoteHeader', { session: n.fromSessionId || 'unknown' })
    const text = `${header}\n${n.body}`
    this.addConversation('Action', text)
    try {
      const service = this.getMacroAgentService()
      service.injectPeerNote(text)
      if (this.activeUiRunSeq == null) {
        // wait one macrotask so React flushes the note row BEFORE the canonical
        // uiItems are built — the same pattern handleSettled uses; committing
        // synchronously here would persist a transcript missing the note.
        const gen = this.saveGeneration
        setTimeout(() => {
          if (!this.mounted || gen !== this.saveGeneration) return
          const snapshot = service.exportHistorySnapshot()
          this.committedSnapshot = snapshot
          this.commitSave(snapshot, gen)
        }, 0)
      }
    } catch (e) { /* note stays UI-only on service errors */ }
  }

  // works during a run too: the click means "abandon this run and start
  // fresh" — the service's generation bump silences whatever is still in
  // flight (API response, remaining tool calls)
  persistTerminalRun = async (runSeq: number) => {
    const run = this.runCheckpoint.get(runSeq)
    const sessionId = run ? run.sessionId : this.activeSessionId
    if (!sessionId) return false
    const service = this.getMacroAgentService()
    const snapshot = this.committedSnapshot || service.exportHistorySnapshot()
    const items = this.state.conversation
    try {
      return await this.enqueueSessionSave(sessionId, async () => {
        const store = getSessionStore()
        let order = run && run.order
        if (order == null) {
          const allocated = await store.allocateOrder(sessionId)
          if (!allocated.ok) return false
          order = allocated.order
        }
        const payload = buildCanonical(snapshot, items)
        const result = await store.saveSettled({
          id: sessionId,
          payload,
          metaPatch: { updatedAt: Date.now(), lastActiveAt: Date.now(), messageCount: items.length, providerKey: payload.savedProviderKey },
          ...(run ? { pendingId: run.pendingId } : {}),
          order
        })
        if (run) this.runCheckpoint.delete(runSeq)
        if (result.ok && this.activeSessionId === sessionId) {
          this.activeMeta = await store.getMeta(sessionId)
          this.setState({ activeMeta: this.activeMeta })
        }
        return !!result.ok
      })
    } catch (error) {
      this.warnPersistenceUnavailable()
      return false
    }
  }

  // A new chat is a new session only when its first message is sent. The old
  // transcript stays intact; a running checkpoint is terminally settled first.
  newChat = async () => {
    if (!this.reserveTransition('new')) return
    try {
      if (!this.hydrated) await this.readyPromise
      if (!this.mounted) return
      const runSeq = this.activeUiRunSeq
      if (runSeq != null) {
        this.markTerminal(runSeq, 'stopped')
        await this.persistTerminalRun(runSeq)
      }
      this.running = false
      this.activeHistoryTurnId = null
      this.activeUiRunSeq = null
      this.turnRunSeq.clear()
      this.cancelPendingAttachments()
      this.runSeq++
      this.saveGeneration++
      const service = this.getMacroAgentService()
      service.createNewChat()
      this.committedSnapshot = service.exportHistorySnapshot()
      this.activeSessionId = null
      this.activeMeta = null
      try { await getSessionStore().saveState({ activeSessionId: null }) } catch (error) { this.warnPersistenceUnavailable() }
      await new Promise<void>(resolve => this.setState({
        conversation: [],
        processRunning: false,
        aiPromptText: '',
        statusText: '',
        attachments: [],
        fileModal: null,
        activeSessionId: null,
        activeMeta: null,
        restoredPending: false,
        sessionPanelOpen: false
      }, resolve))
    } finally {
      this.releaseTransition('new')
    }
  }

  // Clear only visible rows. While a turn is running, allocate a newer durable
  // order but deliberately omit pendingId so its checkpoint remains intact.
  clearChat = async () => {
    if (!this.reserveTransition('clear')) return
    try {
      if (!this.hydrated) await this.readyPromise
      if (!this.mounted) return
      this.saveGeneration++
      const stateCommitted = new Promise<void>(resolve => this.setState({ conversation: [], fileModal: null }, resolve))
      const service = this.getMacroAgentService()
      const snapshot = this.activeUiRunSeq == null ? service.exportHistorySnapshot() : (this.committedSnapshot || service.exportHistorySnapshot())
      if (this.activeUiRunSeq == null) this.committedSnapshot = snapshot
      await stateCommitted
      await this.commitSave(snapshot, this.saveGeneration, [])
    } finally {
      this.releaseTransition('clear')
    }
  }

  // ------------------------------------------------------------ persist

  handleSettled = (ev: SettledEvent) => {
    const settledRunSeq = this.turnRunSeq.get(ev.turnId)
    const observeSkippedSave = () => { if (settledRunSeq != null) this.observeSave(settledRunSeq, false) }
    if (!this.mounted) { observeSkippedSave(); return }
    this.committedSnapshot = ev.snapshot
    const genAtSettle = this.saveGeneration
    setTimeout(() => {
      if (!this.mounted || (genAtSettle !== this.saveGeneration && (settledRunSeq == null || !this.runCheckpoint.has(settledRunSeq)))) { observeSkippedSave(); return }
      const committedItems = this.state.conversation.filter(item => {
        if (item.historyTurnId != null) return item.historyTurnId <= ev.turnId
        if (item.runSeq != null && settledRunSeq != null) return item.runSeq <= settledRunSeq
        return true
      })
      this.commitSave(ev.snapshot, genAtSettle, committedItems, settledRunSeq != null ? ok => this.observeSave(settledRunSeq, ok) : undefined, settledRunSeq).catch(() => {})
    }, 0)
  }

  commitSave = (
    snapshot: HistorySnapshot,
    gen: number,
    uiItemsOverride?: ConversationItem[],
    saveObserver?: (ok: boolean) => void,
    settledRunSeq?: number,
    quotaAttempt = 0
  ): Promise<boolean> => {
    let saveObserverCalled = false
    const notifySave = (ok: boolean) => {
      if (!saveObserver || saveObserverCalled) return
      saveObserverCalled = true
      saveObserver(ok)
    }
    const run = settledRunSeq != null ? this.runCheckpoint.get(settledRunSeq) : null
    if (!this.mounted || (gen !== this.saveGeneration && !run)) { notifySave(false); return Promise.resolve(false) }
    const sessionId = run ? run.sessionId : this.activeSessionId
    if (!sessionId) { notifySave(false); return Promise.resolve(false) }
    const items = uiItemsOverride != null
      ? uiItemsOverride
      : this.activeUiRunSeq != null
        ? this.state.conversation.filter(item => item.runSeq == null || item.runSeq !== this.activeUiRunSeq)
        : this.state.conversation
    const payload = buildCanonical(snapshot, items)
    const save = this.enqueueSessionSave(sessionId, async () => {
      if (gen !== this.saveGeneration && !(settledRunSeq != null && this.runCheckpoint.has(settledRunSeq))) return { ok: false, skipped: true }
      const store = getSessionStore()
      let order = run && run.order
      if (order == null) {
        const allocated = await store.allocateOrder(sessionId)
        if (!allocated.ok) return { ok: false, deleted: true }
        order = allocated.order
      }
      const result = await store.saveSettled({
        id: sessionId,
        payload,
        metaPatch: { updatedAt: Date.now(), lastActiveAt: Date.now(), messageCount: items.length, providerKey: payload.savedProviderKey },
        ...(run ? { pendingId: run.pendingId } : {}),
        order
      })
      return result
    })
    return save.then(async result => {
      const ok = !!(result && result.ok)
      if (settledRunSeq != null && run) this.runCheckpoint.delete(settledRunSeq)
      if (ok && this.activeSessionId === sessionId) {
        try {
          this.activeMeta = await getSessionStore().getMeta(sessionId)
          if (this.mounted) this.setState({ activeMeta: this.activeMeta })
        } catch (e) { /* payload save already committed */ }
      }
      notifySave(ok)
      if (!ok && result && result.deleted) message.error(t('aiChat.sessionSaveFailed'))
      return ok
    }).catch(error => {
      if (isQuotaError(error) && quotaAttempt < 2 && this.quotaTrimAndRetry(gen, quotaAttempt + 1, saveObserver, settledRunSeq)) return false
      this.warnPersistenceUnavailable()
      this.setState({ persistenceUnavailable: true })
      notifySave(false)
      throw error
    })
  }

  // Quota fallback retains the old bounded strategy: trim the oldest image,
  // then whole turns, and retry the same session save at most twice.
  quotaTrimAndRetry = (gen: number, attempt: number, saveObserver?: (ok: boolean) => void, settledRunSeq?: number): boolean => {
    if (!this.mounted || gen !== this.saveGeneration || this.activeUiRunSeq != null || attempt > 2) return false
    const service = this.getMacroAgentService()
    const trimmedId = service.trimOldestAttachment()
    if (trimmedId) {
      this.setState(prev => ({ conversation: prev.conversation.map(item => {
        if (!item.attachments) return item
        const kept = item.attachments.filter(attachment => attachment.id !== trimmedId)
        return kept.length === item.attachments.length ? item : { ...item, attachments: kept }
      }) }))
      message.info(t('aiChat.attachQuotaTrimmed'))
    } else {
      const droppedTurnId = service.trimOldestTurnRange()
      if (droppedTurnId == null) return false
      this.setState(prev => ({ conversation: prev.conversation.filter(item => item.historyTurnId !== droppedTurnId) }))
      message.info(t('aiChat.attachQuotaTrimmed'))
    }
    setTimeout(() => {
      if (!this.mounted || gen !== this.saveGeneration) { if (saveObserver) saveObserver(false); return }
      const snapshot = service.exportHistorySnapshot()
      this.committedSnapshot = snapshot
      this.commitSave(snapshot, gen, this.state.conversation, saveObserver, settledRunSeq, attempt).catch(() => {})
    }, 0)
    return true
  }

  // ------------------------------------------------------------ attachments

  totalTextBytes = () => Array.from(this.textAttachmentBytes.values()).reduce((n, bytes) => n + bytes, 0)

  cancelPendingAttachments = () => {
    for (const controller of this.ingestControllers.values()) controller.abort()
    this.ingestControllers.clear()
    this.textAttachmentBytes.clear()
  }

  // ingress funnel for picker/drop/paste — creates pending chips immediately
  // (seq keeps their order) and swaps each with the ingest result. Rejected
  // files toast per-file; valid siblings stay.
  addAttachmentFiles = (files: File[]) => {
    if (!files.length) return
    const accepted: File[] = []
    for (const file of files) {
      if (this.state.attachments.length + accepted.length >= ATTACH_MAX_FILES) {
        message.warning(t('aiChat.attachErrTooMany'))
        continue
      }
      accepted.push(file)
    }
    for (const file of accepted) {
      const seq = ++this.attachmentSeq
      const pendingId = `pending_${seq}`
      const controller = new AbortController()
      const chip: ConversationAttachment = {
        id: pendingId,
        seq,
        kind: /\.(png|jpe?g|webp|gif)$/i.test(file.name || '') ? 'image' : 'file',
        name: file.name || 'paste',
        size: file.size,
        status: 'pending'
      }
      this.ingestControllers.set(pendingId, controller)
      this.setState((prev) => ({ attachments: [...prev.attachments, chip] }))
      ingestFile(file, seq, controller.signal)
        .then((outcome) => {
          if (controller.signal.aborted) return
          if (!outcome.ok) {
            this.setState((prev) => ({ attachments: prev.attachments.filter((a) => a.id !== pendingId) }))
            message.warning(attachErrorText(outcome.errorKey, outcome.name || file.name || 'file'))
            return
          }
          if (outcome.attachment.kind === 'file') {
            // Count UTF-8 source bytes, not UTF-16 code units. Reserve before
            // setState so simultaneous completions cannot both pass the cap.
            const byteCount = outcome.attachment.size ?? file.size
            if (this.totalTextBytes() + byteCount > ATTACH_MAX_TOTAL_TEXT_BYTES) {
              this.setState((prev) => ({ attachments: prev.attachments.filter((a) => a.id !== pendingId) }))
              message.warning(t('aiChat.attachErrTotalTooLarge'))
              return
            }
            this.textAttachmentBytes.set(pendingId, byteCount)
          }
          this.setState((prev) => ({
            attachments: prev.attachments.map((a) => a.id === pendingId ? outcome.attachment : a)
          }), () => {
            if (outcome.attachment.kind !== 'file') return
            const bytes = this.textAttachmentBytes.get(pendingId)
            this.textAttachmentBytes.delete(pendingId)
            if (bytes != null && this.state.attachments.some((a) => a.id === outcome.attachment.id)) {
              this.textAttachmentBytes.set(outcome.attachment.id, bytes)
            }
          })
        })
        .catch((error) => {
          if (controller.signal.aborted || (error && error.name === 'AbortError')) return
          this.textAttachmentBytes.delete(pendingId)
          this.setState((prev) => ({ attachments: prev.attachments.filter((a) => a.id !== pendingId) }))
          message.warning(attachErrorText('textRead', file.name || 'file'))
        })
        .finally(() => {
          if (this.ingestControllers.get(pendingId) === controller) this.ingestControllers.delete(pendingId)
        })
    }
  }

  removeAttachment = (id: string) => {
    const controller = this.ingestControllers.get(id)
    if (controller) {
      controller.abort()
      this.ingestControllers.delete(id)
    }
    this.textAttachmentBytes.delete(id)
    this.setState((prev) => ({ attachments: prev.attachments.filter((a) => a.id !== id) }))
  }

  // ------------------------------------------------- Phase 3: pane surface + focus

  isAnyModalOpen = (): boolean =>
    !!this.state.fileModal || !!this.state.sessionPanelOpen || !!this.state.sessionRenameId || !!this.state.actionsMenuOpen || !!this.state.enginePickerOpen

  getComposerTextarea = (): HTMLTextAreaElement | null =>
    (this.surfaceRef.current && this.surfaceRef.current.querySelector('textarea.chat-input')) as HTMLTextAreaElement | null

  focusComposerIfAllowed = (): boolean => {
    if (!this.mounted) return false
    if (this.props.ui && this.props.ui.sidebarTab !== 'AiChat') return false
    if (this.isAnyModalOpen()) return false
    const el = this.getComposerTextarea()
    if (!el || !el.getClientRects().length) return false
    el.focus()
    return true
  }

  // One-shot consume of the tab-click focus request. Reads the Redux store
  // directly (not props) so a callback scheduled before a React commit that
  // is being held back still sees the live epoch and refuses to fire.
  consumeFocusRequest = () => {
    if (!this.mounted) return
    const ui: any = (store.getState() as any)?.ui
    if (!ui) return
    const req = ui.aiChatFocusRequest || 0
    if (req <= this.lastConsumedFocusRequest) return
    this.lastConsumedFocusRequest = req
    const epoch = ui.aiChatFocusRequestEpoch || 0
    if (ui.sidebarTab !== 'AiChat' || epoch !== (ui.sidebarTabEpoch || 0)) return
    this.pendingFocus = { req, epoch }
    // First mount (antd lazy-mounts the pane) can beat layout: the textarea
    // may have no client rects on the first tick. Retry a few frames while
    // the pending request stays valid instead of dropping the focus.
    const attemptFocus = (attempt: number) => {
      if (!this.pendingFocus || this.pendingFocus.req !== req) return
      const live: any = (store.getState() as any)?.ui
      if (!live || live.sidebarTab !== 'AiChat' || (live.sidebarTabEpoch || 0) !== epoch) { this.pendingFocus = null; return }
      if (this.isAnyModalOpen()) { this.pendingFocus = null; return }
      if (this.focusComposerIfAllowed()) { this.pendingFocus = null; return }
      if (attempt >= 8) { this.pendingFocus = null; return }
      setTimeout(() => attemptFocus(attempt + 1), 50)
    }
    setTimeout(() => attemptFocus(0), 0)
  }

  clearSendFocusIntent = () => {
    this.sendFocusIntent = null
    if (this.sendFocusListenerBound) {
      document.removeEventListener('focusin', this.onDocFocusIn, true)
      this.sendFocusListenerBound = false
    }
  }

  onDocFocusIn = (e: FocusEvent) => {
    if (!this.sendFocusIntent) return
    if (e.target === this.getComposerTextarea()) return
    this.clearSendFocusIntent()
  }

  beginSendFocusIntent = (runSeq: number) => {
    this.clearSendFocusIntent()
    const ui: any = (store.getState() as any)?.ui
    this.sendFocusIntent = { id: ++this.sendIntentSeq, runSeq, tabEpoch: ui?.sidebarTabEpoch || 0, baseSessionId: this.activeSessionId || null, ownSessionId: null }
    document.addEventListener('focusin', this.onDocFocusIn, true)
    this.sendFocusListenerBound = true
  }

  maybeRefocusAfterSend = () => {
    const intent = this.sendFocusIntent
    if (!intent) return
    this.clearSendFocusIntent()
    if (!this.mounted) return
    const ui: any = (store.getState() as any)?.ui
    if (!ui || ui.sidebarTab !== 'AiChat' || (ui.sidebarTabEpoch || 0) !== intent.tabEpoch) return
    if (this.runSeq !== intent.runSeq) return
    if (this.pendingFocus) return
    if (this.isAnyModalOpen()) return
    this.focusComposerIfAllowed()
  }

  isPaneEventAllowed = (e: React.SyntheticEvent, kind: 'paste' | 'drop'): boolean => {
    const surface = this.surfaceRef.current
    const target = e.target as Element | null
    if (!surface || !target || !surface.contains(target as Node)) return false
    if (this.isAnyModalOpen()) return false
    const el = target as HTMLElement
    if (el.isContentEditable) return false
    const editable = el.closest ? el.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],.CodeMirror') : null
    if (kind === 'paste') return !editable
    // drop: the composer textarea itself accepts file drops (existing
    // behaviour); every other editable (hidden file input, CodeMirror,
    // search/rename fields) keeps its native handling.
    if (!editable) return true
    return el.tagName === 'TEXTAREA' && el.classList.contains('chat-input')
  }

  onSurfaceClick = (e: React.MouseEvent) => {
    // Explicit click on inert pane area focuses the composer (Telegram-style:
    // owner UAT 2026-12-21 — click empty pane then type). Controls keep
    // their own clicks; any open modal/popover state blocks the focus.
    if (this.isAnyModalOpen()) return
    const target = e.target as Element | null
    if (!target || !this.surfaceRef.current || !this.surfaceRef.current.contains(target as Node)) return
    // Transcript clicks are not inert pane clicks: selecting/copying message
    // text must keep working on the selection, not jump into the composer.
    if (target.closest && target.closest('.ai-conversation')) return
    const selection = typeof window !== 'undefined' ? window.getSelection() : null
    if (selection && !selection.isCollapsed && selection.toString()) return
    if (target.closest && target.closest('button, a, input, textarea, select, [contenteditable], .ant-dropdown, .ant-popover, .ant-modal, .CodeMirror')) return
    this.focusComposerIfAllowed()
  }

  onPanePaste = (e: React.ClipboardEvent) => {
    if (!this.isPaneEventAllowed(e, 'paste')) return
    const items = e.clipboardData && (e.clipboardData as any).items
    if (!items) return
    const files: File[] = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.kind === 'file') {
        const f = it.getAsFile()
        if (f) files.push(f)
      }
    }
    if (!files.length) return
    e.preventDefault()
    const pastedText = e.clipboardData.getData('text/plain')
    this.addAttachmentFiles(files)
    if (pastedText) {
      // outside the composer there is no selection: append at the end,
      // same mixed-clipboard semantics as the composer paste path
      this.setState((prev) => ({ aiPromptText: prev.aiPromptText + pastedText }))
    }
    this.focusComposerIfAllowed()
  }

  onPaneDragOver = (e: React.DragEvent) => {
    const types = e.dataTransfer && e.dataTransfer.types
    if (!types || !Array.from(types).includes('Files')) return
    if (!this.isPaneEventAllowed(e, 'drop')) return
    e.preventDefault()
    if (!this.state.dragOver) this.setState({ dragOver: true })
  }

  onPaneDragLeave = (e: React.DragEvent) => {
    const related = e.relatedTarget as Node | null
    if (related && this.surfaceRef.current && this.surfaceRef.current.contains(related)) return
    if (this.state.dragOver) this.setState({ dragOver: false })
  }

  onPaneDrop = (e: React.DragEvent) => {
    const types = e.dataTransfer && e.dataTransfer.types
    if (!types || !Array.from(types).includes('Files')) return
    if (this.state.dragOver) this.setState({ dragOver: false })
    if (!this.isPaneEventAllowed(e, 'drop')) return
    e.preventDefault()
    this.addAttachmentFiles(Array.from(e.dataTransfer.files || []))
    this.focusComposerIfAllowed()
  }

  onComposerPaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData && (e.clipboardData as any).items
    if (!items) return
    const files: File[] = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.kind === 'file') {
        const f = it.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length) {
      const pastedText = e.clipboardData.getData('text/plain')
      const textarea = e.currentTarget as HTMLTextAreaElement
      e.preventDefault()
      if (pastedText) {
        const current = this.state.aiPromptText
        const start = textarea.selectionStart == null ? current.length : textarea.selectionStart
        const end = textarea.selectionEnd == null ? start : textarea.selectionEnd
        const next = current.slice(0, start) + pastedText + current.slice(end)
        const cursor = start + pastedText.length
        this.setState({ aiPromptText: next }, () => {
          textarea.focus()
          textarea.setSelectionRange(cursor, cursor)
        })
      }
      // A mixed clipboard keeps both routes: file items become chips, plain
      // text is inserted at the current composer selection.
      this.addAttachmentFiles(files)
    }
  }

  canSendNow = (): boolean => {
    if (!this.hydrated || this.running || this.activeUiRunSeq != null || !!this.sessionTransitionReserved) return false
    const atts = this.state.attachments
    if (atts.some((a) => a.status === 'pending')) return false
    return this.state.aiPromptText.trim() !== '' || atts.some((a) => a.status === 'ready')
  }

  chooseFreeTier = () => {
    this.dismissDebugProviderChoice()
    if (this.props.updateConfig) {
      // the tier is explicit: "free" here must not inherit a PRO tier left
      // over in config from a previous selection
      this.props.updateConfig({ aiProvider: 'uivision', uivisionTier: 'free', shareUsageStatistics: true })
    }
    this.setState({ freeTierJustChosen: true })
  }

  // one-time AI setup choice, shown until the user picks the free tier here
  // or a provider in Settings > AI (both save config.aiProvider). Doubles as
  // the privacy consent for the free tier — see isFreeTierConsentPending.
  renderProviderChoice = () => (
    <div className="ai-welcome">
      <div className="ai-setup-card">
        {this.state.debugProviderChoice && <Button size="small" onClick={this.dismissDebugProviderChoice}>{t('aiChat.closePreview')}</Button>}
        <p>
          <strong>{t('aiChat.providerTitle')}</strong>
        </p>
        <p>
          {t('aiChat.providerBody1')}
        </p>
        <p>
          {t('aiChat.providerBody2')}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', margin: '10px 0' }}>
          <Button type="primary" onClick={this.chooseFreeTier} style={{ height: 'auto', whiteSpace: 'normal', padding: '8px 15px' }}>
            {t('aiChat.useFree')}
          </Button>
          <Button onClick={this.openAiSettings} style={{ height: 'auto', whiteSpace: 'normal', padding: '8px 15px' }}>{t('aiChat.useOwn')}</Button>
        </div>
        <p>{t('aiChat.providerFooter')}</p>
      </div>
    </div>
  )

  // empty-chat welcome: what the assistant does, one-click example prompts,
  // and — if the configured provider has no API key yet — a setup hint shown
  // BEFORE the first send can fail on the missing key
  renderWelcome = () => {
    const providerConfig = getAIProviderConfig()
    const needsApiKey = providerConfig.provider !== 'local' && !providerConfig.apiKey

    // context-aware starter prompts: with a macro loaded the chips work ON
    // that macro (fix / explain / extend); without one they show what the
    // assistant can create. Clicking sends directly.
    const { editing } = this.props
    const src = editing && editing.meta ? editing.meta.src : null
    const hasCommands = !!(editing && editing.commands && editing.commands.length)
    const macroLoaded = !!(src || hasCommands)
    const macroName = src && src.name ? src.name : 'unsaved macro'

    // did the loaded macro's last run fail? (same per-macro status the file
    // tree and status bar use)
    const extra = src && src.id && this.props.macrosExtra ? this.props.macrosExtra[src.id] : null
    const lastRunFailed = !!(extra && (extra.status === MacroResultStatus.Error || extra.status === MacroResultStatus.ErrorInSub))
    const logs = this.props.logs || []
    const lastError = logs
      .slice()
      .reverse()
      .find((log: any) => log.type === 'error' && !(log.options && log.options.ignored))
    const lastErrorText = lastError && typeof lastError.text === 'string' ? lastError.text : null

    const creationPrompts = [
      {
        label: t('chip.searchWiki'),
        prompt: 'Search Wikipedia for "Solar cell".'
      },
      {
        label: t('chip.extractStars'),
        prompt:
          'Extract the star count from https://github.com/A9T9/RPA and save it to a csv file with a date/time stamp.'
      },
      {
        label: t('chip.fillForm'),
        prompt:
          'Fill out the Ui.Vision contact form with funny test data and submit it. Use subject [AI Test] so the team can filter these out.'
      },
      {
        label: t('chip.downloadXModules'),
        prompt: 'Download the 3 Ui.Vision XModules (Win, Mac, Linux) from https://ui.vision/rpa/x/download'
      },
      {
        label: t('chip.runOcr'),
        prompt: 'Go to ocr.space and run OCR on https://ui.vision/content/images/ui.vision.logo2.webp'
      },
      {
        label: t('chip.whatCanYou'),
        prompt: 'What kinds of tasks can you automate for me? Give a few concrete examples.'
      }
    ]

    const examplePrompts = macroLoaded
      ? [
          lastRunFailed
            ? {
                label: t('chip.fixLastError', { name: macroName }),
                prompt: `My macro "${macroName}" failed${lastErrorText ? ` with this error:\n${lastErrorText}` : ''}.\n\nPlease fix the current macro.`
              }
            : {
                label: t('chip.runAgain', { name: macroName }),
                runAgain: true
              },
          {
            label: t('chip.explainMacro'),
            prompt: 'Explain what the current macro does, step by step, in simple terms.'
          },
          // keep one creation example so "build something new" stays visible —
          // randomly drawn from the pool (minus the informational last entry)
          creationPrompts[Math.floor(this.welcomeChipSeed * (creationPrompts.length - 1))]
        ]
      : creationPrompts

    return (
      <div className="ai-welcome">
        {this.state.freeTierJustChosen ? (
          <p>
            <strong>{t('aiChat.welcomeReady1')}</strong> {t('aiChat.welcomeReady2')}
          </p>
        ) : null}
        <p>
          {t('aiChat.welcomeIntro')}
        </p>
        <div className="ai-example-prompts">
          {examplePrompts.map((p: { label: string; prompt?: string; disabled?: boolean; runAgain?: boolean }) => (
            <button
              key={p.label}
              className="ai-example-prompt"
              disabled={!!p.disabled}
              onClick={() => p.runAgain ? window.dispatchEvent(new Event('uiv-play-current-macro')) : this.send(p.prompt || p.label, undefined, undefined, { origin: 'user' })}
            >
              {p.label}
            </button>
          ))}
        </div>
        {needsApiKey ? (
          <p className="ai-key-hint">
            {t('aiChat.keyHint', { provider: providerConfig.label })}{' '}
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault()
                this.openAiSettings()
              }}
            >
              {t('aiChat.openAiSettings')}
            </a>
            .
          </p>
        ) : null}
      </div>
    )
  }

  restoreFileChipFocus = () => {
    const targetId = this.fileModalAttachId
    const captured = this.fileChipFocusReturn
    const target = (targetId ? document.querySelector(`[data-attach-id="${targetId}"]`) : null) ||
      (captured && captured.isConnected ? captured : null) ||
      document.querySelector('.chat-footer textarea') || this.conversationRef.current
    if (target instanceof HTMLElement) target.focus()
    this.fileChipFocusReturn = null
    this.fileModalAttachId = null
  }

  renderSessionPanel = () => {
    const busy = this.state.processRunning || this.state.sessionTransition
    return (
      <>
        <Modal
          open={this.state.sessionPanelOpen}
          title={t('aiChat.sessionListTitle')}
          footer={null}
          width={520}
          onCancel={() => this.setState({ sessionPanelOpen: false })}
          destroyOnClose={false}
        >
          <div className="ai-session-panel">
            <Button type="primary" disabled={busy} onClick={this.newChat}>{t('aiChat.sessionNew')}</Button>
            {this.state.sessionListLoading && this.state.sessionList.length === 0 ? <p>{t('common.loading')}</p> : null}
            {this.state.sessionListError ? (
              <div className="ai-session-error" role="alert">
                <span>{t('aiChat.sessionLoadFailed')}</span>
                <Button size="small" onClick={() => this.loadSessionPage(true)}>{t('aiChat.sessionRetry')}</Button>
              </div>
            ) : null}
            {!this.state.sessionListLoading && !this.state.sessionListError && this.state.sessionList.length === 0 ? <p>{t('aiChat.sessionEmpty')}</p> : null}
            <div className="ai-session-list">
              {this.state.sessionList.map((meta: any) => {
                const isActive = meta.id === this.activeSessionId
                return (
                  <div className={`ai-session-row${isActive ? ' active' : ''}`} key={meta.id}>
                    <button
                      type="button"
                      className="ai-session-select"
                      title={meta.title}
                      aria-label={`${meta.title}${isActive ? `, ${t('aiChat.sessionCurrent')}` : ''}`}
                      disabled={busy || isActive}
                      onClick={() => this.switchSession(meta.id)}
                    >
                      <span className="ai-session-title">{meta.title || t('aiChat.sessionUntitled')}</span>
                      <span className="ai-session-meta">{meta.status === 'interrupted' ? t('aiChat.sessionInterrupted') : new Date(meta.updatedAt || meta.createdAt || 0).toLocaleString()}</span>
                    </button>
                    <div className="ai-session-actions">
                      <Button size="small" aria-label={t('aiChat.sessionRenameAria', { title: meta.title })} disabled={busy} onClick={() => this.beginRenameSession(meta)}>{t('aiChat.sessionRename')}</Button>
                      <Button size="small" aria-label={t('aiChat.sessionExportMdAria', { title: meta.title })} onClick={() => this.exportStoredSession(meta.id, 'md')}>{t('aiChat.sessionExportMd')}</Button>
                      <Button size="small" aria-label={t('aiChat.sessionExportJsonAria', { title: meta.title })} onClick={() => this.exportStoredSession(meta.id, 'json')}>{t('aiChat.sessionExportJson')}</Button>
                      <Popconfirm
                        title={t('aiChat.sessionDeleteConfirm')}
                        okText={t('aiChat.sessionDeleteConfirmOk')}
                        cancelText={t('aiChat.sessionDeleteConfirmCancel')}
                        onConfirm={() => this.deleteStoredSession(meta.id)}
                        disabled={busy}
                      >
                        <Button size="small" danger disabled={busy} aria-label={t('aiChat.sessionDeleteAria', { title: meta.title })}>{t('aiChat.sessionDelete')}</Button>
                      </Popconfirm>
                    </div>
                  </div>
                )
              })}
            </div>
            {this.state.sessionListHasMore ? (
              <Button className="ai-session-load-more" loading={this.state.sessionListLoading} onClick={() => this.loadSessionPage(false)}>{t('aiChat.sessionLoadMore')}</Button>
            ) : null}
          </div>
        </Modal>
        <Modal
          open={!!this.state.sessionRenameId}
          title={t('aiChat.sessionRenamePrompt')}
          okText={t('common.save')}
          cancelText={t('common.cancel')}
          onOk={this.confirmRenameSession}
          onCancel={this.cancelRenameSession}
          confirmLoading={this.state.sessionTransition}
          destroyOnClose={false}
        >
          <Input
            autoFocus
            maxLength={120}
            value={this.state.sessionRenameValue}
            onChange={event => this.setState({ sessionRenameValue: event.target.value })}
            onPressEnter={this.confirmRenameSession}
            aria-label={t('aiChat.sessionRenamePrompt')}
          />
        </Modal>
      </>
    )
  }

  render() {
    const pendingTurn = this.state.activeMeta && this.state.activeMeta.pendingTurn
    const showInterrupted = this.state.activeMeta && this.state.activeMeta.status === 'interrupted' && pendingTurn
    return (
      <>
        <div
          className="ai-chat-surface"
          ref={this.surfaceRef}
          onClick={this.onSurfaceClick}
          onPaste={this.onPanePaste}
          onDragOver={this.onPaneDragOver}
          onDragLeave={this.onPaneDragLeave}
          onDrop={this.onPaneDrop}
        >
        <div className="ai-chat">
          <div className="ai-session-bar">
            <button
              type="button"
              className="ai-session-bar-button"
              aria-label={t('aiChat.sessionBarAria', { title: this.state.activeMeta ? this.state.activeMeta.title : t('aiChat.sessionUntitled') })}
              title={this.state.activeMeta ? this.state.activeMeta.title : t('aiChat.sessionUntitled')}
              onClick={this.openSessionPanel}
            >
              <span className="ai-session-bar-title">{this.state.activeMeta ? this.state.activeMeta.title : t('aiChat.sessionUntitled')}</span>
            </button>
            {this.state.sessionTransition ? <span className="ai-session-transition" role="status">{t('common.loading')}</span> : null}
          </div>
          <div ref={this.conversationRef} className="ai-conversation" onScroll={this.onConversationScroll}>
            {(this.state.debugProviderChoice || isFreeTierConsentPending(this.props.config))
              ? this.renderProviderChoice()
              : this.state.conversation.length === 0
                ? this.renderWelcome()
                : null}
            {!this.state.debugProviderChoice && this.state.conversation.map((item, i) => {
              return (
                <div className="ai-conversation-item" key={i}>
                  <div
                    className={`${item.sender === 'Error' ? 'sender-error' : item.sender === 'You' ? 'sender-you' : item.sender === 'AI' ? 'sender-ai' : 'sender-action'}`}
                  >
                    <span className="sender">{`${SENDER_LABELS[item.sender] || item.sender}: `}</span>
                    {item.sender === 'AI' ? renderInlineMarkdown(item.message) : item.message}
                    {/* shortcut into the AI settings tab: missing/invalid API
                        key errors, missing local model name, and the loop-limit
                        notice (the max-loops setting lives there too) */}
                    {(item.sender === 'Error' && /API key|model name/i.test(item.message)) ||
                    /Loop Limit Reached/i.test(item.message) ? (
                      <a
                        href="#"
                        style={{ marginLeft: '6px' }}
                        onClick={(e) => {
                          e.preventDefault()
                          this.openAiSettings()
                        }}
                      >
                        {t('aiChat.openAiSettingsLink')}
                      </a>
                    ) : null}
                    {/* AI PRO upsell under the daily-limit error — the one
                        moment the user is guaranteed to be looking. The log
                        keeps the plain error; the clickable pitch lives here. */}
                    {item.sender === 'Error' && /Daily free AI limit|E703/i.test(item.message) ? (
                      <div className="ai-pro-banner">
                        {t('aiChat.proBanner')}{' '}
                        <a href="https://go.ui.vision/?help=aipro" target="_blank" rel="noreferrer">
                          AI PRO
                        </a>
                        .
                      </div>
                    ) : null}
                  </div>
                  {item.sender === 'Error' && /XModule|native.*host|local OCR/i.test(item.message) && <div>
                    <Button onClick={() => openSettings('desktop-automation')}>{t('aiChat.installXModule')}</Button>
                    <Button onClick={async () => { const available = await isXModuleOcrAvailable(true); this.addConversation('AI', available ? t('aiChat.ocrAvailable') : t('aiChat.ocrUnavailable')); }}>{t('aiChat.checkAgain')}</Button>
                  </div>}
                  {/* the vision image a save_element_image / save_relative_image
                      step just created — the file name alone hides a wrong
                      crop, and this is the moment the user can catch it */}
                  {item.image ? (
                    <div className="ai-vision-image">
                      <button
                        type="button"
                        className="ai-image-open-button"
                        aria-label={t('aiChat.imageTitle')}
                        title={t('aiChat.imageTitle')}
                        onClick={() => openImageFullSize(item.image!.dataUrl)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                            e.preventDefault()
                            openImageFullSize(item.image!.dataUrl)
                          }
                        }}
                      >
                        <img src={item.image.dataUrl} style={visionImageStyle(item.image)} alt={item.message} />
                      </button>
                    </div>
                  ) : null}
                  {/* user attachments, seq order: images inline (same tab-
                      full-size affordance as vision crops), text files as a
                      chip that opens a scrollable content modal */}
                  {item.attachments && item.attachments.length ? (
                    <div className="ai-message-attachments">
                      {item.attachments.map((a) =>
                        a.kind === 'image' && a.dataUrl ? (
                          <button
                            key={a.id}
                            type="button"
                            className="ai-image-open-button"
                            data-attach-id={a.id}
                            aria-label={t('aiChat.attachImageOpenAria', { name: a.name })}
                            title={t('aiChat.imageTitle')}
                            onClick={() => openImageFullSize(a.dataUrl!)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
                                e.preventDefault()
                                openImageFullSize(a.dataUrl!)
                              }
                            }}
                          >
                            <img
                              className="ai-message-attach-image"
                              src={a.dataUrl}
                              width={a.width || undefined}
                              height={a.height || undefined}
                              alt={a.name}
                            />
                          </button>
                        ) : (
                          <button
                            key={a.id}
                            className="ai-message-attach-file"
                            data-attach-id={a.id}
                            aria-label={t('aiChat.attachFileChipAria', { name: a.name })}
                            onClick={(ev) => {
                              this.fileChipFocusReturn = ev.currentTarget
                              this.fileModalAttachId = a.id
                              this.setState({ fileModal: { name: a.name, content: a.content || '', attachId: a.id } })
                            }}
                          >
                            <span className="ai-attach-file-name">{a.name}</span>
                            <span className="ai-attach-file-meta">{fileMetaLabel(a)}</span>
                          </button>
                        )
                      )}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
          {showInterrupted ? (
            <div className="ai-session-interrupted" role="status">
              <span>{t('aiChat.sessionInterrupted')}</span>
              <Button size="small" disabled={this.state.restoredPending} onClick={this.restoreInterruptedPrompt}>
                {this.state.restoredPending ? t('aiChat.sessionRestored') : t('aiChat.sessionRestorePrompt')}
              </Button>
              <Button size="small" onClick={this.dismissInterruptedPrompt}>{t('aiChat.sessionDismissPending')}</Button>
            </div>
          ) : null}
          {this.state.processRunning ? (
            <div className="ai-status-bar">
              <span className="ai-status-spinner" />
              <span className="ai-status-text">{this.state.statusText || t('aiChat.working')}</span>
            </div>
          ) : null}
        </div>
        <div className="chat-footer">
          <input
            ref={(el) => { this.attachFileInput = el }}
            type="file"
            multiple
            accept={ATTACH_ACCEPT}
            style={{ display: 'none' }}
            onChange={(e) => {
              const files = Array.from(e.target.files || [])
              this.addAttachmentFiles(files)
              e.target.value = '' // allow re-picking the same file
            }}
          />
          {this.state.attachments.length ? (
            <div className="ai-attach-chips" aria-live="polite">
              {this.state.attachments.map((a) => (
                <div key={a.id} className={`ai-attach-chip ${a.status}`} title={a.name}>
                  {a.kind === 'image' && a.dataUrl ? (
                    <img className="ai-attach-thumb" src={a.dataUrl} alt={a.name} />
                  ) : (
                    <span className="ai-attach-thumb ai-attach-file-icon">{FILE_CHIP_GLYPH}</span>
                  )}
                  <span className="ai-attach-chip-body">
                    {a.status === 'pending' ? (
                      <span className="ai-attach-chip-name">{t('aiChat.attachPending', { name: a.name })}</span>
                    ) : (
                      <span className="ai-attach-chip-name">{a.name}</span>
                    )}
                    {a.size != null ? <span className="ai-attach-chip-size">{formatSize(a.size)}</span> : null}
                  </span>
                  <Button
                    className="ai-attach-chip-remove"
                    shape="circle"
                    size="small"
                    type="text"
                    aria-label={t('aiChat.attachChipRemoveAria', { name: a.name })}
                    onClick={() => this.removeAttachment(a.id)}
                  >
                    ×
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
          <Input.TextArea
            className="chat-input"
            aria-label={t('aiChat.composerAria')}
            placeholder={t('aiChat.composerPlaceholder')}
            autoSize={{ minRows: 1, maxRows: 6 }}
            value={this.state.aiPromptText}
            onChange={(e) => this.setState({ aiPromptText: e.target.value })}
            onPaste={this.onComposerPaste}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter inserts a newline
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                this.send(undefined, undefined, undefined, { origin: 'user' })
              }
            }}
          />
          <div className="chat-actions">
            <Dropdown trigger={['click']} placement="topLeft" onOpenChange={(open) => this.setState({ actionsMenuOpen: open })} menu={{
              items: [
                { key: 'attach', label: (<Tooltip title={t('aiChat.attachTooltip')}><span>{t('aiChat.attachMenuItem')}</span></Tooltip>) },
                { key: 'new', label: this.state.processRunning ? t('aiChat.newChatRunning') : t('aiChat.newChat'), disabled: !this.state.isHydrated },
                { key: 'clear', label: t('aiChat.clearChat'), disabled: !this.state.isHydrated || this.state.conversation.length === 0 }
              ],
              onClick: ({ key }) => {
                if (key === 'attach' && this.attachFileInput) this.attachFileInput.click()
                if (key === 'new') this.newChat()
                if (key === 'clear') this.clearChat()
              }
            }}>
              <Button
                className="new-chat-button"
                shape="circle"
                type="text"
                aria-label={t('aiChat.chatActionsAria')}
              >
                <FontAwesomeIcon icon={faPlus} />
              </Button>
            </Dropdown>
            <div className="chat-model-control">
              {!this.state.debugProviderChoice && !isFreeTierConsentPending(this.props.config) && <AIEnginePicker config={this.props.config} updateConfig={this.props.updateConfig} disabled={this.state.processRunning} onOpenChange={(open: boolean) => this.setState({ enginePickerOpen: open })} />}
            </div>
            {this.state.processRunning ? (
              <Tooltip title={t('aiChat.stopTitle')}>
                <Button aria-label={t('aiChat.stopTitle')} className="send-button stop" shape="circle" type="primary" danger onClick={this.stop}>
                  <FontAwesomeIcon icon={faStop} />
                </Button>
              </Tooltip>
            ) : (
              <Tooltip title={t('aiChat.sendTitle')}>
                <Button
                  className="send-button"
                  aria-label={t('aiChat.send')}
                  shape="circle"
                  type="primary"
                  disabled={!this.canSendNow()}
                  onClick={() => {
                    this.send(undefined, undefined, undefined, { origin: 'user' })
                  }}
                >
                  <FontAwesomeIcon icon={faArrowUp} />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>
        {this.state.dragOver ? (
          <div className="ai-attach-drop-overlay" role="status">{t('aiChat.attachDropOverlay')}</div>
        ) : null}
        </div>
        {this.renderSessionPanel()}
        <Modal
          open={!!this.state.fileModal}
          title={this.state.fileModal ? this.state.fileModal.name : ''}
          focusTriggerAfterClose={false}
          afterClose={this.restoreFileChipFocus}
          onCancel={() => this.setState({ fileModal: null })}
          footer={null}
          width={520}
        >
          {this.state.fileModal ? (
            <pre className="ai-attach-file-content" tabIndex={0}>{this.state.fileModal.content}</pre>
          ) : null}
        </Modal>
      </>
    )
  }
}

export default connect(
  (state: State) => ({
    status: state.status,
    config: state.config,
    editing: state.editor.editing,
    ui: state.ui,
    logs: state.logs,
    macrosExtra: state.editor.macrosExtra
  }),
  (dispatch: Dispatch) => bindActionCreators({ ...actions, ...simpleActions }, dispatch)
)(AiChat)
