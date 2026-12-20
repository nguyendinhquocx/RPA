'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const root = path.resolve(__dirname, '../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8')

function loadService(provider, responseQueue, captures, storageMode = 'XFile') {
  const serviceSource = read('src/services/ai/macro_agent/service.ts')
  const javascript = ts.transpileModule(serviceSource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, useDefineForClassFields: false
  } }).outputText
  let blockVersion = 1
  const providerConfig = { provider, model: 'test-model', baseURL: 'https://provider.test', label: provider === 'uivision' ? 'Ui.Vision AI' : 'Own key', apiKey: 'key', tier: 'free' }
  const config = { aiMacroAgentSystemPrompt: '', aiChatStyle: 'plain', ocrEngine: 98, aiDevLocalPrompt: false, uivisionEngine: 'standard' }
  const store = { getState: () => ({ config, editor: { editing: { meta: { src: null }, commands: [], script: '' } }, logs: [] }), dispatch: () => {} }
  const contextService = {
    markSkillsDirty() {},
    async refreshPromptSnapshot(options) {
      captures.refreshes.push(options || {})
      return {
        agentsBlock: storageMode === 'XFile' ? `PERSISTENT RULES — fixture version ${blockVersion}` : '',
        skillsBlock: storageMode === 'XFile' ? `SKILLS CATALOG fixture version ${blockVersion}` : '',
        workspaceLine: storageMode === 'XFile'
          ? 'WORKSPACE: storage mode = XFile; macro files = real files under the workspace macro folder; AGENTS.md = available; skills = available.'
          : 'WORKSPACE: storage mode = Browser; macro files = browser storage (not disk files); AGENTS.md = unavailable (needs XFile/hard-drive storage); skills = unavailable.',
        errors: {}
      }
    }
  }
  class MacroAgentTools {
    constructor() {}
    async execute(name, args) {
      captures.tools.push(name)
      if (name === 'update_agent_context' || name === 'write_skill' || name === 'delete_skill' || name === 'restore_skill') blockVersion += 1
      return { text: JSON.stringify({ ok: true }) }
    }
  }
  class Anthropic {
    constructor() { this.messages = { create: async options => { captures.anthropic.push(options); return responseQueue.shift() } } }
  }
  const mocks = {
    '@anthropic-ai/sdk': { __esModule: true, default: Anthropic },
    '@/services/usage': { reportUsage: () => {} },
    '@/common/constant': { DEFAULT_AI_CHAT_STYLE: 'balanced' },
    '@/services/xmodules2/routing': { getXModuleVersion: () => 'test-version' },
    '@/common/web_extension': { __esModule: true, default: { runtime: { getManifest: () => ({ version: 'test' }) } } },
    '@/redux': { store },
    '@/common/ipc/ipc_cs': { __esModule: true, default: { ask: async () => {} } },
    '@/common/convert_utils': { toJSONString: value => JSON.stringify(value) },
    '@/common/dom_utils': { isFirefox: () => false },
    '@/common/ts_utils': { isMac: () => false, isWindows: () => true },
    '@/config/preinstall_js_scripts': { STARTER_SCRIPT: 'starter' },
    '@/common/utils': { delayMs: async () => {} },
    '@/common/uiv_link': { chatCompletionsUrl: url => `${url}/chat/completions` },
    '@/services/xmodules2/native': { getXModule2API: () => ({ getVersion: async () => '1' }) },
    '@/modules/ocr': { isXModuleOcrAvailable: async () => false },
    '../anthropic': { NO_ANTHROPIC_API_KEY_ERROR: 'no key' },
    '../computer_use/service': { getAIProviderConfig: () => providerConfig },
    '@/common/firefox_permission': { ensureAllUrlsPermission: async () => true },
    '../uivision_free_tier': { isFreeTierConsentPending: () => false, mapUIVisionFreeTierError: () => null, uivInstallHeader: () => ({}) },
    '../openai_compatible/reasoning': { openrouterReasoningParam: () => ({}), isReasoningMandatoryError: () => false, markReasoningMandatory: () => {} },
    '../computer_use/model': {},
    './tools': { MACRO_AGENT_TOOLS: [], MacroAgentTools, isUntouchedPreinstallDemo: () => false, parseToolCallArgumentsLenient: JSON.parse, describeJsonParseError: String },
    './prompt_playbook': { MACRO_FILE_PLAYBOOK: 'MACRO FILE PLAYBOOK', AGENTS_SKILLS_PLAYBOOK: 'AGENT SKILLS PLAYBOOK' },
    './agent_context': { getAgentContextService: () => contextService },
    './prompt_context': { sanitizeInjected: text => String(text).replace(/\r\n?/g, '\n').replace(/\x00/g, '').replace(/\n\nEnvironment:[ \t]?/g, '\n\n[Env]: ') },
    '@macro-agent-prompt': { MACRO_AGENT_SYSTEM_PROMPT: 'base prompt' },
    '@/i18n': { t: key => key }
  }
  const module = { exports: {} }
  const globals = {
    fetch: async (_url, options) => {
      captures.openai.push(JSON.parse(options.body))
      const response = responseQueue.shift()
      return {
        ok: !(response && response.httpFailure),
        status: response && response.httpFailure ? 400 : 200,
        json: async () => response,
        text: async () => response && response.errorText || ''
      }
    },
    window: { dispatchEvent: () => {} }, Event: class Event { constructor(type) { this.type = type } },
    console, Date, Set, Map, Promise
  }
  vm.runInNewContext(javascript, {
    module, exports: module.exports,
    require: name => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : {},
    ...globals
  }, { filename: 'service.ts' })
  return { service: new module.exports.MacroAgentService({ logMessage: () => {}, shouldStop: () => false, captureScreenShotFunction: async () => new ArrayBuffer(0) }), config }
}

