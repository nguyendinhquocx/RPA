import { Button, Modal, message } from 'antd'
import React from 'react'
import { connect } from 'react-redux'
import { UnControlled as CodeMirror } from 'react-codemirror2'
import 'codemirror/lib/codemirror'
import 'codemirror/mode/markdown/markdown'
import 'codemirror/lib/codemirror.css'
import '@/styles/cm-extras.css'
import { updateUI } from '@/actions'
import { store } from '@/redux'
import { FocusArea } from '@/reducers/state'
import { t } from '@/i18n'
import { getAgentContextService, DEFAULT_AGENTS_MD_TEMPLATE } from '@/services/ai/macro_agent/agent_context'
import {
  completeAgentContextDraftSave,
  dirtyAgentContextHomeExists,
  discardAgentContextDraft,
  ensureAgentContextDraft,
  failAgentContextDraftSave,
  getAgentContextDraft,
  isDirty,
  queueAgentContextRefresh,
  replaceAgentContextDraftFromRead,
  setAgentContextDraftSaving,
  updateAgentContextDraftText
} from '@/services/ai/macro_agent/agent_context_draft'
import './agent_context_view.scss'

const service = () => getAgentContextService()

class AgentContextView extends React.Component<any, any> {
  state = { status: 'loading', homeKey: '', text: '', dirty: false, saving: false, conflict: false, changedOutside: false, draftOtherHome: false }
  mounted = false
  requestSeq = 0
  operationSeq = 0
  editor: any = null
  previousFocusArea: any = FocusArea.Unknown
  unsubscribe: (() => void) | null = null
  savedTimer: any = null

  componentDidMount() {
    this.mounted = true
    this.previousFocusArea = (store.getState() as any).ui?.focusArea || FocusArea.Unknown
    this.unsubscribe = service().onAgentContextChanged((event: any) => {
      if (!event || event.type !== 'agents') return
      const key = this.state.homeKey
      if (!key || (event.homeKey && event.homeKey !== key)) return
      const action = queueAgentContextRefresh(key)
      if (action === 'queued') return
      if (action === 'dirty') this.setState({ changedOutside: true })
      else this.refreshCleanDraft(key)
    })
    window.addEventListener('focus', this.onWindowFocus)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    this.loadCurrentHome()
  }

  componentDidUpdate(prevProps: any) {
    if (prevProps.config !== this.props.config) this.loadCurrentHome()
  }

  componentWillUnmount() {
    this.mounted = false
    this.requestSeq += 1
    if (this.unsubscribe) this.unsubscribe()
    window.removeEventListener('focus', this.onWindowFocus)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    if (this.savedTimer) clearTimeout(this.savedTimer)
    const current = (store.getState() as any).ui?.focusArea
    if (current === FocusArea.CodeSource) store.dispatch(updateUI({ focusArea: this.previousFocusArea }) as any)
  }

  currentSnapshot() {
    return service().getHomeSnapshot()
  }

  isHomeCurrent(homeKey: string, requestSeq?: number) {
    if (!this.mounted || (requestSeq != null && requestSeq !== this.requestSeq)) return false
    const current = this.currentSnapshot()
    return !!current.available && current.homeKey === homeKey
  }

  toViewState(draft: any, extra: any = {}) {
    const dirty = isDirty(draft)
    const status = draft.saving ? 'saving' : draft.conflict ? 'conflict' : dirty ? 'dirty' : draft.exists ? 'ready' : 'missing'
    return {
      status,
      homeKey: draft.homeKey,
      text: draft.text,
      dirty,
      saving: !!draft.saving,
      conflict: !!draft.conflict,
      draftOtherHome: dirtyAgentContextHomeExists(draft.homeKey),
      changedOutside: false,
      ...extra
    }
  }

  loadCurrentHome = async () => {
    if (!this.mounted) return
    const snapshot = this.currentSnapshot()
    const requestSeq = ++this.requestSeq
    if (!snapshot.available) {
      this.setState({ status: 'readonly', homeKey: '', text: '', dirty: false, saving: false, conflict: false, changedOutside: false, draftOtherHome: dirtyAgentContextHomeExists('') })
      return
    }
    this.setState({ status: 'loading', homeKey: snapshot.homeKey, text: '', dirty: false, saving: false, conflict: false, changedOutside: false, draftOtherHome: dirtyAgentContextHomeExists(snapshot.homeKey) })
    try {
      try { await service().ensureAgentContextSeed() } catch (e) { /* missing view remains editable with the starter template */ }
      const result = await service().readAgentContext()
      if (!this.isHomeCurrent(snapshot.homeKey, requestSeq)) return
      const existing = getAgentContextDraft(snapshot.homeKey)
      let draft
      if (existing && (existing.saving || isDirty(existing))) {
        draft = existing
      } else {
        draft = existing
          ? replaceAgentContextDraftFromRead(snapshot.homeKey, result, existing.draftVersion) || existing
          : ensureAgentContextDraft(snapshot.homeKey, result, DEFAULT_AGENTS_MD_TEMPLATE)
      }
      this.setState(this.toViewState(draft))
    } catch (e: any) {
      if (!this.isHomeCurrent(snapshot.homeKey, requestSeq)) return
      const existing = getAgentContextDraft(snapshot.homeKey)
      if (existing) this.setState(this.toViewState(existing, { status: 'error', error: e }))
      else this.setState({ status: 'error', error: e, homeKey: snapshot.homeKey, text: '', dirty: false, saving: false, conflict: false, changedOutside: false, draftOtherHome: dirtyAgentContextHomeExists(snapshot.homeKey) })
    }
  }

