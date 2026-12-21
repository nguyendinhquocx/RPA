import { Button, Modal, message } from 'antd'
import React from 'react'
import { UnControlled as CodeMirror } from 'react-codemirror2'
import { connect } from 'react-redux'

import { updateUI } from '@/actions'
import { t } from '@/i18n'
import store from '@/redux'
import { getAgentContextService } from '@/services/ai/macro_agent/agent_context'

import './agent_context_view.scss'

const service = () => getAgentContextService()

// In-memory drafts keyed by home+path, mirroring AgentContextView's safety
// contract: switching files, unmounting or a config change must never lose
// unsaved edits silently. Entries clear only on successful save or an
// explicit confirmed discard.
const skillDrafts = new Map<string, { text: string; baseline: string; revision: string | null }>()
const saveInFlight = new Map<string, number>()
const saveChains = new Map<string, Promise<any>>()
const trackSaveStart = (key: string) => { saveInFlight.set(key, (saveInFlight.get(key) || 0) + 1) }
const trackSaveEnd = (key: string) => {
  const next = (saveInFlight.get(key) || 0) - 1
  if (next > 0) saveInFlight.set(key, next)
  else saveInFlight.delete(key)
}
// A save completing in an unmounted instance must still sync the revision
// into a remounted instance showing the same file (draft map is shared,
// component state is not). Listeners receive (draftKey, baseline, revision).
const revisionListeners = new Set<(key: string, baseline: string, revision: string) => void>()
const notifySkillRevision = (key: string, baseline: string, revision: string) => {
  revisionListeners.forEach(fn => { try { fn(key, baseline, revision) } catch (e) { /* observers cannot break a save */ } })
}
const draftKey = (homeKey: string, path: string) => `${homeKey}|${path}`

// Read/edit one file under skills/<slug>/ in the Macro tab (owner UAT
// 2026-12-21: browse skills from Files, open them here like AGENTS.md).

class SkillFileView extends React.Component<any, any> {
  state = { status: 'loading', text: '', baselineText: '', revision: null as string | null, dirty: false, saving: false, conflict: false, error: null as any }
  mounted = false
  editor: any = null
  savedTimer: any = null
  loadSeq = 0
  saveSeq = 0
  openGeneration = 0
  loadedHomeKey = ''
  loadedPath = ''

  revisionListener = (key: string, baseline: string, revision: string) => {
    if (!this.mounted || !this.loadedPath) return
    if (draftKey(this.loadedHomeKey, this.loadedPath) !== key) return
    if (this.state.status === 'loading' || this.state.status === 'error' || this.state.status === 'readonly') return
    const text = this.state.text
    skillDrafts.set(key, { text, baseline, revision })
    this.setState((prev: any) => ({ revision, baselineText: baseline, dirty: prev.text !== baseline, status: prev.status === 'conflict' ? prev.status : prev.text !== baseline ? 'dirty' : 'ready' }))
  }

  splitPath(path: string) {
    const parts = String(path || '').split('/')
    return { slug: parts[0] || '', rel: parts.slice(1).join('/') || 'SKILL.md' }
  }

  currentHomeKey() {
    const snapshot = service().getHomeSnapshot()
    return snapshot && snapshot.available ? snapshot.homeKey : ''
  }

  componentDidMount() {
    this.mounted = true
    revisionListeners.add(this.revisionListener)
    this.load()
  }

  componentDidUpdate(prevProps: any) {
    if (prevProps.path !== this.props.path) {
      // Draft for the previous file stays in skillDrafts; load() decides
      // per-file from the map, so switching files never loses edits.
      this.load()
      return
    }
    if (prevProps.config !== this.props.config) {
      // Reload only on a real home/backend identity change — an unrelated
      // settings object change must not clobber the editor.
      const homeKey = this.currentHomeKey()
      if (homeKey !== this.loadedHomeKey) this.load()
    }
  }

  componentWillUnmount() {
    this.mounted = false
    revisionListeners.delete(this.revisionListener)
    this.loadSeq++
    this.saveSeq++
    if (this.savedTimer) clearTimeout(this.savedTimer)
  }

  isCurrent(seq: number, path: string, homeKey: string, kind: 'load' | 'save', gen: number) {
    if (!this.mounted) return false
    if (gen !== this.openGeneration) return false
    if (kind === 'load' && seq !== this.loadSeq) return false
    if (kind === 'save' && seq !== this.saveSeq) return false
    if (this.props.path !== path) return false
    return this.currentHomeKey() === homeKey
  }

