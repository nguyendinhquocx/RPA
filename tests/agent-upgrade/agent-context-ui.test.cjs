'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const draft = require('../../src/services/ai/macro_agent/agent_context_draft')

const seed = (home, content = 'starter') => draft.ensureAgentContextDraft(home, { exists: false, content: '', revision: null }, content)

test('draft store keeps per-home dirty text and dirty other-home signal across unmount-like gaps', () => {
  const a = seed('home-a')
  assert.equal(a.text, 'starter')
  assert.equal(draft.isDirty(a), true)
  draft.updateAgentContextDraftText('home-a', 'owner rule')
  const b = draft.ensureAgentContextDraft('home-b', { exists: true, content: 'B', revision: 'b1' }, 'starter')
  assert.equal(b.text, 'B')
  assert.equal(draft.dirtyAgentContextHomeExists('home-b'), true)
  assert.equal(draft.getAgentContextDraft('home-a').text, 'owner rule')
  draft.discardAgentContextDraft('home-a')
  assert.equal(draft.getAgentContextDraft('home-a'), null)
})

test('save completion after unmount updates baseline but preserves text typed during the in-flight write', () => {
  const item = draft.ensureAgentContextDraft('save-home', { exists: true, content: 'old', revision: 'r0' }, '')
  draft.updateAgentContextDraftText('save-home', 'submitted')
  draft.setAgentContextDraftSaving('save-home', 'op-1')
  draft.updateAgentContextDraftText('save-home', 'typed while saving')
  const result = draft.completeAgentContextDraftSave('save-home', 'op-1', { submittedText: 'submitted', revision: 'r1' })
  assert.equal(result.updated, true)
  assert.equal(result.draft.baselineText, 'submitted')
  assert.equal(result.draft.baselineRevision, 'r1')
  assert.equal(result.draft.text, 'typed while saving')
  assert.equal(result.draft.saving, false)
  assert.equal(draft.isDirty(result.draft), true)
})

test('agent refresh is queued while saving and stale reload is rejected by version guard', () => {
  const item = draft.ensureAgentContextDraft('refresh-home', { exists: true, content: 'base', revision: 'r0' }, '')
  draft.setAgentContextDraftSaving('refresh-home', 'op-2')
  assert.equal(draft.queueAgentContextRefresh('refresh-home'), 'queued')
  const done = draft.completeAgentContextDraftSave('refresh-home', 'op-2', { submittedText: 'base', revision: 'r1' })
  assert.equal(done.refreshAfterSave, true)
  const version = done.draft.draftVersion
  draft.updateAgentContextDraftText('refresh-home', 'new local edit')
  assert.equal(draft.replaceAgentContextDraftFromRead('refresh-home', { exists: true, content: 'external', revision: 'r2' }, version), null)
})

test('Files route waits for macro load, preserves saveOrNot false semantics, and focuses editor safely', () => {
  const files = read('src/containers/sidepanel/components/files/index.js')
  const macro = read('src/containers/sidepanel/components/macro/index.js')
  const view = read('src/containers/sidepanel/components/macro/agent_context_view.tsx')
  assert.match(files, /Promise\.resolve\(this\.props\.editTestCase\(id\)\)/)
  assert.match(files, /saveOrNot\(\)\.then\(go\)\.catch/)
  assert.match(files, /updateUI\(\{ agentContextView: false(, skillFileView: null)? \}\)/)
  assert.match(files, /renderAgentContextRow/)
  assert.match(macro, /if \(this\.props\.agentContextView\)/)
  assert.match(macro, /agentContextView: !!\(state\.ui && state\.ui\.agentContextView\)/)
  assert.match(view, /focusArea: FocusArea\.CodeSource/)
  assert.match(view, /editor\.setValue\(refreshed\.text\)/)
  assert.match(view, /event\.ctrlKey \|\| event\.metaKey/)
})