const openaiToolResponse = {
  choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'update_agent_context', arguments: '{"mode":"append","content":"remember","expectedRevision":"r1"}' } }] }, finish_reason: 'tool_calls' }], usage: {}
}
const openaiFinalResponse = { choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }], usage: {} }
const anthropicToolResponse = { content: [{ type: 'tool_use', id: 'call-1', name: 'update_agent_context', input: { mode: 'append', content: 'remember', expectedRevision: 'r1' } }], stop_reason: 'tool_use', usage: {} }
const anthropicFinalResponse = { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', usage: {} }

test('OpenAI and Anthropic request bodies refresh AGENTS and Skills after a tool write in the same turn', async () => {
  const openaiCaptures = { openai: [], anthropic: [], tools: [], refreshes: [] }
  const openai = loadService('openai', [openaiToolResponse, openaiFinalResponse], openaiCaptures)
  await openai.service.run('remember this')
  assert.equal(openaiCaptures.openai.length, 2)
  const firstOpenAI = openaiCaptures.openai[0].messages[0].content
  const secondOpenAI = openaiCaptures.openai[1].messages[0].content
  assert.match(firstOpenAI, /fixture version 1/)
  assert.match(secondOpenAI, /fixture version 2/)
  assert.ok(secondOpenAI.indexOf('WORKSPACE:') < secondOpenAI.indexOf('MACRO FILE PLAYBOOK'))
  assert.ok(secondOpenAI.indexOf('MACRO FILE PLAYBOOK') < secondOpenAI.indexOf('AGENT SKILLS PLAYBOOK'))
  assert.ok(secondOpenAI.indexOf('AGENT SKILLS PLAYBOOK') < secondOpenAI.indexOf('PERSISTENT RULES'))
  assert.ok(secondOpenAI.indexOf('PERSISTENT RULES') < secondOpenAI.indexOf('SKILLS CATALOG'))

  const anthropicCaptures = { openai: [], anthropic: [], tools: [], refreshes: [] }
  const anthropic = loadService('anthropic', [anthropicToolResponse, anthropicFinalResponse], anthropicCaptures)
  await anthropic.service.run('remember this')
  assert.equal(anthropicCaptures.anthropic.length, 2)
  assert.match(anthropicCaptures.anthropic[0].system[0].text, /fixture version 1/)
  assert.match(anthropicCaptures.anthropic[1].system[0].text, /fixture version 2/)
  assert.equal(anthropicCaptures.tools[0], 'update_agent_context')
})

test('Ui.Vision stub retains Environment and appended workspace/playbooks/context blocks at v3', async () => {
  const captures = { openai: [], anthropic: [], tools: [], refreshes: [] }
  const loaded = loadService('uivision', [openaiFinalResponse], captures)
  await loaded.service.run('hello')
  const system = captures.openai[0].messages[0].content
  assert.match(system, /^UIV-PROMPT: v3\nEnvironment:/)
  assert.match(system, /WORKSPACE: storage mode = XFile/)
  assert.match(system, /MACRO FILE PLAYBOOK/)
  assert.match(system, /AGENT SKILLS PLAYBOOK/)
  assert.match(system, /PERSISTENT RULES — fixture version 1/)
  assert.match(system, /SKILLS CATALOG fixture version 1/)
})

test('Browser mode explains that context/skills need XFile while macros stay in browser storage', async () => {
  const captures = { openai: [], anthropic: [], tools: [], refreshes: [] }
  const loaded = loadService('openai', [openaiFinalResponse], captures, 'Browser')
  await loaded.service.run('hello')
  const prompt = captures.openai[0].messages[0].content
  assert.match(prompt, /storage mode = Browser/)
  assert.match(prompt, /browser storage \(not disk files\)/)
  assert.match(prompt, /AGENTS\.md = unavailable \(needs XFile\/hard-drive storage\)/)
  assert.doesNotMatch(prompt, /PERSISTENT RULES — fixture version/)
  assert.doesNotMatch(prompt, /SKILLS CATALOG fixture version/)
})

test('E712 fallback retries with the full prompt and keeps runtime context blocks', async () => {
  const captures = { openai: [], anthropic: [], tools: [], refreshes: [] }
  const failed = { httpFailure: true, errorText: 'E712 prompt files unavailable' }
  const loaded = loadService('uivision', [failed, openaiFinalResponse], captures)
  await loaded.service.run('fallback check')
  assert.equal(captures.openai.length, 2)
  assert.match(captures.openai[0].messages[0].content, /^UIV-PROMPT: v3/)
  assert.doesNotMatch(captures.openai[1].messages[0].content, /^UIV-PROMPT:/)
  assert.match(captures.openai[1].messages[0].content, /PERSISTENT RULES — fixture version 1/)
  assert.match(captures.openai[1].messages[0].content, /SKILLS CATALOG fixture version 1/)
})