  refreshCleanDraft = async (homeKey: string) => {
    const draft = getAgentContextDraft(homeKey)
    const expectedVersion = draft ? draft.draftVersion : 0
    const requestSeq = ++this.requestSeq
    try {
      const result = await service().readAgentContext()
      if (!this.isHomeCurrent(homeKey, requestSeq)) return
      const refreshed = replaceAgentContextDraftFromRead(homeKey, result, expectedVersion)
      if (!refreshed) return
      if (this.mounted && this.state.homeKey === homeKey) {
        this.setState(this.toViewState(refreshed))
        // External refresh is allowed to replace the editor only while clean.
        if (this.editor && !isDirty(refreshed) && this.editor.getValue() !== refreshed.text) this.editor.setValue(refreshed.text)
      }
    } catch (e) {
      // Keep the last clean editor text when an opportunistic focus refresh fails.
    }
  }

  checkDirtyDraftRevision = async (homeKey: string) => {
    const draft = getAgentContextDraft(homeKey)
    if (!draft || draft.saving || !isDirty(draft)) return
    const versionAtStart = draft.draftVersion
    const requestSeq = ++this.requestSeq
    try {
      const result = await service().readAgentContext()
      if (!this.isHomeCurrent(homeKey, requestSeq)) return
      const latest = getAgentContextDraft(homeKey)
      if (!latest || latest.draftVersion !== versionAtStart || latest.saving || !isDirty(latest)) return
      if (latest.baselineRevision !== result.revision && this.state.homeKey === homeKey) this.setState({ changedOutside: true })
    } catch (e) { /* XFile unavailable: preserve the unsaved draft without inventing a conflict. */ }
  }

  onWindowFocus = () => {
    const snapshot = this.currentSnapshot()
    if (!snapshot.available) return this.loadCurrentHome()
    if (snapshot.homeKey !== this.state.homeKey) return this.loadCurrentHome()
    const draft = getAgentContextDraft(snapshot.homeKey)
    if (draft && draft.saving) {
      queueAgentContextRefresh(snapshot.homeKey)
    } else if (draft && isDirty(draft)) {
      this.checkDirtyDraftRevision(snapshot.homeKey)
    } else {
      this.refreshCleanDraft(snapshot.homeKey)
    }
  }

  onVisibilityChange = () => {
    if (document.visibilityState === 'visible') this.onWindowFocus()
  }

  onEditorFocus = () => store.dispatch(updateUI({ focusArea: FocusArea.CodeSource }) as any)

  onEditorBlur = () => {
    const current = (store.getState() as any).ui?.focusArea
    if (current === FocusArea.CodeSource) store.dispatch(updateUI({ focusArea: this.previousFocusArea }) as any)
  }

  onChange = (_editor: any, _change: any, value: string) => {
    const draft = updateAgentContextDraftText(this.state.homeKey, value)
    if (!draft) return
    this.setState(this.toViewState(draft))
  }

  save = async () => {
    const homeKey = this.state.homeKey
    const draft = getAgentContextDraft(homeKey)
    const snapshot = this.currentSnapshot()
    if (!draft || !snapshot.available || snapshot.homeKey !== homeKey || draft.saving || (!isDirty(draft) && draft.exists)) return
    const opId = `agents-${Date.now()}-${++this.operationSeq}`
    const submittedText = draft.text
    const submittedVersion = draft.draftVersion
    const expectedRevision = draft.baselineRevision
    const saving = setAgentContextDraftSaving(homeKey, opId)
    if (this.mounted && this.state.homeKey === homeKey) this.setState(this.toViewState(saving))
    try {
      const result = await service().writeAgentContext(submittedText, { expectedRevision })
      // Update the module store even if this view unmounted or another home is open.
      const completed = completeAgentContextDraftSave(homeKey, opId, { submittedText, revision: result.revision })
      if (!completed.updated || !completed.draft) return
      if (this.mounted && this.state.homeKey === homeKey) {
        const stillDirty = completed.draft.draftVersion !== submittedVersion || isDirty(completed.draft)
        this.setState(this.toViewState(completed.draft, { status: stillDirty ? 'dirty' : 'saved', saved: !stillDirty, changedOutside: false }))
        if (completed.refreshAfterSave && !isDirty(completed.draft)) await this.refreshCleanDraft(homeKey)
        if (!stillDirty) {
          if (this.savedTimer) clearTimeout(this.savedTimer)
          this.savedTimer = setTimeout(() => {
            if (this.mounted && this.state.homeKey === homeKey && this.state.status === 'saved') {
              const current = getAgentContextDraft(homeKey)
              if (current) this.setState(this.toViewState(current))
            }
          }, 1500)
        }
      } else if (completed.refreshAfterSave && !isDirty(completed.draft)) {
        // No mounted view to refresh; disk baseline is still updated in the store.
      }
    } catch (e: any) {
      const conflict = e && e.code === 'stale-revision'
      const failed = failAgentContextDraftSave(homeKey, opId, conflict)
      if (this.mounted && this.state.homeKey === homeKey && failed.draft) {
        this.setState(this.toViewState(failed.draft, { status: conflict ? 'conflict' : (failed.draft.exists ? 'dirty' : 'missing'), error: e }))
        if (!conflict) message.error(e && e.code === 'home-changed' ? t('agentContext.homeChanged') : (e && e.message) || String(e))
      }
    }
  }

