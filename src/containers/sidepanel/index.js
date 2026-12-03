import { Button, Modal, Tabs, Tooltip, message } from 'antd'
import 'antd/dist/reset.css'
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators } from 'redux'

import { isCVTypeForDesktop } from '@/common/cv_utils'
import { SIDEPANEL_PORT_NAME } from '@/common/ipc/ipc_bg_cs'
import storage from '@/common/storage'
import * as actions from '../../actions'
import * as C from '../../common/constant'
import { cn, delayMs } from '../../common/utils'
import Ext from '@/common/web_extension'
import { getState } from '@/ext/common/global_state'
import { activateTab } from '@/common/tab_utils'
import { FocusArea } from '../../reducers/state'
import { StorageStrategyType, getStorageManager } from '../../services/storage'
import { openSettings } from '@/ext/common/tab'
import { MacroResultStatus } from '../../services/kv_data/macro_extra_data'
import { isScriptPaused, isScriptRunning, onScriptEvent } from '../../modules/script_runner'
import { Player } from '@/common/player'
import { initMcpBridge, emergencyStopMcp } from '@/services/mcp_bridge'
import { initDesktopAppPanelLink } from '@/services/desktop_app/panel_link'
import { renderLogType } from '@/common/macro_log'
import { t } from '@/i18n'
import Controlbar from './components/controlbar'
import MacroSetupDialog from './components/macro_setup_dialog'
import DaSetupDialog from '@/components/da_setup_dialog'
import Files from './components/files'
import Logs from './components/logs'
import LogsBottomBar from './components/logs/bottom_bar'
import AiChat from './components/ai_chat'
import Macro from './components/macro'
import ComputerSvg from '@/assets/svg/computer.svg'
import BrowserSvg from '@/assets/svg/browser.svg'
import './sidepanel.scss'

class Sidepanel extends React.Component {
  _lastStatus = null
  _lastMacroLog = null
  _lastSelectedMacroName = null
  // playing from the Files tab shows the Macro tab during the run, then
  // returns to Files — but only if the run ended without errors
  _returnToFilesAfterPlay = false
  _logCountAtPlayStart = 0
  state = {
    drag: {
      isDragging: false,
      startX: 0,
      movingX: 0,
      lastWidth: 260,
      currentMinWidth: 260
    },
    fullStatusText: '',
    shortStatus: '',
    // 'stopped' | 'running' | 'paused' — mirrors the JS script runner, so the
    // status bar can show "Tạm dừng" while a script holds at a pause point
    // (the runner lives outside redux; the player status never moves)
    scriptStatus: isScriptRunning() ? (isScriptPaused() ? 'paused' : 'running') : 'stopped',
    // structured outcome of the LAST finished run — { kind, macroId } with
    // kind 'success' | 'error' | 'stopped'. Set from the classic player's
    // stopReason or the script runner's done event, both tied to the macro
    // the run belonged to. Never inferred from log text: a macro named or
    // logging "stopped" must not read as a user stop (and a stop of macro A
    // must not survive selecting macro B — see the src-change clear in
    // componentDidUpdate).
    lastRun: null,
    // { label, remainingS } while a finder auto-waits during a script run
    scriptWait: null,
    // pop-out IDE window open → sidebar greys out (see checkIdeWindowOpen)
    ideWindowOpen: false,
    ideTabId: null,
    closingIde: false
  }

  // constructor
  constructor(props) {
    super(props)
    this.renderStatus = this.renderStatus.bind(this)
  }

  getSideBarMinWidth = () => {
    const { isDragging, lastWidth, currentMinWidth } = this.state.drag
    return (isDragging ? currentMinWidth : lastWidth) + 'px'
  }

  onClickSidebar = () => {
    this.props.updateUI({ focusArea: FocusArea.Sidebar })
  }

  // ---- IDE-window overlay ----
  // While the pop-out IDE window is open it owns panel routing and macro
  // editing; the sidebar greys itself out to prevent concurrent edits (each
  // surface persists its FULL editing object, so parallel edits would clobber
  // each other — see macro_table.handleStorageChange)

  checkIdeWindowOpen = () => {
    return getState()
      .then(state => {
        const tabId = state && state.tabIds ? state.tabIds.lastPanelWindow : null
        if (!tabId) throw new Error('no ide window')

        return Ext.tabs.get(tabId).then(tab => {
          const url = (tab && (tab.url || tab.pendingUrl)) || ''
          // a stale tab id after browser restart fails the url check too
          const isIde = url.startsWith(Ext.runtime.getURL('popup.html'))
          if (!isIde) throw new Error('not the ide window')
          this.setState({ ideWindowOpen: true, ideTabId: tabId })
        })
      })
      .catch(() => this.setState({ ideWindowOpen: false, ideTabId: null }))
  }

  onIdeWindowClosed = () => {
    this.setState({ ideWindowOpen: false, ideTabId: null, closingIde: false })
    // pick up whatever the IDE last persisted (it saves on hand-off) so the
    // sidebar doesn't keep showing its stale pre-overlay copy of the macro
    storage.get('editing')
      .then(editing => {
        if (editing) this.props.updateEditing(editing)
      })
      .catch(() => {})
  }

  onClickShowIde = () => {
    if (!this.state.ideTabId) return
    activateTab(this.state.ideTabId, true).catch(() => this.checkIdeWindowOpen())
  }