test('all P2 UI translations are in vi.js only and include small-screen/readonly/conflict recovery copy', () => {
  const vi = read('src/i18n/vi.js')
  const en = read('src/i18n/en.js')
  for (const key of ['agentContextRowLabel', 'agentContextRowHint', 'agentContextNeedsXFile', 'title', 'emptyHint', 'loadFailed', 'retry', 'save', 'saving', 'saved', 'reload', 'reloadNew', 'reloadNewHint', 'discardConfirm', 'discardConfirmOk', 'discardConfirmCancel', 'conflict', 'changedOutside', 'needsXFile', 'homeChanged', 'draftOtherHome']) {
    assert.match(vi, new RegExp(`${key}:`), `missing vi translation ${key}`)
  }
  assert.doesNotMatch(en, /agentContext/)
})

test('agent context view module actually loads (no undefined imports at module eval)', () => {
  const ts = require('typescript')
  const vm = require('node:vm')
  const source = read('src/containers/sidepanel/components/macro/agent_context_view.tsx')
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, useDefineForClassFields: false, jsx: ts.JsxEmit.React
  } }).outputText
  const realRequire = require
  const context = {
    module: { exports: {} }, exports: {}, console,
    require: (name) => {
      if (name === 'react') return realRequire('react')
      if (name === 'react-redux') return { connect: () => (comp) => comp }
      if (name === 'antd') return { Button: class {}, Modal: class {}, message: { error() {}, success() {}, warning() {} } }
      if (name === 'react-codemirror2') return { UnControlled: class {} }
      if (name.endsWith('.css') || name.endsWith('.scss')) return {}
      if (name === '@/actions') return { updateUI: () => ({}) }
      if (name === '@/redux') return { store: { getState: () => ({ config: {} }), dispatch: () => {} } }
      if (name === '@/reducers/state') return { FocusArea: { CodeSource: 'code_source', Unknown: 'unknown' } }
      if (name === '@/i18n') return { t: (k) => k }
      if (name.includes('agent_context_draft')) return draft
      if (name.includes('macro_agent/agent_context')) return { getAgentContextService: () => ({}), DEFAULT_AGENTS_MD_TEMPLATE: 'tpl' }
      return {}
    }
  }
  context.exports = context.module.exports
  vm.runInNewContext(js, context, { filename: 'agent_context_view.tsx' })
  assert.equal(typeof context.module.exports.default, 'function')
})

test('every draft-store name imported by the view is really exported by the draft module', () => {
  const view = read('src/containers/sidepanel/components/macro/agent_context_view.tsx')
  let names = null
  for (const m of view.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*'([^']+)'/g)) {
    if (m[2].includes('agent_context_draft')) { names = m[1].split(',').map(s => s.trim()).filter(Boolean); break }
  }
  assert.ok(names, 'draft import block not found')
  assert.ok(names.length >= 5)
  // The save-flow names the component actually calls must stay imported —
  // removing one from the import list while the call remains must fail here.
  for (const required of ['setAgentContextDraftSaving', 'completeAgentContextDraftSave', 'failAgentContextDraftSave']) {
    assert.ok(names.includes(required), `${required} must be imported by the view`)
    assert.match(view, new RegExp(`${required}\\(`), `${required} call site should exist in the view`)
  }
  for (const name of names) assert.equal(typeof draft[name], 'function', `${name} must be exported by agent_context_draft`)
})

test('Files AGENTS row imports Tooltip (regression: undefined Tooltip blanked the sidebar)', () => {
  const files = read('src/containers/sidepanel/components/files/index.js')
  assert.match(files, /<Tooltip[\s>]/)
  const m = files.match(/import\s*\{([^}]*)\}\s*from\s*'antd'/)
  assert.ok(m, 'antd import block not found in files/index.js')
  const names = m[1].split(',').map(s => s.trim()).filter(Boolean)
  assert.ok(names.includes('Tooltip'), 'Tooltip must be imported from antd by files/index.js')
})

