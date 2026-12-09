import AIEnginePicker from '@/components/ai_engine_picker'
import { isXModuleOcrAvailable } from '@/modules/ocr'
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { State } from '@/reducers/state'
import './ai-chat.scss'
import { ConversationAttachment, ConversationImage, ConversationItem, Sender } from './ai_conversation'
import { registerChatForBridge, getChatEventSink } from './bridge_hook'
import { CallbackRunTracker, type CallbackRunEntry, type CallbackTerminalKind } from './callback_run_tracker'
import { ATTACH_ACCEPT, ATTACH_MAX_FILES, ATTACH_MAX_TOTAL_TEXT_BYTES, formatSize, ingestDataUrlImage, ingestFile } from './attachments'
import { buildCanonical, enqueueStorageOp, isQuotaError, readStoredCanonical, writeStoredCanonical, type CanonicalConversation } from './chat_persist'
import { type HistorySnapshot, type SettledEvent } from '@/services/ai/macro_agent/service'

import { getVarsInstance } from '@/common/variables'
import { captureScreenShot } from '@/modules/helper'
import { getAIProviderConfig } from '@/services/ai/computer_use/service'
import { isFreeTierConsentPending } from '@/services/ai/uivision_free_tier'
import { MacroAgentService } from '@/services/ai/macro_agent/service'
import { ComputerUseMessageType } from '@/services/ai/computer_use/model'
import { MacroResultStatus } from '@/services/kv_data/macro_extra_data'
import { Button, Dropdown, Input, message, Modal, Tooltip } from 'antd'
import { t } from '@/i18n'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
// Deep-path imports keep webpack from bundling the whole icon set (tree-shaking
// is disabled by the CommonJS babel transform in webpack.prod.config.js)
import { faArrowUp } from '@fortawesome/free-solid-svg-icons/faArrowUp'
import { faStop } from '@fortawesome/free-solid-svg-icons/faStop'
import { faPlus } from '@fortawesome/free-solid-svg-icons/faPlus'
import { openSettings } from '@/ext/common/tab'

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
    fileModal: null,
    isHydrated: false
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
      send: (p: string, attachments?: ConversationAttachment[], callbackRunId?: string) => this.send(p, attachments, callbackRunId),
      newChat: this.newChat,
      transcript: () => this.state.conversation,
      running: () => this.state.processRunning,
      stop: this.stop,
      deliverPeerNote: this.deliverPeerNote,
    })
  }

  componentWillUnmount() {
    this.mounted = false
    window.removeEventListener('hashchange', this.onDebugHashChange)
    window.removeEventListener('pagehide', this.onPageHide)
    if (this.saveTimer) clearTimeout(this.saveTimer)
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

  // ------------------------------------------------------------ hydrate

  hydrateConversation = async () => {
    try {
      const stored = await readStoredCanonical()
      if (stored) {
        // let importHistory decide (any shape — wrong versions must still
        // toast the fallback, fallback row 1)
        const service = this.getMacroAgentService()
        const outcome = await service.importHistory(stored, service.currentSamplingKey())
        if (outcome.status !== 'empty' && Array.isArray(stored.uiItems)) {
          // Only images that passed scheme + real decode validation in
          // importHistory may be rendered; raw canonical bytes are untrusted.
          const images = outcome.images || {}
          const items: ConversationItem[] = []
          for (const it of stored.uiItems) {
            if (!it || typeof it.sender !== 'string' || typeof it.message !== 'string') continue
            // image refs resolve through the canonical images map (dims live
            // there — never NaN); refs whose image died in validation are
            // dropped (the fallback toast already told the user)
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
          if (items.length) this.setState({ conversation: items })
        }
        // fallback toast applies to EVERY non-clean outcome — including the
        // terminal row-1 empty (wrong version / unparsable), whose toastKey
        // used to be swallowed here and left the user without any signal
        if (outcome.toastKey) {
          // the only toast key importHistory produces (literal — the i18n
          // audit verifies literal keys only)
          message.info(t('aiChat.attachHydrateFallback'))
        }
      }
    } catch (e) {
      // hydrate must NEVER block sending — an empty chat still works
    }
    this.committedSnapshot = this.getMacroAgentService().exportHistorySnapshot()
    this.hydrated = true
    if (this.mounted) {
      await new Promise<void>((resolve) => this.setState({ isHydrated: true }, resolve))
    }
    this.resolveReady()
  }

  // "Open AI settings" links: settings live on the options page — one
  // surface for sidebar and IDE alike
  openAiSettings = () => {
    this.dismissDebugProviderChoice()
    openSettings('ai')
  }

  componentDidUpdate(prevProps: AiChatStateProps, prevState: AiChatState) {
    this.maybeConsumePrefill()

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
  send = async (prompt_?: string, attachmentsOverride?: ConversationAttachment[], callbackRunId?: string): Promise<'accepted' | 'accepted:no-run' | 'rejected:loading' | 'rejected:running' | 'rejected:empty' | 'rejected:pending' | 'rejected:consent' | 'rejected'> => {
    const prompt = (prompt_ != null ? prompt_ : this.state.aiPromptText)
    const atts = attachmentsOverride || this.state.attachments
    const text = typeof prompt === 'string' ? prompt : ''
    const readyAtts = atts.filter((a) => a.status === 'ready')

    // MUTABLE-REF reserve (rev6): this.running is an instance flag, not
    // state — two send() calls in the same tick resolve exactly one winner
    // (setState is batched and would let both through)
    if (!this.hydrated) return 'rejected:loading'
    if (this.running) return 'rejected:running'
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
    // resolve NOW — the turn continues in the background (settled event saves)
    return 'accepted'
  }

  stop = () => {
    // terminal state machine (F1): stopped lands BEFORE the running flags
    // drop, so a later settle of this runId cannot overwrite it with done.
    // Emits immediately — persistence of an abandoned run is nobody's news.
    this.markTerminal(this.activeUiRunSeq, 'stopped')
    this.running = false
    this.setState({ processRunning: false, statusText: '' })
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
  newChat = async () => {
    if (!this.hydrated) await this.readyPromise
    if (!this.mounted) return
    // terminal state machine (F1): stopped lands BEFORE the generation bump /
    // handle clears, exactly like the Stop button. Emits immediately — an
    // abandoned run's persistence is nobody's news.
    this.markTerminal(this.activeUiRunSeq, 'stopped')
    this.running = false
    this.activeHistoryTurnId = null
    this.activeUiRunSeq = null
    this.turnRunSeq.clear()
    this.cancelPendingAttachments()
    this.runSeq++
    // producer barrier: every pending debounce/settled save captured before
    // this point is dropped by the generation check before enqueue
    this.saveGeneration++
    const service = this.getMacroAgentService()
    service.createNewChat()
    const resetSnapshot = service.exportHistorySnapshot()
    this.committedSnapshot = resetSnapshot
    const stateCommitted = new Promise<void>((resolve) => this.setState({
      conversation: [],
      processRunning: false,
      aiPromptText: '',
      statusText: '',
      attachments: [],
      fileModal: null
    }, resolve))
    // persist the reset immediately (serial queue — ordered after anything
    // already enqueued; snapshot AFTER createNewChat is the empty history,
    // uiItems empty EXPLICITLY — state has not flushed yet in this event)
    this.commitSave(resetSnapshot, this.saveGeneration, [])
    await stateCommitted
  }

  // wipe only the visible transcript — the agent keeps its session/context
  // (unlike newChat, which starts a fresh conversation with the model)
  clearChat = async () => {
    if (!this.hydrated) await this.readyPromise
    if (!this.mounted) return
    // producer barrier + immediate save of the post-clear canonical: uiItems
    // empty, serviceMessages kept — reopening shows an empty transcript while
    // the agent still remembers (documented difference from newChat)
    this.saveGeneration++
    const stateCommitted = new Promise<void>((resolve) => this.setState({
      conversation: [],
      fileModal: null
    }, resolve))
    const service = this.getMacroAgentService()
    const snapshot = this.activeUiRunSeq == null
      ? service.exportHistorySnapshot()
      : (this.committedSnapshot || service.exportHistorySnapshot())
    if (this.activeUiRunSeq == null) this.committedSnapshot = snapshot
    this.commitSave(snapshot, this.saveGeneration, [])
    await stateCommitted
  }

  // ------------------------------------------------------------ persist

  // snapshot-at-emit consumer: the service already captured the history
  // synchronously; wait one macrotask so send()'s success/error handlers run
  // and React commits the turn's LAST items (incl. the catch-path error item),
  // then save — unless the turn was abandoned (runSeq moved) in between.
  handleSettled = (ev: SettledEvent) => {
    const settledRunSeq = this.turnRunSeq.get(ev.turnId)
    const observeSkippedSave = () => { if (settledRunSeq != null) this.observeSave(settledRunSeq, false) }
    if (!this.mounted) { observeSkippedSave(); return }
    // The service snapshot is already committed at emit time. Publish it now
    // so a clearChat racing the React callback can save this exact boundary.
    this.committedSnapshot = ev.snapshot
    const genAtSettle = this.saveGeneration
    setTimeout(() => {
      // Reset/unmount can invalidate this macrotask before commitSave creates
      // its observer. Resolve the tracked terminal explicitly or it waits for
      // a callback that can no longer happen.
      if (!this.mounted || genAtSettle !== this.saveGeneration) { observeSkippedSave(); return }
      // A later turn may already be running. Save this event's exact UI prefix,
      // excluding later in-flight transcript items instead of discarding the
      // earlier settled snapshot.
      const committedItems = this.state.conversation.filter((item) => {
        if (item.historyTurnId != null) return item.historyTurnId <= ev.turnId
        if (item.runSeq != null && settledRunSeq != null) return item.runSeq <= settledRunSeq
        return true
      })
      this.commitSave(ev.snapshot, genAtSettle, committedItems, settledRunSeq != null ? (ok) => this.observeSave(settledRunSeq, ok) : undefined)
    }, 0)
  }

  // the ONLY enqueue path. gen must match the CURRENT producer generation
  // (checked again inside the queued op — a reset enqueues after us).
  // In-flight turn items are EXCLUDED from the snapshot merge (B1a): a
  // message the model may not remember yet never survives a panel close.
  // saveObserver fires exactly once: after the write settles, or with false if
  // a reset/unmount supersedes the queued op. Callback delivery must never wait
  // forever for persistence work that was intentionally skipped.
  commitSave = (snapshot: HistorySnapshot, gen: number, uiItemsOverride?: ConversationItem[], saveObserver?: (ok: boolean) => void) => {
    let saveObserverCalled = false
    const notifySave = (ok: boolean) => {
      if (!saveObserver || saveObserverCalled) return
      saveObserverCalled = true
      saveObserver(ok)
    }
    // A stale/unmounted save must still release an awaiting callback. A later
    // reset owns persistence; this run reports save_failed rather than hanging.
    if (!this.mounted || gen !== this.saveGeneration) { notifySave(false); return }
    // uiItemsOverride: newChat/clearChat call this INSIDE a React event —
    // this.state.conversation is still the PRE-RESET array until the batch
    // flushes, so the reset passes its own empty list explicitly
    const items = uiItemsOverride != null
      ? uiItemsOverride
      : this.activeUiRunSeq != null
        ? this.state.conversation.filter((it) => it.runSeq == null || it.runSeq !== this.activeUiRunSeq)
        : this.state.conversation
    const canonical = buildCanonical(snapshot, items)
    enqueueStorageOp(async () => {
      let ok = false
      try {
        if (gen !== this.saveGeneration) return // reset raced us — notify in finally, reset's save follows
        await writeStoredCanonical(canonical)
        ok = true
      } catch (e) {
        if (isQuotaError(e)) {
          this.quotaTrimAndRetry(gen, 1)
        } else {
          // storage error (not quota) — keep attachments, do not trim in vain
          message.error(t('aiChat.attachSaveFailed'))
        }
      } finally {
        notifySave(ok)
      }
    }).catch(() => { notifySave(false) })
  }

  // Quota fallback: level 1 — trim user-attached images one by one (oldest
  // first; service + uiItems stay in sync via the attachId); level 2 — drop
  // whole oldest turns; then retry ≤2. Exhausted → keep in RAM + toast,
  // NEVER claim persistence.
  quotaTrimAndRetry = (gen: number, attempt: number) => {
    if (!this.mounted || gen !== this.saveGeneration) return
    // Never mutate live provider history while a turn is still producing it.
    // (the save_failed flag is owned by observeSave, not set here)
    if (this.activeUiRunSeq != null) {
      message.error(t('aiChat.attachSaveFailed'))
      return
    }
    if (attempt > 2) {
      message.error(t('aiChat.attachSaveFailed'))
      return
    }
    const service = this.getMacroAgentService()
    const trimmedId = service.trimOldestAttachment()
    if (trimmedId) {
      // sync the visible transcript: drop that attachment's chips/refs
      this.setState((prev) => ({
        conversation: prev.conversation.map((it) => {
          if (!it.attachments) return it
          const kept = it.attachments.filter((a) => a.id !== trimmedId)
          return kept.length === it.attachments.length ? it : { ...it, attachments: kept }
        })
      }))
      message.info(t('aiChat.attachQuotaTrimmed'))
    } else {
      // no attachments left — level 2: drop the OLDEST WHOLE service turn,
      // then remove only UI rows carrying the same persisted turn identity.
      const droppedTurnId = service.trimOldestTurnRange()
      if (droppedTurnId == null) {
        message.error(t('aiChat.attachSaveFailed'))
        return
      }
      this.setState((prev) => ({
        conversation: prev.conversation.filter((it) => it.historyTurnId !== droppedTurnId)
      }))
      message.info(t('aiChat.attachQuotaTrimmed'))
    }
    // retry the save with the freshly trimmed live state
    const retry = () => {
      if (!this.mounted) return
      if (gen !== this.saveGeneration) return
      const snapshot = service.exportHistorySnapshot()
      this.committedSnapshot = snapshot
      const canonical = buildCanonical(snapshot, this.state.conversation)
      enqueueStorageOp(async () => {
        if (gen !== this.saveGeneration) return
        try {
          await writeStoredCanonical(canonical)
        } catch (e) {
          if (isQuotaError(e)) this.quotaTrimAndRetry(gen, attempt + 1)
          else message.error(t('aiChat.attachSaveFailed'))
        }
      }).catch(() => {})
    }
    setTimeout(retry, 0)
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

  onComposerDragOver = (e: React.DragEvent) => {
    // only react to real file drags — text selections dropped on the chat
    // must do nothing at all (default behavior inserts them nowhere here)
    const types = e.dataTransfer && e.dataTransfer.types
    if (!types || !Array.from(types).includes('Files')) return
    e.preventDefault()
    this.setState({ dragOver: true })
  }

  onComposerDragLeave = () => {
    this.setState({ dragOver: false })
  }

  onComposerDrop = (e: React.DragEvent) => {
    const types = e.dataTransfer && e.dataTransfer.types
    if (!types || !Array.from(types).includes('Files')) return // text selection — ignore silently
    e.preventDefault()
    this.setState({ dragOver: false })
    const files = Array.from(e.dataTransfer.files || [])
    this.addAttachmentFiles(files)
  }

  canSendNow = (): boolean => {
    if (!this.hydrated || this.running) return false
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
              onClick={() => p.runAgain ? window.dispatchEvent(new Event('uiv-play-current-macro')) : this.send(p.prompt || p.label)}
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

  render() {
    return (
      <>
        <div className="ai-chat">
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
          {this.state.processRunning ? (
            <div className="ai-status-bar">
              <span className="ai-status-spinner" />
              <span className="ai-status-text">{this.state.statusText || t('aiChat.working')}</span>
            </div>
          ) : null}
        </div>
        <div
          className="chat-footer"
          onDragOver={this.onComposerDragOver}
          onDragLeave={this.onComposerDragLeave}
          onDrop={this.onComposerDrop}
        >
          {this.state.dragOver ? (
            <div className="ai-attach-drop-overlay" role="status">{t('aiChat.attachDropOverlay')}</div>
          ) : null}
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
                this.send()
              }
            }}
          />
          <div className="chat-actions">
            <Dropdown trigger={['click']} placement="topLeft" menu={{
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
              {!this.state.debugProviderChoice && !isFreeTierConsentPending(this.props.config) && <AIEnginePicker config={this.props.config} updateConfig={this.props.updateConfig} disabled={this.state.processRunning} />}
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
                    this.send()
                  }}
                >
                  <FontAwesomeIcon icon={faArrowUp} />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>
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