  load = async () => {
    if (!this.mounted) return
    const seq = ++this.loadSeq
    const gen = ++this.openGeneration
    const path = this.props.path as string
    const { slug, rel } = this.splitPath(path)
    const snapshot = service().getHomeSnapshot()
    if (!snapshot.available) {
      this.setState({ status: 'readonly', text: '', dirty: false, saving: false, conflict: false })
      return
    }
    const homeKey = snapshot.homeKey
    this.setState({ status: 'loading', dirty: false, saving: false, conflict: false, error: null })
    try {
      // A save from a previous instance may still be landing: reading now
      // could snapshot pre-write content/revision and resurrect a false
      // conflict. Wait for this key's save-chain tail, then re-check currency.
      const pendingSave = saveChains.get(draftKey(homeKey, path))
      if (pendingSave) {
        try { await pendingSave } catch (e) { /* failed save leaves on-disk state + draft untouched; load proceeds */ }
        if (!this.isCurrent(seq, path, homeKey, 'load', gen)) return
      }
      const result = await service().readSkill(slug, rel)
      if (!this.isCurrent(seq, path, homeKey, 'load', gen)) return
      this.loadedHomeKey = homeKey
      this.loadedPath = path
      const draft = skillDrafts.get(draftKey(homeKey, path))
      if (draft) {
        this.setState({ status: draft.text !== draft.baseline ? 'dirty' : 'ready', text: draft.text, baselineText: draft.baseline, revision: draft.revision, dirty: draft.text !== draft.baseline, conflict: false })
      } else {
        this.setState({ status: 'ready', text: result.content, baselineText: result.content, revision: result.revision, dirty: false, conflict: false })
      }
    } catch (e: any) {
      if (!this.isCurrent(seq, path, homeKey, 'load', gen)) return
      this.setState({ status: 'error', error: e })
    }
  }

  reload = () => {
    if (this.state.dirty) {
      Modal.confirm({
        content: t('agentContext.discardConfirm'),
        okText: t('agentContext.discardConfirmOk'),
        cancelText: t('agentContext.discardConfirmCancel'),
        onOk: () => {
          skillDrafts.delete(draftKey(this.loadedHomeKey, this.loadedPath))
          this.load()
        }
      })
      return
    }
    this.load()
  }

  close = () => {
    const doClose = () => { (store.dispatch as any)(updateUI({ skillFileView: null }) as any) }
    if (this.state.dirty) {
      Modal.confirm({
        content: t('agentContext.discardConfirm'),
        okText: t('agentContext.discardConfirmOk'),
        cancelText: t('agentContext.discardConfirmCancel'),
        onOk: () => {
          skillDrafts.delete(draftKey(this.loadedHomeKey, this.loadedPath))
          doClose()
        }
      })
      return
    }
    doClose()
  }

  onChange = (_editor: any, _data: any, value: string) => {
    const { baselineText, revision } = this.state
    const key = draftKey(this.loadedHomeKey, this.loadedPath)
    if (value === baselineText && !saveInFlight.get(key)) skillDrafts.delete(key)
    else if (this.loadedPath) skillDrafts.set(key, { text: value, baseline: baselineText, revision })
    this.setState((prev: any) => ({ text: value, dirty: value !== prev.baselineText, status: prev.status === 'conflict' ? 'conflict' : value !== prev.baselineText ? 'dirty' : 'ready' }))
  }

