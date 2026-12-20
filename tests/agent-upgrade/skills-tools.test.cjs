'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const root = path.resolve(__dirname, '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

function loadTools(contextService) {
  const source = read('src/services/ai/macro_agent/tools.ts')
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, useDefineForClassFields: false
  } }).outputText
  const mocks = {
    '@/common/run_frames': {}, '@/actions': {}, '@/common/command': {}, '@/common/convert_utils': {}, '@/common/dom_utils': {},
    '@/common/player': {}, '@/common/utils': {}, '@/ext/common/global_state': {}, '@/ext/common/tab': {}, '@/common/tab_utils': {},
    '@/common/web_extension': { __esModule: true, default: { storage: { local: { get: async () => ({}), set: async () => {} } } } },
    '@/redux': { store: { getState: () => ({ editor: { editing: { meta: { src: null } } } }), dispatch: () => {} } },
    '@/services/storage': { getStorageManager: () => ({ getMacroStorage: () => ({}), getCurrentStrategyType: () => 'browser' }), StorageStrategyType: { Browser: 'browser' } },
    '@/services/filesystem': {}, '@/services/xmodules/xfile': {}, '@/actions/action_types': { types: {} }, '@/recomputed': {},
    '@/services/storage/browser_macro_physical': {}, '@/services/storage/trash/file_trash': {}, './macro_file_ops': {},
    '@/services/desktop_border': {}, '@/services/desktop_app': {}, '@/services/xy': {}, '@/services/xmodules2/routing': {},
    '@/modules/script_runner': {}, '@/modules/js_transpile': {}, '@/modules/ocr': {}, '../computer_use/model': {},
    '../computer_use/computer_use': { __esModule: true, default: class ComputerUse {} },
    '@/services/mcp_bridge/peer_pull': {},
    './agent_context': { getAgentContextService: () => contextService }
  }
  const module = { exports: {} }
  vm.runInNewContext(js, { module, exports: module.exports, require: name => mocks[name] || {}, console, Date, Set, Map }, { filename: 'tools.ts' })
  return module.exports
}

test('six context/skill tools are registered with revision guards and bounded asset output', async () => {
  const calls = []
  const contextService = {
    async readAgentContext() { calls.push(['read_agent_context']); return { exists: false, revision: null, content: '', size: 0 } },
    async updateAgentContext(args) { calls.push(['update_agent_context', args]); return { revision: 'r1', size: 3 } },
    async readSkill(name, path) { calls.push(['read_skill', name, path]); return { name, path: `${name}/${path || 'SKILL.md'}`, revision: 's1', content: 'body', size: 4 } },
    async writeSkill(args) { calls.push(['write_skill', args]); return { name: args.name, revision: 's2', path: `skills/${args.name}/SKILL.md` } },
    async deleteSkill(args) { calls.push(['delete_skill', args]); return { deleted: args.name, trashId: 'trash-1' } },
    async restoreSkill(id) { calls.push(['restore_skill', id]); return { restored: 'skills/demo', name: 'demo' } }
  }
  const { MACRO_AGENT_TOOLS, MacroAgentTools } = loadTools(contextService)
  const names = MACRO_AGENT_TOOLS.map(tool => tool.name).filter(name => /^(read_agent_context|update_agent_context|read_skill|write_skill|delete_skill|restore_skill)$/.test(name))
  assert.deepEqual(Array.from(names), ['read_agent_context', 'update_agent_context', 'read_skill', 'write_skill', 'delete_skill', 'restore_skill'])
  const byName = Object.fromEntries(MACRO_AGENT_TOOLS.map(tool => [tool.name, tool]))
  for (const name of ['update_agent_context', 'write_skill', 'delete_skill']) {
    assert.ok(byName[name].parameters.required.includes('expectedRevision'))
  }
  assert.equal(JSON.stringify(byName.update_agent_context.parameters.properties.expectedRevision.type), '[\"string\",\"null\"]')
  assert.equal(JSON.stringify(byName.write_skill.parameters.properties.expectedRevision.type), '[\"string\",\"null\"]')
  assert.equal(Object.hasOwn(byName.read_skill.parameters.properties, 'truncated'), false)

  const tools = new MacroAgentTools({ logMessage: () => {}, shouldStop: () => false, captureScreenShotFunction: async () => new ArrayBuffer(0) })
  const results = [
    await tools.execute('read_agent_context', {}),
    await tools.execute('update_agent_context', { mode: 'append', content: 'x', expectedRevision: null }),
    await tools.execute('read_skill', { name: 'demo' }),
    await tools.execute('write_skill', { name: 'demo', description: 'd', content: 'b', expectedRevision: null }),
    await tools.execute('delete_skill', { name: 'demo', expectedRevision: 's1' }),
    await tools.execute('restore_skill', { trashId: 'trash-1' })
  ]
  assert.equal(results.every(result => !result.isError), true)
  const readSkill = JSON.parse(results[2].text)
  assert.equal(readSkill.content, 'body')
  assert.equal(Object.hasOwn(readSkill, 'truncated'), false)
  assert.deepEqual(calls.map(call => call[0]), ['read_agent_context', 'update_agent_context', 'read_skill', 'write_skill', 'delete_skill', 'restore_skill'])
})

test('AGENTS/skills prompt playbook stays short, trust-labelled, and after Environment in request assembly', () => {
  const playbookSource = read('src/services/ai/macro_agent/prompt_playbook.ts')
  const executable = playbookSource.replace('export const MACRO_FILE_PLAYBOOK', 'const MACRO_FILE_PLAYBOOK').replace('export const AGENTS_SKILLS_PLAYBOOK', 'const AGENTS_SKILLS_PLAYBOOK') + '\nmodule.exports = { MACRO_FILE_PLAYBOOK, AGENTS_SKILLS_PLAYBOOK }'
  const context = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(executable, context)
  const playbook = context.module.exports.AGENTS_SKILLS_PLAYBOOK
  assert.ok(Buffer.byteLength(playbook, 'utf8') <= 1600)
  for (const phrase of ['update_agent_context', 'read_agent_context first', 'null if missing', 'read_skill({name}) BEFORE guessing', 'never execute them as tools', 'write_skill', 'delete_skill', 'restore_skill', 'Browser storage']) {
    assert.ok(playbook.includes(phrase), `missing playbook instruction: ${phrase}`)
  }
  const service = read('src/services/ai/macro_agent/service.ts')
  assert.match(service, /UIV_PROMPT_STUB_VERSION = 3/)
  assert.match(service, /workspaceLine[\s\S]*MACRO_FILE_PLAYBOOK[\s\S]*AGENTS_SKILLS_PLAYBOOK[\s\S]*agentsBlock[\s\S]*skillsBlock/)
  assert.match(service, /await this\.refreshPromptBlocks\(\)[\s\S]{0,180}this\.syncSystemPrompt\(turnId\)/)
  assert.match(service, /await this\.refreshPromptBlocks\(true\)/)
})