  reload = () => {
    const homeKey = this.state.homeKey
    const draft = getAgentContextDraft(homeKey)
    const proceed = () => {
      discardAgentContextDraft(homeKey)
      this.setState({ status: 'loading', homeKey, text: '', dirty: false, saving: false, conflict: false, changedOutside: false })
      this.loadCurrentHome()
    }
    if (draft && isDirty(draft) && !draft.conflict) {
      Modal.confirm({
        title: t('agentContext.discardConfirm'),
        okText: t('agentContext.discardConfirmOk'),
        cancelText: t('agentContext.discardConfirmCancel'),
        onOk: proceed
      })
      return
    }
    proceed()
  }

  renderStatus() {
    if (this.state.status === 'saving') return t('agentContext.saving')
    if (this.state.status === 'saved') return t('agentContext.saved')
    if (this.state.status === 'conflict') return t('agentContext.conflict')
    if (this.state.status === 'dirty') return t('agentContext.save')
    return ''
  }

  render() {
    const { status, dirty, saving, conflict, text, changedOutside, draftOtherHome } = this.state
    if (status === 'loading') return <div className="agent-context-view"><div className="agent-context-loading">{t('common.loading')}</div></div>
    if (status === 'readonly') return <div className="agent-context-view"><div className="agent-context-readonly" role="alert">{t('agentContext.needsXFile')}</div></div>
    if (status === 'error') {
      const messageText = this.state.error && this.state.error.code === 'home-changed' ? t('agentContext.homeChanged') : t('agentContext.loadFailed')
      return <div className="agent-context-view"><div className="agent-context-error" role="alert">{messageText}<Button onClick={this.loadCurrentHome}>{t('agentContext.retry')}</Button></div></div>
    }
    const showEditor = ['ready', 'dirty', 'missing', 'saving', 'conflict', 'saved'].includes(status)
    return (
      <div className="agent-context-view">
        <div className="agent-context-toolbar">
          <div className="agent-context-heading">
            <strong>{t('agentContext.title')}</strong>
            <span className="agent-context-status" role="status">{this.renderStatus()}</span>
          </div>
          <div className="agent-context-actions">
            <Button aria-label={t('agentContext.reload')} disabled={saving} onClick={this.reload}>{conflict ? t('agentContext.reloadNew') : t('agentContext.reload')}</Button>
            <Button type="primary" aria-label={t('agentContext.save')} disabled={saving || (!dirty && status !== 'missing') || conflict} onClick={this.save}>{saving ? t('agentContext.saving') : t('agentContext.save')}</Button>
          </div>
        </div>
        {status === 'missing' ? <div className="agent-context-hint">{t('agentContext.emptyHint')}</div> : null}
        {changedOutside ? <div className="agent-context-notice" role="status">{t('agentContext.changedOutside')}</div> : null}
        {draftOtherHome ? <div className="agent-context-notice" role="status">{t('agentContext.draftOtherHome')}</div> : null}
        {conflict ? <div className="agent-context-conflict" role="alert">{t('agentContext.conflict')} — {t('agentContext.reloadNewHint')}</div> : null}
        {showEditor ? (
          <div className="agent-context-editor" key={this.state.homeKey}>
            <CodeMirror
              value={text}
              options={{ mode: 'markdown', lineWrapping: true, lineNumbers: false, tabSize: 2, viewportMargin: 20 }}
              onChange={this.onChange}
              editorDidMount={(editor: any) => {
                this.editor = editor
                // UnControlled keeps only its initial value; never trust it over
                // the draft text that mounted this editor.
                if (editor.getValue && editor.getValue() !== text) editor.setValue(text)
                editor.getWrapperElement().setAttribute('aria-label', t('agentContext.title'))
                editor.on('focus', this.onEditorFocus)
                editor.on('blur', this.onEditorBlur)
                editor.on('keydown', (_cm: any, event: KeyboardEvent) => {
                  if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 's') {
                    event.preventDefault()
                    this.save()
                  }
                })
              }}
              editorWillUnmount={() => { this.editor = null }}
            />
          </div>
        ) : null}
      </div>
    )
  }
}

export default connect((state: any) => ({ config: state.config }))(AgentContextView)