test('AGENTS editor pane height chain + no divider under Files AGENTS row (UAT regressions)', () => {
  const sidepanel = read('src/containers/sidepanel/index.js')
  assert.match(sidepanel, /agentContextView \|\| this\.props\.ui\.skillFileView\) \? 'full-height-pane' : undefined/)
  const scss = read('src/containers/sidepanel/components/macro/agent_context_view.scss')
  assert.match(scss, /\.agent-context-container \{[^}]*height: 100%/)
  const view = read('src/containers/sidepanel/components/macro/agent_context_view.tsx')
  assert.match(view, /editor\.setValue\(text\)/, 'editor mount must force draft text into UnControlled CodeMirror')
  const panelScss = read('src/containers/sidepanel/sidepanel.scss')
  const row = panelScss.match(/\.files-agent-context-row \{([\s\S]*?)\n  \}/)
  assert.ok(row, 'files-agent-context-row rule not found')
  assert.doesNotMatch(row[1], /border-bottom/, 'AGENTS row must not render a divider under it (owner UAT)')
})

test('skills browser + pane-click focus wiring (owner UAT 2026-12-21)', () => {
  const files = read('src/containers/sidepanel/components/files/index.js')
  assert.match(files, /buildSyntheticTreeNodes/)
  assert.match(files, /listSkillTree\(\)/)
  assert.match(files, /skillFileView: `\$\{slug\}/)
  const macro = read('src/containers/sidepanel/components/macro/index.js')
  assert.match(macro, /skillFileView: \(state\.ui && state\.ui\.skillFileView\) \|\| null/)
  assert.match(macro, /<SkillFileView path=\{this\.props\.skillFileView\} \/>/)
  const sidepanel = read('src/containers/sidepanel/index.js')
  assert.match(sidepanel, /onTabClick=\{this\.onClickTab\}/)
  assert.match(sidepanel, /onClickTab = \(activeKey\) =>/)
  const aiChat = read('src/containers/sidepanel/components/ai_chat/index.tsx')
  assert.match(aiChat, /onClick=\{this\.onSurfaceClick\}/)
  assert.match(aiChat, /onSurfaceClick = \(e: React\.MouseEvent\) =>/)
  const vi = read('src/i18n/vi.js')
  for (const key of ['skillsSection', 'skillsEmpty']) assert.match(vi, new RegExp(`${key}:`), `missing vi key ${key}`)
  assert.match(vi, /skillFile: \{/)
  assert.match(vi, /skillsPartial:/)
  const skillView = read('src/containers/sidepanel/components/macro/skill_file_view.tsx')
  assert.match(skillView, /skillDrafts = new Map/)
  assert.match(skillView, /loadSeq/)
  assert.match(skillView, /isCurrent\(seq, path, homeKey, 'load', gen\)/)
  assert.match(skillView, /homeKey !== this\.loadedHomeKey/)
  assert.match(files, /skillsLoadSeq/)
  assert.match(files, /componentDidUpdate \(prevProps\)/)
  assert.match(aiChat, /closest\('\.ai-conversation-item'\)/)
  assert.doesNotMatch(aiChat, /closest\('\.ai-conversation'\)/)
  assert.match(aiChat, /getSelection\(\)/)
  assert.match(skillView, /openGeneration/)
  assert.match(skillView, /baseline: submittedText, revision: result\.revision/)
  assert.match(skillView, /interim\.text !== submittedText/)
  assert.match(skillView, /saveInFlight\.get\(key\)/)
  assert.match(skillView, /trackSaveStart\(key\)/)
  assert.match(skillView, /saveChains\.get\(key\)/)
  assert.match(skillView, /pendingSave/)
  assert.match(skillView, /writeSkillFile\(slug, rel, submittedText, freshRevision, homeKey\)/)
  assert.match(skillView, /revisionListeners\.add\(this\.revisionListener\)/)
  assert.match(skillView, /revisionListeners\.delete\(this\.revisionListener\)/)
  assert.match(skillView, /notifySkillRevision\(key, submittedText, result\.revision\)/)
})

test('UAT round2: AGENTS/Skills below search as collapsible tree, no welcome suggestions, empty-conversation click focuses', () => {
  const files = read('src/containers/sidepanel/components/files/index.js')
  assert.match(files, /mergeSyntheticTreeNodes = \(nodes\)/)
  assert.match(files, /__rpa-agents__/)
  assert.match(files, /__rpa-skills__/)
  assert.match(files, /firstFileIdx/)
  assert.match(files, /firstFolderIdx/)
  assert.match(files, /nodes=\{mergedNodes\}/)
  assert.doesNotMatch(files, /renderSkillsSection/)
  assert.doesNotMatch(files, /skillsRootOpen/)
  const aiChat = read('src/containers/sidepanel/components/ai_chat/index.tsx')
  assert.doesNotMatch(aiChat, /ai-example-prompts/)
  assert.doesNotMatch(aiChat, /welcomeIntro/)
  assert.doesNotMatch(aiChat, /examplePrompts/)
  assert.match(aiChat, /range\.getClientRects\(\)/)
  assert.match(aiChat, /createTreeWalker\(itemEl, NodeFilter\.SHOW_TEXT\)/)
  assert.match(aiChat, /range\.setStart\(textNode, first\)/)
  assert.match(aiChat, /range\.setEnd\(textNode, last \+ 1\)/)
  assert.match(files, /macrosExtra\[id\]/)
  assert.match(files, /isSyntheticEntry\(data\)/)
  assert.match(files, /openSyntheticEntry/)
})

test('UAT round3: tree metrics match macro tree, Xoá chat deletes session, header new-session button', () => {
  const panelScss = read('src/containers/sidepanel/sidepanel.scss')
  const row = panelScss.match(/\.files-agent-context-row \{([\s\S]*?)\n  \}/)
  assert.ok(row, 'AGENTS row rule not found')
  assert.match(row[1], /margin-top: 10px/)
  assert.match(row[1], /padding: 5px 10px/)
  assert.match(row[1], /font-size: 14px/)
  assert.doesNotMatch(panelScss, /files-skills-section/)
  assert.match(panelScss, /\.files-skills-partial \{/)
  const aiChat = read('src/containers/sidepanel/components/ai_chat/index.tsx')
  assert.match(aiChat, /deleteActiveSession = async/)
  assert.match(aiChat, /deleteStoredSession\(id\)/)
  assert.match(aiChat, /if \(key === 'clear'\) this\.deleteActiveSession\(\)/)
  assert.match(aiChat, /ai-session-new-button/)
  assert.match(aiChat, /handleHeaderNewChat/)
  assert.match(aiChat, /M16 19h6/)
  assert.match(aiChat, /M19 16v6/)
  assert.doesNotMatch(aiChat, /M20\.385 6\.585/)
  assert.match(aiChat, /deleteActiveSession = async[\s\S]*?Modal\.confirm\(/)
  assert.match(aiChat, /runSeq === beforeSeq/)
  assert.doesNotMatch(aiChat, /clearChat = async/)
})

test('UAT round4 tree integration: macrosExtra wired, CTA keeps synthetic tree, skills refresh subscription, no synthetic context button', () => {
  const files = read('src/containers/sidepanel/components/files/index.js')
  assert.match(files, /macrosExtra: state\.editor\.macrosExtra/)
  assert.match(files, /onAgentContextChanged/)
  assert.match(files, /event\.type === 'skills'/)
  assert.equal((files.match(/<FileTree/g) || []).length >= 2, true, 'CTA branch must also render the synthetic tree')
  const treeFile = read('src/components/tree_file.tsx')
  assert.match(treeFile, /startsWith\('__rpa-'\)/)
  assert.match(treeFile, /renderFileItemExtra[\s\S]*?return null/)
})