  onClickCloseIde = async () => {
    const tabId = this.state.ideTabId
    if (!tabId || this.state.closingIde) return
    this.setState({ closingIde: true })

    // ask the IDE to save its work and close itself — a raw tabs.remove would
    // drop unsaved edits (dashboard/index.js handleRuntimeMessage)
    const acked = await new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 2000)
      try {
        Ext.runtime.sendMessage({ type: 'IDE_SAVE_AND_CLOSE' }).then(
          res => { clearTimeout(timer); resolve(res === 'ide-ack') },
          () => { clearTimeout(timer); resolve(false) }
        )
      } catch (e) {
        clearTimeout(timer)
        resolve(false)
      }
    })

    if (acked) {
      // the IDE closes itself and tabs.onRemoved lifts the overlay; if it's
      // still open after a while the user is in the Save-As prompt for a
      // never-saved macro — stop the spinner and leave the overlay up
      for (let i = 0; i < 10; i++) {
        await delayMs(500)
        if (!this.state.ideWindowOpen) return
      }
      this.setState({ closingIde: false })
      return
    }

    // no ACK (hung or pre-update IDE page) — force-close
    try {
      await Ext.tabs.remove(tabId)
    } catch (e) {
      // tab already gone
    }
    this.setState({ closingIde: false })
    this.checkIdeWindowOpen()
  }

  // MCP strip: on screen the WHOLE time the bridge is connected (Claude Code
  // can act at any moment), not only during a call — it carries the
  // connection label ("chrome#1": which browser this is, with several on one
  // bridge), the tool in flight, and the red STOP that halts the run and cuts
  // the bridge. It sits above the tabs so it is visible in Data, Macro, Files
  // and AI Chat alike, and the status bar below keeps doing its own job
  // (line / result). ui.mcpControl is set/cleared by the bridge client
  // (services/mcp_bridge); it lingers ~2.5s past the last call so a sequence
  // of calls reads as one session, not a flicker. state.mcpBridgeLabel is
  // the connection itself (null = not connected).
  renderMcpControlBanner = () => {
    const mcp = this.props.ui && this.props.ui.mcpControl
    const label = this.props.mcpBridgeLabel
    if (!mcp && !label) return null
    const client = (mcp && mcp.client) || this.props.mcpBridgeClient || 'MCP client'
    const toolText = mcp
      ? t('mcp.activeState', { client, tool: mcp.tool })
      : t('mcp.connectedState', { client })

    return (
      <div
        className={cn('mcp-control-banner', { active: !!mcp })}
        title={
          mcp
            ? t('mcp.titleActive', { client, tool: mcp.tool })
            : t('mcp.titleConnected', { client, label })
        }
      >
        <span className="mcp-dot" />
        <span className="mcp-label">{t('mcp.connectedLabel', { label: label || 'connected' })}</span>
        {/* Runtime client/tool text may ellipsis at narrow widths. Keyboard
            focus opens an actual Tooltip (not just a hover/native title), and
            aria-label exposes the complete text to screen readers. */}
        <Tooltip title={toolText} trigger={['hover', 'focus']}>
          <span className="mcp-tool" tabIndex={0} aria-label={toolText}>{toolText}</span>
        </Tooltip>
        <Button
          size="small"
          type="primary"
          danger
          className="mcp-stop"
          title={t('mcp.stopTitle')}
          aria-label={t('mcp.stopTitle')}
          onClick={emergencyStopMcp}
        >
          {t('mcp.stop')}
        </Button>
      </div>
    )
  }

  renderIdeOpenOverlay = () => {
    if (!this.state.ideWindowOpen) return null

    return (
      <div className="ide-open-overlay">
        <div className="ide-open-overlay-card">
          <h3>{t('ideOverlay.title')}</h3>
          <p>{t('ideOverlay.body')}</p>
          <Button type="primary" block onClick={this.onClickShowIde}>
            {t('ideOverlay.show')}
          </Button>
          <Button block loading={this.state.closingIde} onClick={this.onClickCloseIde}>
            {t('ideOverlay.close')}
          </Button>
        </div>
      </div>
    )
  }

  getActiveTab = () => {
    return this.props.ui.sidebarTab || 'Files'
  }

  // user clicked a tab — remember it as the landing tab for the next session.
  // Only explicit clicks persist; programmatic switches (auto-jump to Macro
  // during a run etc.) must not overwrite the user's habit
  //
  // Tab switching stays OPEN during a run, deliberately: watching Data > Logs
  // while a long macro plays is the point of having the tab. Loading a
  // different macro mid-run is blocked where it actually happens, in the tree
  // (components/files/index.js).
  onChangeTab = (activeKey) => {
    this.props.updateUI({ sidebarTab: activeKey })
    this.props.updateConfig({ lastSidebarTab: activeKey })
  }

  // the side panel reopens on the tab the user last chose; ui.sidebarTab is
  // in-memory only, so it is restored once from config. The first-install
  // AI-Chat redirect (below) runs after this and wins.
  _tabRestored = false
  maybeRestoreLastTab = () => {
    if (this._tabRestored) return
    if (this.props.ui.sidebarTab) {
      // something already picked a tab this session — don't fight it
      this._tabRestored = true
      return
    }

    const last = this.props.config.lastSidebarTab
    if (last && ['AiChat', 'Files', 'Macro', 'Logs'].indexOf(last) !== -1) {
      this._tabRestored = true
      this.props.updateUI({ sidebarTab: last })
    }
  }

  // first install (flag set by bg.js onInstalled): land on the AI Chat tab
  // once, then clear the persisted flag. Checked from both mount and update
  // because the config may hydrate only after the first render.
  componentWillUnmount() {
    window.removeEventListener('hashchange', this.openDebugProviderChoice)
    if (this.unsubscribeScriptStatus) this.unsubscribeScriptStatus()
    if (this.unsubscribeScriptDone) this.unsubscribeScriptDone()
    if (this.unsubscribeScriptWait) this.unsubscribeScriptWait()
  }

  openDebugProviderChoice = () => {
    if (window.location.hash === '#debugbluebutton') this.props.updateUI({ sidebarTab: 'AiChat' })
  }

  maybeOpenAiChatOnFirstRun = () => {
    if (this.props.config.openAiChatTabOnce) {
      this.props.updateConfig({ openAiChatTabOnce: false })
      this.props.updateUI({ sidebarTab: 'AiChat' })
    }
  }

  // background tone of the status bar: yellow while replaying/recording,
  // green after a successful run, red after an error, light blue otherwise
  // (uses the same per-macro result status as the file tree coloring)
  getStatusTone = () => {
    const { status } = this.props

    if (status === C.APP_STATUS.PLAYER || status === C.APP_STATUS.RECORDER) {
      return 'running'
    }

    // JS script in progress: app status stays NORMAL on the fast path, but
    // for the user a run is a run — never show the previous run's tone
    if ((this.props.ui && this.props.ui.scriptRunning) || isScriptRunning()) {
      return 'running'
    }

    const src = this.props.editing.meta.src
    const extra = src && src.id && this.props.macrosExtra ? this.props.macrosExtra[src.id] : null

    switch (extra && extra.status) {
      case MacroResultStatus.Success:
        return 'success'

      case MacroResultStatus.Error:
      case MacroResultStatus.ErrorInSub:
        return 'error'

      default:
        return 'idle'
    }
  }

  // failed run → one click opens AI Chat with the error pre-filled; the
  // agent reads the macro itself via its get_macro tool, so the prompt only
  // needs the error context
  // "Log" next to "Fix with AI": the status line only has room for a truncated
  // sentence, so an error needs a one-click way to the whole thing. Always the
  // BIG log in Data > Logs — the small run panel under the editor is where the
  // user just was when the error scrolled past, so sending them back there
  // answers nothing.
  onClickOpenLog = () => {
    this.props.updateUI({ sidebarTab: 'Logs', dataTab: 'Logs' })
  }

  onClickFixWithAI = () => {
    const logs = this.props.logs_ || []
    const lastError = logs
      .slice()
      .reverse()
      .find((log) => log.type === 'error' && !(log.options && log.options.ignored))

    // Fall back rather than hand the AI "an error", which tells it nothing and
    // costs a round trip to discover that. A script run publishes its failure
    // to ui.scriptError; failing that, the status bar text is at least the
    // real message, truncated.
    const scriptError = this.props.ui && this.props.ui.scriptError
    const errorText =
      (lastError && typeof lastError.text === 'string' && lastError.text) ||
      scriptError ||
      this.state.fullStatusText ||
      'an error'
    const stack = (lastError && lastError.stack) || []
    const source = stack[stack.length - 1]
    const scriptWhere = this.props.ui && this.props.ui.scriptErrorWhere
    const lineInfo = scriptWhere
      ? ` at ${scriptWhere}`
      : (source && typeof source.commandIndex === 'number' ? ` at line ${source.commandIndex + 1}` : '')

    const prompt = `My macro "${this.getMacroName()}" failed${lineInfo} with this error:\n${errorText}\n\nPlease fix the current macro.`

    this.props.updateUI({ sidebarTab: 'AiChat', aiChatPrefill: prompt })
  }

  // Status lives above the per-tab controls. Its first line uses seven
  // readable states (ready, running, recording, paused, stopped, success,
  // error); auto-wait adds a second line that distinguishes sleep countdown
  // from deadline timeout. Full run details remain in the tooltip.
  getRunStateLabel = ({ tone, isPlaying }) => {
    if (this.props.player.status === C.PLAYER_STATUS.PAUSED) return t('status.paused')
    if (this.props.status === C.APP_STATUS.RECORDER) return t('status.recording')
    // a JS script pauses OUTSIDE the player — the runner event says so
    if (this.state.scriptStatus === 'paused') return t('status.paused')
    if (isPlaying) return t('status.running')

    // stopped-vs-result comes from the STRUCTURED outcome of the current
    // run (classic player.stopReason / script runner done event, tied to the
    // run's macro id) — checked BEFORE the error tone so a user stop never
    // reads as "Lỗi", and never from log text: a macro named or logging
    // "stopped" must not flip the label
    const lastRun = this.state.lastRun
    const selectedMacroId = (this.props.editing && this.props.editing.meta && this.props.editing.meta.src && this.props.editing.meta.src.id) || null
    // Unknown/unassociated runs (e.g. an inline MCP script) and outcomes for
    // another macro must never be painted onto the currently selected macro.
    if (lastRun && lastRun.macroId && lastRun.macroId === selectedMacroId) {
      if (lastRun.kind === 'stopped') return t('status.stopped')
      if (lastRun.kind === 'success') return t('status.done')
      if (lastRun.kind === 'error') return t('status.error')
    }
    // An UNBOUND run finished last (statusMacroId null — inline MCP script):
    // its verdict must not surface on the selected macro — neither through
    // lastRun (skipped above) nor through the per-macro badge the runner
    // updates for the open macro (pre-existing badge behavior, kept; only
    // the status text is fenced here). Decision A3: badge stays, label fences.
    if (lastRun && !lastRun.macroId) return t('status.ready')

    if (tone === 'error') return t('status.error')
    if (tone === 'success') return t('status.done')
    return t('status.ready')
  }

  // classic wait kinds (player.timeoutStatus.type): 'pause' and 'delay' are
  // fixed sleeps (they only ever count down); everything else — page load,
  // element wait, Vision search, OCR — is a deadline wait that can end in a
  // timeout. Literal keys only — a computed key would be unverifiable by the
  // i18n audit. An unknown kind is engine data and shows as-is.
  getWaitKindLabel = (type) => {
    switch (type) {
      case 'pause': return t('status.waitKindPause')
      case 'delay': return t('status.waitKindDelay')
      case 'OCR in progress': return t('status.waitKindOcr')
      case 'Tag waiting': return t('status.waitKindTag')
      case 'Vision waiting': return t('status.waitKindVision')
      case 'wait': return t('status.waitKindPage')
      default: return type
    }
  }

  // the classic player ends every real run with an "(Runtime …)" line — the
  // same structured signature the tooltip already uses — written by the END
  // handler AFTER setPlayerState lands this run's stopReason. A match within
  // this run's log window proves the end data (verdict included) is current.
  classicRunEndedLogLine = () => {
    const logs = this.props.logs_ || []
    const from = this._classicEndLogCount || 0
    for (let i = logs.length - 1; i >= from; i--) {
      const l = logs[i]
      if (l && (l.type === 'info' || l.type === 'error') && /\(Runtime [^)]*\)\s*$/.test(l.text || '')) return true
    }
    return false
  }

  getWaitRow = ({ scriptWait }) => {
    const scriptRow = scriptWait
      ? {
          label: scriptWait.label,
          remainingS: scriptWait.remainingS,
          countdownOnly: !!scriptWait.countdownOnly
        }
      : null

    const ts = this.props.player && this.props.player.timeoutStatus
    const classicRow = (ts && ts.type && ts.total)
      ? {
          label: this.getWaitKindLabel(ts.type),
          remainingS: Math.max(0, Math.ceil((ts.total - (ts.past || 0)) / 1000)),
          countdownOnly: ts.type === 'pause' || ts.type === 'delay'
        }
      : null

    return scriptRow || classicRow
  }

  renderStatusBar = () => {
    if (this.getActiveTab() === 'AiChat') return null

    const tone = this.getStatusTone()
    // a JS script counts as playing even while app status is NORMAL (its
    // fast-path commands never enter the player) — without this, Log and
    // Fix with AI showed mid-run and the bar carried a stale error tone
    const isPlaying = this.props.status === C.APP_STATUS.PLAYER ||
      (this.props.ui && this.props.ui.scriptRunning) || isScriptRunning()
    const logs = this.props.logs_ || []
    const lastLog = isPlaying && logs.length ? logs[logs.length - 1] : null
    const lastLogText = lastLog && typeof lastLog.text === 'string' ? lastLog.text : null
    // an auto-wait outranks the last log on the second line: it is the reason
    // nothing is happening, and it counts down, so it has to be readable —
    // this row wraps to two lines rather than truncating the locator away.
    // Both runners feed the same row: the JS script runner publishes 'wait'
    // events; a classic run publishes player.timeoutStatus (sleep kinds and
    // deadline waits get different text, see getWaitRow).
    const { scriptWait } = this.state
    const waitRow = this.getWaitRow({ scriptWait })
    const aiRunning = !!(this.props.ui && this.props.ui.aiRunningMacro)
    const stateLabel = this.getRunStateLabel({ tone, isPlaying })
    // while playing, the detail line IS the interesting text (line counter,
    // round counter) — the tooltip only adds value for finished runs
    const tooltipText = isPlaying ? '' : this.state.fullStatusText

    return (
      <div className={cn('status-bar', `tone-${this.getStatusTone()}`)}>
        <div className="status-main-row">
        {aiRunning ? (
          <span className="ai-badge" title={t('status.macroAiTitle')}>{t('status.aiBadge')}</span>
        ) : null}
        {tooltipText ? (
          <Tooltip title={tooltipText}>
            <span className="status-text">{stateLabel}</span>
          </Tooltip>
        ) : (
          <span className="status-text">{stateLabel}</span>
        )}
        {/* The status line is one short state word, so the way to the full
            log belongs there whatever the outcome — a successful run has a
            log worth reading too (what it extracted, what it skipped). Fix
            with AI only appears when there is something to fix. Semantic
            buttons: keyboard operable, named for screen readers. */}
        {!isPlaying ? (
          <button
            type="button"
            className="open-log"
            title={t('status.showLogTitle')}
            onClick={this.onClickOpenLog}
          >
            {t('status.openLog')}
          </button>
        ) : null}
        {tone === 'error' && !isPlaying ? (
          <button
            type="button"
            className="fix-with-ai"
            title={t('status.fixWithAiTitle')}
            onClick={this.onClickFixWithAI}
          >
            {t('status.fixWithAi')}
          </button>
        ) : null}
        </div>
        {waitRow ? (
          // countdownOnly: a fixed wait (uiv.sleep, classic pause/delay) just
          // counts down — only deadline waits (finders, page loads, downloads,
          // OCR/Vision) end in a timeout
          <Tooltip title={waitRow.countdownOnly
            ? t('status.waitTitleSleep', { label: waitRow.label, seconds: waitRow.remainingS })
            : t('status.waitTitleTimeout', { label: waitRow.label, seconds: waitRow.remainingS })}>
            <span className="status-wait">
              {/* countdown before the label, so the part that wraps away is the
                  tail of the label and never the seconds-remaining — a long
                  label (an "open" carries up to 60 chars of url) used to fill
                  both clamped lines and push the countdown out of sight */}
              {waitRow.countdownOnly
                ? t('status.waitingSleep', { label: waitRow.label, seconds: waitRow.remainingS })
                : t('status.waitingTimeout', { label: waitRow.label, seconds: waitRow.remainingS })}
            </span>
          </Tooltip>
        ) : lastLogText ? (
          <Tooltip title={lastLogText}>
            <button
              type="button"
              className={cn('status-last-log', {
                error: lastLog.type === 'error',
                warning: lastLog.type === 'warning'
              })}
              onClick={() => {
                // on the Macro tab the run panel shows the logs in place —
                // keeps the running command list visible while reading them.
                // The run panel is a dev-mode feature; otherwise fall back
                // to the full log view in the Data tab
                if (this.getActiveTab() === 'Macro' && this.props.config.sidebarDevMode) {
                  this.props.updateUI({ runPanelOpen: true, runPanelTab: 'Logs' })
                } else {
                  this.props.updateUI({ sidebarTab: 'Logs', dataTab: 'Logs' })
                }
              }}
            >
              {renderLogType(lastLog)} {lastLogText}
            </button>
          </Tooltip>
        ) : null}
      </div>
    )
  }

  // each tab brings its own bottom controls
  renderBottomBar = () => {
    switch (this.getActiveTab()) {
      case 'AiChat':
        // no controls — the chat prompt box uses the space
        return null

      case 'Logs':
        return <LogsBottomBar />

      default:
        // Files + Macro: play/record controls
        return <Controlbar />
    }
  }

  // "run started/ended" behavior shared by classic replays (driven by the
  // app status in componentDidUpdate) and JS script runs (driven by the
  // script runner's status event — one signal for the whole script, not one
  // per bridge command)
  onAnyRunStarted = () => {
    // remember WHICH macro this run belongs to — the outcome recorded at run
    // end carries this id, so a later selection change can tell a fresh view
    // from a stale result
    const src = this.props.editing && this.props.editing.meta && this.props.editing.meta.src
    this._activeRunMacroId = (src && src.id) || null
    this.setState({ lastRun: null })

    if (this.getActiveTab() === 'Files') {
      this._returnToFilesAfterPlay = true
      this._logCountAtPlayStart = (this.props.logs_ || []).length
      this.props.updateUI({ sidebarTab: 'Macro' })
    } else {
      this._returnToFilesAfterPlay = false
    }
  }

  onAnyRunEnded = () => {
    if (this._returnToFilesAfterPlay) {
      this._returnToFilesAfterPlay = false
      const logCountAtPlayStart = this._logCountAtPlayStart

      // small delay: the final error log can arrive just after the status
      // flips back to normal
      setTimeout(() => {
        const runLogs = (this.props.logs_ || []).slice(logCountAtPlayStart)
        const hasError = runLogs.some((log) => log.type === 'error' && !(log.options && log.options.ignored))

        if (!hasError && this.getActiveTab() === 'Macro') {
          this.props.updateUI({ sidebarTab: 'Files' })
        }
      }, 600)
    }
  }

  componentDidMount() {
    chrome.runtime.connect({ name: SIDEPANEL_PORT_NAME })
    const type = getStorageManager().getCurrentStrategyType()
    this.setState({ storageMode: type })

    // MCP bridge (Claude Code integration) — no-op unless enabled in
    // Settings > AI; runs in the panel because the tools need this context
    initMcpBridge()

    // Ui.Vision for Desktop (the helper app): a standing, silent link so the
    // app can hand a browser macro from its Files tab to this panel
    // (services/desktop_app/panel_link.ts)
    initDesktopAppPanelLink()

    // JS script runs: one started/ended signal per script (the player status
    // flips once per uiv.* command and is ignored while a script runs).
    // 'paused' and the 'running' after a resume are mid-run states, not new
    // runs — only the stopped<->running edges count.
    // mounted mid-run (panel reopened while a script is live): start ARMED —
    // a hard false here made the next resume's 'running' event count as a
    // NEW run (clearing the outcome and re-triggering tab switching)
    this._scriptRunActive = isScriptRunning()
    this.unsubscribeScriptStatus = onScriptEvent('status', (status) => {
      // cross-run race: run A releases the `running` flag before its final
      // events emit, so A's slow 'stopped' can arrive AFTER run B started.
      // While the module reports a live run, a 'stopped' event cannot be the
      // live run's transition — keep the run bookkeeping and derive the
      // display from the live module state instead of trusting the event.
      if (status === 'stopped' && isScriptRunning()) {
        this.setState({ scriptStatus: isScriptPaused() ? 'paused' : 'running' })
        return
      }
      const patch = { scriptStatus: status }
      if (status === 'running' && !this._scriptRunActive) {
        this._scriptRunActive = true
        this.onAnyRunStarted()
      } else if (status === 'stopped' && this._scriptRunActive) {
        this._scriptRunActive = false
        this.onAnyRunEnded()
      }
      if (status === 'stopped') patch.scriptWait = null
      this.setState(patch)
    })

    // structured outcome for script runs: the done event carries the real
    // verdict (ok / error / 'Script stopped') plus the launch surface's
    // optional statusMacroId. Inline runs carry null and are deliberately not
    // attributed to whichever macro happens to be selected in the editor.
    this.unsubscribeScriptDone = onScriptEvent('done', ({ ok, error, statusMacroId }) => {
      // same cross-run race as the status listener: a late done from the
      // PREVIOUS run must not overwrite the live run's outcome slot
      if (isScriptRunning()) return
      this.setState({
        lastRun: {
          kind: ok ? 'success' : (error === 'Script stopped' ? 'stopped' : 'error'),
          macroId: statusMacroId || null
        }
      })
    })

    // A finder auto-waiting is the one thing a run does that looks like a hang,
    // so it belongs in the status bar — the single place the user already
    // watches. The JS view used to print its own copy next to the editor; two
    // boxes saying the same thing is one box too many.
    this.unsubscribeScriptWait = onScriptEvent('wait', (wait) => {
      this.setState({ scriptWait: wait })
    })
    // fill the status bar right away — componentDidUpdate only fires on prop
    // changes, so without this the bar starts out empty
    this.refreshStatusText()

    this.maybeRestoreLastTab()
    this.maybeOpenAiChatOnFirstRun()
    this.openDebugProviderChoice()
    window.addEventListener('hashchange', this.openDebugProviderChoice)

    // grey out right away if the IDE window is already open (e.g. the side
    // panel was opened while the pop-out editor was in use)
    this.checkIdeWindowOpen()
    this._onAnyTabRemoved = (tabId) => {
      if (tabId === this.state.ideTabId) this.onIdeWindowClosed()
    }
    Ext.tabs.onRemoved.addListener(this._onAnyTabRemoved)

    // keep this page's config in sync with changes other pages (settings
    // window, IDE) write to storage — e.g. an AI provider switch
    // TODO: consider using other storage key to keep temporary configs like showSidePanel, oneTimeShowSidePanel
    storage.addListener(([storage]) => {
      if (storage.key === 'config') {
        // apply ALL changed keys, objects/arrays included, compared by value
        const changedConfig = Object.keys(storage.newValue).reduce((acc, key) => {
          const newVal = storage.newValue[key]
          const curVal = this.props.config[key]
          const changed =
            typeof newVal === 'object' && newVal !== null
              ? JSON.stringify(newVal) !== JSON.stringify(curVal)
              : newVal !== curVal
          if (changed) {
            acc[key] = newVal
          }
          return acc
        }, {})
        if (Object.keys(changedConfig).length) {
          console.log('config sync from storage:>> changed keys:', Object.keys(changedConfig))
          // updateConfigFromStorage does NOT write back to storage — a
          // write-back here would clobber other pages' changes (every page
          // saves its FULL config) and re-trigger this listener in a loop
          this.props.updateConfigFromStorage(changedConfig)
        }
      }

      // IDE window opened/closed → panel routing changes in the background
      // state; only these two fields matter (background_state also changes on
      // every tab switch via lastActivated — don't re-check on those)
      if (storage.key === C.STATE_STORAGE_KEY) {
        const oldTabIds = (storage.oldValue && storage.oldValue.tabIds) || {}
        const newTabIds = (storage.newValue && storage.newValue.tabIds) || {}
        if (oldTabIds.panel !== newTabIds.panel || oldTabIds.lastPanelWindow !== newTabIds.lastPanelWindow) {
          this.checkIdeWindowOpen()
        }
      }
    })
  }

  componentDidUpdate(prevProps) {
    // config may hydrate only after the first render — retry the restore then
    if (prevProps.config.lastSidebarTab !== this.props.config.lastSidebarTab) {
      this.maybeRestoreLastTab()
    }

    if (prevProps.config.openAiChatTabOnce !== this.props.config.openAiChatTabOnce) {
      this.maybeOpenAiChatOnFirstRun()
    }

    // selecting a different macro starts a fresh view: the previous run's
    // structured outcome belongs to ITS macro id and must not label the new
    // selection (stopping macro A then opening macro B shows "Sẵn sàng",
    // not a leftover "Đã dừng")
    if (prevProps.editing.meta.src !== this.props.editing.meta.src) {
      this.setState({ lastRun: null })
    }

    // replay started while the Files tab is open: show the run in the Macro
    // tab. JS script runs are EXCLUDED here: every uiv.* call is its own
    // short player run, so the status flips per command and this logic would
    // ping-pong between the tabs — the script runner's status event drives
    // the same behavior once per script run instead (see componentDidMount).
    if (!isScriptRunning() && prevProps.status !== C.APP_STATUS.PLAYER && this.props.status === C.APP_STATUS.PLAYER) {
      this.onAnyRunStarted()
    }

    // replay ended: arm outcome recording (the verdict itself is recorded by
    // recordClassicOutcomeOnce once THIS run's END data has landed), then go
    // back to Files on success; on error stay on the Macro tab, where the
    // failed command and the error status are visible
    if (!isScriptRunning() && prevProps.status === C.APP_STATUS.PLAYER && this.props.status !== C.APP_STATUS.PLAYER) {
      this._classicOutcomeArmed = true
      this._classicOutcomeRecorded = false
      this._classicEndLogCount = (this.props.logs_ || []).length
      this.onAnyRunEnded()
    }

    // structured outcome for classic runs, read only AFTER this run's END
    // data landed. The END handler dispatches stopPlaying (status flip) and
    // setPlayerState({ stopReason }) as separate dispatches — reading
    // stopReason at the status edge can see the PREVIOUS run's verdict, and
    // a rerun ending with the same verdict produces no prop change at all
    // (nothing resets stopReason at run start). Two idempotent triggers close
    // both gaps; both record at most once per armed run:
    //  1. stopReason changed vs prevProps while not playing
    //  2. this run's "(Runtime …)" end line appeared in the logs — written by
    //     the END handler AFTER setPlayerState, so stopReason is current there
    //     even when the two dispatches render separately
    if (
      !isScriptRunning() &&
      this.props.status !== C.APP_STATUS.PLAYER &&
      this._classicOutcomeArmed &&
      !this._classicOutcomeRecorded
    ) {
      const END = Player.C.END_REASON
      const reason = this.props.player && this.props.player.stopReason
      const stopReasonChanged = prevProps.player && prevProps.player.stopReason !== reason
      if ((stopReasonChanged && reason) || this.classicRunEndedLogLine()) {
        const kind = reason === END.MANUAL ? 'stopped'
          : reason === END.ERROR ? 'error'
            : reason === END.COMPLETE ? 'success'
              : null
        if (kind) {
          this._classicOutcomeRecorded = true
          this.setState({ lastRun: { kind, macroId: this._activeRunMacroId || null } })
        }
      }
    }

    if (
      prevProps.logs_ !== this.props.logs_ ||
      prevProps.player !== this.props.player ||
      prevProps.status !== this.props.status ||
      prevProps.editing.meta.src !== this.props.editing.meta.src ||
      prevProps.ui.sidebarTab !== this.props.ui.sidebarTab ||
      // scripts publish their progress OUTSIDE the player state: the line
      // marker moves and the run starts/ends without any of the props above
      // changing (pure-JS stretches between bridge calls log nothing)
      prevProps.ui.scriptLine !== this.props.ui.scriptLine ||
      prevProps.ui.scriptRunning !== this.props.ui.scriptRunning
    ) {
      this.refreshStatusText()
    }
  }

  // status bar text: macro name / run progress / last run result;
  // "Welcome :)" when no macro is selected yet (e.g. right after startup)
  refreshStatusText = () => {
      let fullStatusText = ''

      if (['Files', 'Macro', 'Logs'].includes(this.getActiveTab())) {
        // If user selects macro, then the macro name is shown in status bar
        // Status bar should contain macro result. So either the error message or "[info] Macro completed (Runtime 6.66s)" => So same text as in log file (or similar text, whatever is easier)
        const { status, player } = this.props

        const renderInner = () => {
          // A running JS script drives its commands through the SESSION fast
          // path, which never sets app status to PLAYER — only its occasional
          // player-path commands (open, uiv.run) do. Statuswise the script is
          // "not playing" most of the time, so without this the bar flickered
          // between "Line N" and the stale result line of an EARLIER macro
          // while a script was visibly running. ui.scriptRunning is published
          // by the runner for exactly this; the module flag is the fallback.
          const scriptRun = (this.props.ui && this.props.ui.scriptRunning) || isScriptRunning()
          if (scriptRun && status !== C.APP_STATUS.RECORDER) {
            this._lastMacroLog = null // after the run, re-read the fresh result line
            const scriptLine = this.props.ui && this.props.ui.scriptLine
            return scriptLine ? t('status.line', { line: scriptLine }) : t('status.running')
          }

          switch (status) {
            case C.APP_STATUS.RECORDER:
              return t('status.recording')
            case C.APP_STATUS.PLAYER: {
              this._lastMacroLog = null
              switch (player.status) {
                case C.PLAYER_STATUS.PLAYING: {
                  const { nextCommandIndex, loops, currentLoop } = player
                  if (nextCommandIndex === null || loops === null || currentLoop === 0) {
                    return ''
                  }

                  // A JS script drives the player one command at a time, so
                  // nextCommandIndex is always 0 — permanently "Line 1". The
                  // runner publishes the real script line to ui.scriptLine.
                  const scriptLine = this.props.ui && this.props.ui.scriptLine
                  // Is this a script run? ui.scriptRunning is published by the runner into
                  // the same redux slice as ui.scriptLine, so the two cannot disagree.
                  // The module flag and the open macro stay as fallbacks.
                  const scriptRun = (this.props.ui && this.props.ui.scriptRunning) ||
                    isScriptRunning() ||
                    typeof (this.props.editing && this.props.editing.script) === 'string'
                  // "Round x/y" only when it's an actual loop replay ("Play in
                  // loop.." on a macro or folder) — a plain play has loops = 1
                  const parts = scriptRun
                    ? [scriptLine ? t('status.line', { line: scriptLine }) : t('status.running')]
                    : [
                        t('status.line', { line: nextCommandIndex + 1 }),
                        ...(loops > 1 ? [t('status.round', { current: currentLoop, total: loops })] : [])
                      ]

                  // wait countdowns (sleep vs deadline timeout) live on their
                  // own dedicated second line — see renderStatusBar's
                  // status-wait row fed by getWaitRow
                  return parts.join(' | ')
                }

                case C.PLAYER_STATUS.PAUSED:
                  return t('status.paused')

                default:
                  return ''
              }
            }
            default:
              // pick between macro name or macro stopped log, whichever is latest
              if (!this.getLatestMacroLog()) {
                this._lastStatus = this._lastSelectedMacroName = this.getMacroName()
              } else {
                if (this._lastMacroLog !== this.getLatestMacroLog()) {
                  this._lastStatus = this._lastMacroLog = this.getLatestMacroLog()
                } else if (this._lastSelectedMacroName !== this.getMacroName()) {
                  this._lastStatus = this._lastSelectedMacroName = this.getMacroName()
                }
              }
              return this._lastStatus
          }
        }

        fullStatusText = renderInner()
        // ... and if it is too long, then show it in a tooltip
        const shortStatus = fullStatusText.length > 40 ? fullStatusText.substring(0, 40).replace(/(\s+\S+)$/, '...') : fullStatusText
        this.setState({ fullStatusText, shortStatus })
      }
  }

  prefixHardDisk(str) {
    const isXFileMode = getStorageManager().isXFileMode()
    if (!isXFileMode) return str

    return (
      <div
        style={{
          display: 'inline-block'
        }}
      >
        <img
          src="./img/hard-drive.svg"
          style={{
            position: 'relative',
            top: '3px',
            marginRight: '5px',
            height: '15px'
          }}
        />
        <span>{str}</span>
      </div>
    )
  }


  getMacroName() {
    const { src } = this.props.editing.meta
    // no macro selected at all (fresh start) — muted "ready" instead of a blank bar
    if (!src) return t('status.ready')
    return src.name && src.name.length ? src.name : t('status.untitled')
  }

  getLatestMacroLog() {
    const { player, logs_ } = this.props
    if (player.status === C.PLAYER_STATUS.STOPPED && logs_ && logs_.length) {
      // Result lines of both runners count, success AND failure: the classic
      // player writes "Macro completed/failed (Runtime …)" (always type info),
      // a script writes "<name> completed (Runtime …)" (info) or "<name>
      // failed/stopped: … (Runtime …)" (error). All of them — and only they —
      // END with "(Runtime …)", so that is the signature matched. Matching
      // only "completed" lines made the bar show a long-gone SUCCESS of some
      // other macro while the macro at hand had just failed. No match means
      // no finished run yet: return '' so the macro name shows.
      const latestMacroLogs = logs_.filter(
        (log) => (log.type === 'info' || log.type === 'error') && /\(Runtime [^)]*\)\s*$/.test(log.text || '')
      )
      const latestMacroLog = latestMacroLogs[latestMacroLogs.length - 1]
      if (latestMacroLog) {
        return `[${latestMacroLog.type}] ` + latestMacroLog.text
      }
    }
    return ''
  }

  renderStatus(statusText) {
    console.log('renderStatus:>> statusText:  ', statusText)
    if (statusText) {
    let fullStatusText = statusText
      // ... and if it is too long, then show it in a tooltip
      const shortStatus = fullStatusText.length > 40 ? fullStatusText.substring(0, 40).replace(/(\s+\S+)$/, '...') : fullStatusText
      this.setState({ fullStatusText, shortStatus })
    }
  } 

  showDesktopIcon() {
    const { ui, config } = this.props
    const doShowDesktopIcon =
      (isCVTypeForDesktop(config.cvScope) && ui.shouldEnableDesktopAutomation !== false) || ui.shouldEnableDesktopAutomation === true
    // clicking the mode indicator jumps to the Vision settings tab, where the
    // browser/desktop automation scope is configured. A semantic button with
    // a name + title — not a bare decorative icon.
    const title = doShowDesktopIcon ? t('vision.titleDesktop') : t('vision.titleBrowser')
    return (
      <button
        type="button"
        className="vision-type"
        title={title}
        aria-label={title}
        onClick={() => openSettings('vision')}
      >
        {doShowDesktopIcon ? <ComputerSvg /> : <BrowserSvg />}
      </button>
    )
  }

  render() {
    return (
      <div
        className={cn('sidepanel')}
        ref={(el) => {
          this.$dom = el
        }}
        style={{ minWidth: this.getSideBarMinWidth() }}
        onClickCapture={this.onClickSidebar}
      >
        {this.renderMcpControlBanner()}
        <div
          className={cn('sidebar-inner', {
            'no-tab': !this.props.config.showTestCaseTab
          })}
        >
          <Tabs
            type="card"
            defaultActiveKey="Files"
            activeKey={this.props.ui.sidebarTab || 'Files'}
            onChange={this.onChangeTab}
            tabBarExtraContent={{ right: this.showDesktopIcon() }}
            items={[
              {
                key: 'Files',
                label: t('tabs.files'),
                children: <Files />
              },
              {
                key: 'Macro',
                // the AI badge lives in the status bar while the agent drives
                // a run; on the tab it reads as "Macro · AI" so the user sees
                // why the tab switched and the macro plays "by itself"
                label: this.props.ui.aiRunningMacro ? (
                  <Tooltip title={t('status.macroAiTitle')}>
                    <span>{t('tabs.macro')} · {t('status.aiBadge')}</span>
                  </Tooltip>
                ) : (
                  t('tabs.macro')
                ),
                children: <Macro />
              },
              {
                key: 'AiChat',
                label: t('tabs.aiChat'),
                // fills the whole tab area: conversation scrolls, composer pinned
                className: 'full-height-pane',
                children: <AiChat renderStatus={this.renderStatus} />
              },
              {
                // key stays 'Logs' so persisted ui.sidebarTab values and the
                // existing tab-switch logic keep working — only the label
                // changed when the tab grew the Screenshots/CSV/Visual lists
                key: 'Logs',
                label: t('tabs.data'),
                children: <Logs />
              }
            ]}
          ></Tabs>
        </div>
        {this.renderStatusBar()}
        {this.renderBottomBar()}
        {this.renderIdeOpenOverlay()}
        {/* one-time "which editor(s)?" choice; renders nothing once answered */}
        <MacroSetupDialog />
        {/* "grant the macOS/Wayland permissions" nudge after a native-app
            install; renders nothing once handled */}
        <DaSetupDialog />
      </div>
    )
  }
}

export default connect(
  (state) => ({
    status: state.status,
    editing: state.editor.editing,
    player: state.player,
    config: state.config,
    ui: state.ui,
    mcpBridgeLabel: state.mcpBridgeLabel,
    mcpBridgeClient: state.mcpBridgeClient,
    logs_: state.logs,
    macrosExtra: state.editor.macrosExtra
  }),
  (dispatch) => bindActionCreators({ ...actions }, dispatch)
)(Sidepanel)