  save = async () => {
    const { status, saving, conflict, text, revision } = this.state
    if (saving || conflict || (status !== 'dirty' && status !== 'ready')) return
    const seq = ++this.saveSeq
    const gen = this.openGeneration
    const path = this.props.path as string
    const homeKey = this.loadedHomeKey
    const { slug, rel } = this.splitPath(path)
    const submittedText = text
    const key = draftKey(homeKey, path)
    trackSaveStart(key)
    this.setState({ saving: true })
    const prevSave = saveChains.get(key)
    const run = (async () => {
      let freshRevision = revision
      if (prevSave) {
        const prevResult = await prevSave.catch(() => null)
        freshRevision = (prevResult && prevResult.revision) || (skillDrafts.get(key)?.revision ?? revision)
      }
      return service().writeSkillFile(slug, rel, submittedText, freshRevision, homeKey)
    })()
    saveChains.set(key, run)
    try {
      const result = await run
      // The write landed on the captured file regardless of later navigation.
      // Text typed while saving survives as a fresh draft against the NEW
      // baseline/revision; only a clean capture clears the draft entry.
      const interim = skillDrafts.get(key)
      if (interim && interim.text !== submittedText) skillDrafts.set(key, { text: interim.text, baseline: submittedText, revision: result.revision })
      else skillDrafts.delete(key)
      trackSaveEnd(key)
      if (saveChains.get(key) === run) saveChains.delete(key)
      notifySkillRevision(key, submittedText, result.revision)
      if (!this.isCurrent(seq, path, homeKey, 'save', gen)) {
        // Reopened same file before this save landed: sync baseline/revision
        // only (never text) so the reopened view is not stuck on a stale
        // revision of our own making. The draft map already carries text.
        if (this.mounted && this.props.path === path && this.currentHomeKey() === homeKey) {
          this.setState((prev: any) => (prev.status === 'loading' || prev.status === 'error' || prev.status === 'readonly')
            ? null
            : { revision: result.revision, baselineText: submittedText, dirty: prev.text !== submittedText, status: prev.status === 'conflict' ? prev.status : prev.text !== submittedText ? 'dirty' : 'ready' })
        }
        return
      }
      this.setState((prev: any) => ({
        saving: false,
        revision: result.revision,
        baselineText: submittedText,
        dirty: prev.text !== submittedText,
        status: prev.text !== submittedText ? 'dirty' : 'saved'
      }))
      if (this.savedTimer) clearTimeout(this.savedTimer)
      this.savedTimer = setTimeout(() => { if (this.mounted) this.setState((prev: any) => (prev.status === 'saved' ? { status: 'ready' } : null)) }, 2000)
    } catch (e: any) {
      trackSaveEnd(key)
      if (saveChains.get(key) === run) saveChains.delete(key)
      if (!this.isCurrent(seq, path, homeKey, 'save', gen)) return
      const code = e && e.code
      this.setState({ saving: false, conflict: code === 'stale-revision', status: code === 'stale-revision' ? 'conflict' : 'dirty', error: e })
      if (code !== 'stale-revision') message.error((e && e.message) || String(e))
    }
  }

  renderStatus() {
    const { status } = this.state
    if (status === 'saving') return t('agentContext.saving')
    if (status === 'saved') return t('agentContext.saved')
    if (status === 'conflict') return t('agentContext.conflict')
    if (status === 'dirty') return t('agentContext.save')
    return ''
  }

  render() {
    const { status, dirty, saving, conflict, text } = this.state
    if (status === 'loading') return <div className="agent-context-view"><div className="agent-context-loading">{t('common.loading')}</div></div>
    if (status === 'readonly') return <div className="agent-context-view"><div className="agent-context-readonly" role="alert">{t('agentContext.needsXFile')}</div></div>
    if (status === 'error') {
      return (
        <div className="agent-context-view">
          <div className="agent-context-error" role="alert">{t('skillFile.loadFailed')}<Button onClick={this.load}>{t('agentContext.retry')}</Button></div>
        </div>
      )
    }
    const { rel } = this.splitPath(this.props.path)
    const mode = rel.endsWith('.md') ? 'markdown' : rel.endsWith('.js') || rel.endsWith('.ts') ? 'javascript' : rel.endsWith('.json') ? 'application/json' : 'text/plain'
    return (
      <div className="agent-context-view">
        <div className="agent-context-toolbar">
          <div className="agent-context-heading">
            <strong>{this.props.path}</strong>
            <span className="agent-context-status" role="status">{this.renderStatus()}</span>
          </div>
          <div className="agent-context-actions">
            <Button aria-label={t('agentContext.reload')} disabled={saving} onClick={this.reload}>{conflict ? t('agentContext.reloadNew') : t('agentContext.reload')}</Button>
            <Button type="primary" aria-label={t('agentContext.save')} disabled={saving || !dirty || conflict} onClick={this.save}>{saving ? t('agentContext.saving') : t('agentContext.save')}</Button>
            <Button aria-label={t('skillFile.close')} disabled={saving} onClick={this.close}>{t('skillFile.close')}</Button>
          </div>
        </div>
        {conflict ? <div className="agent-context-conflict" role="alert">{t('agentContext.conflict')} — {t('agentContext.reloadNewHint')}</div> : null}
        <div className="agent-context-editor">
          <CodeMirror
            value={text}
            options={{ mode, lineWrapping: true, lineNumbers: false, tabSize: 2, viewportMargin: 20 }}
            onChange={this.onChange}
            editorDidMount={(editor: any) => {
              this.editor = editor
              if (editor.getValue && editor.getValue() !== text) editor.setValue(text)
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
      </div>
    )
  }
}

export default connect((state: any) => ({ config: state.config }))(SkillFileView)
