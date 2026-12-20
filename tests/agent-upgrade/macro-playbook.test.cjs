'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const ts = require('typescript')

function transpileAndLoad(rel, mocks = {}, globals = {}, append = '') {
  const source = read(rel)
  const javascript = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
    useDefineForClassFields: false
  } }).outputText + append
  const module = { exports: {} }
  const context = {
    module,
    exports: module.exports,
    require: (name) => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : {},
    console,
    crypto: require('node:crypto').webcrypto,
    ...globals
  }
  vm.runInNewContext(javascript, context, { filename: rel })
  return module.exports
}

function loadPlaybook() {
  const source = read('src/services/ai/macro_agent/prompt_playbook.ts')
  const executable = source.replace(/export const /g, 'const ') + '\nmodule.exports = { MACRO_FILE_PLAYBOOK, AGENTS_SKILLS_PLAYBOOK }'
  const context = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(executable, context)
  return context.module.exports.MACRO_FILE_PLAYBOOK
}

function loadAgentsSkillsPlaybook() {
  const source = read('src/services/ai/macro_agent/prompt_playbook.ts')
  const executable = source.replace(/export const /g, 'const ') + '\nmodule.exports = { MACRO_FILE_PLAYBOOK, AGENTS_SKILLS_PLAYBOOK }'
  const context = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(executable, context)
  return context.module.exports.AGENTS_SKILLS_PLAYBOOK
}

test('macro playbook is concise and covers safe library workflow, cleanup, and Browser storage truth', () => {
  const playbook = loadPlaybook()
  assert.ok(Buffer.byteLength(playbook, 'utf8') <= 1600)
  for (const expected of ['expectedRevision', 'stale-revision', 'AI Generated/uat_test', 'Browser storage, macros live in browser storage, not disk files', 'delete_macro_file', 'restore_macro_trash', 'Never delete existing user macros', 'interrupted turn']) {
    assert.ok(playbook.toLowerCase().includes(expected.toLowerCase()), `missing playbook guidance: ${expected}`)
  }
  assert.equal(playbook.includes('\\n\\nEnvironment:'), false)
})

test('all eight file tools are defined and dispatched; playbook follows Environment/style and stub version is bumped', () => {
  const tools = read('src/services/ai/macro_agent/tools.ts')
  const service = read('src/services/ai/macro_agent/service.ts')
  const names = ['list_macro_files', 'read_macro_file', 'create_macro_file', 'update_macro_file', 'rename_macro_file', 'delete_macro_file', 'list_macro_trash', 'restore_macro_trash']
  for (const name of names) {
    assert.match(tools, new RegExp(`name: '${name}'`))
    assert.match(tools, new RegExp(`case '${name}'`))
  }
  assert.match(service, /UIV_PROMPT_STUB_VERSION = 3/)
  assert.match(service, /blocks\.workspaceLine \|\| ''/)
  assert.match(service, /MACRO_FILE_PLAYBOOK,\s*blocks\.playbookAgentsSkills \|\| AGENTS_SKILLS_PLAYBOOK/)
  assert.match(service, /const at = full\.lastIndexOf\('\\n\\nEnvironment: '\)/)
})

test('provider request contains the runtime playbook after Environment and UIV stub version 3 keeps it', async () => {
  const playbook = loadPlaybook()
  const config = { aiMacroAgentSystemPrompt: '', aiChatStyle: 'test style', ocrEngine: 98, aiDevLocalPrompt: false, uivisionEngine: 'standard' }
  const store = { getState: () => ({ config, editor: { editing: { meta: { src: null }, commands: [], script: '' } }, logs: [] }), dispatch: () => {} }
  let providerConfig
  const requests = []
  const mocks = {
    '@anthropic-ai/sdk': { __esModule: true, default: class Anthropic {} },
    '@/services/usage': { reportUsage: () => {} },
    '@/common/constant': { DEFAULT_AI_CHAT_STYLE: 'balanced' },
    '@/services/xmodules2/routing': { getXModuleVersion: () => 'test-version' },
    '@/common/web_extension': { __esModule: true, default: { runtime: { getManifest: () => ({ version: 'test' }) } } },
    '@/redux': { store },
    '@/common/ipc/ipc_cs': { __esModule: true, default: { ask: () => Promise.resolve() } },
    '@/common/convert_utils': { toJSONString: value => JSON.stringify(value) },
    '@/common/dom_utils': { isFirefox: () => false },
    '@/common/ts_utils': { isMac: () => false, isWindows: () => true },
    '@/config/preinstall_js_scripts': { STARTER_SCRIPT: 'starter' },
    '@/common/utils': { delayMs: () => Promise.resolve() },
    '@/common/uiv_link': { chatCompletionsUrl: url => `${url}/chat/completions` },
    '@/services/xmodules2/native': { getXModule2API: () => ({ getVersion: async () => '1' }) },
    '@/modules/ocr': { isXModuleOcrAvailable: async () => false },
    '../anthropic': { NO_ANTHROPIC_API_KEY_ERROR: 'no key' },
    '../computer_use/service': { getAIProviderConfig: () => providerConfig },
    '@/common/firefox_permission': { ensureAllUrlsPermission: async () => {} },
    '../uivision_free_tier': { isFreeTierConsentPending: () => false, mapUIVisionFreeTierError: () => null, uivInstallHeader: () => ({}) },
    '../openai_compatible/reasoning': { openrouterReasoningParam: () => ({}), isReasoningMandatoryError: () => false, markReasoningMandatory: () => {} },
    './tools': { MACRO_AGENT_TOOLS: [], MacroAgentTools: class MacroAgentTools { async execute() { return { text: 'ok' } } }, isUntouchedPreinstallDemo: () => false, parseToolCallArgumentsLenient: JSON.parse, describeJsonParseError: String },
    './prompt_playbook': { MACRO_FILE_PLAYBOOK: playbook, AGENTS_SKILLS_PLAYBOOK: loadAgentsSkillsPlaybook() },
    './agent_context': { getAgentContextService: () => ({ refreshPromptSnapshot: async () => ({ workspaceLine: '', agentsBlock: '', skillsBlock: '', errors: {} }) }) },
    './prompt_context': { sanitizeInjected: (x) => x },
    '@macro-agent-prompt': { MACRO_AGENT_SYSTEM_PROMPT: 'base prompt' },
    '@/i18n': { t: key => key }
  }
  const serviceModule = transpileAndLoad('src/services/ai/macro_agent/service.ts', mocks, {
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body))
      return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: 'done' } }], usage: {} }) }
    },
    window: { dispatchEvent: () => {} },
    Event: class Event { constructor(type) { this.type = type } }
  })
  const run = async (provider, devLocalPrompt = false) => {
    providerConfig = { provider, model: 'test-model', baseURL: 'https://provider.test', label: provider === 'uivision' ? 'Ui.Vision AI' : 'Own key', apiKey: '', tier: 'free' }
    config.aiDevLocalPrompt = devLocalPrompt
    const service = new serviceModule.MacroAgentService({ logMessage: () => {}, shouldStop: () => false, captureScreenShotFunction: async () => new ArrayBuffer(0) })
    await service.run('test request')
    return requests[requests.length - 1].messages[0].content
  }

  const ownKeyPrompt = await run('openai')
  const ownEnv = ownKeyPrompt.indexOf('\n\nEnvironment:')
  const ownPlaybook = ownKeyPrompt.indexOf('Manage the whole macro library')
  assert.ok(ownEnv >= 0 && ownPlaybook > ownEnv)
  assert.ok(ownKeyPrompt.includes('restore_macro_trash'))

  const stubPrompt = await run('uivision')
  const stubEnv = stubPrompt.indexOf('Environment:')
  const stubPlaybook = stubPrompt.indexOf('Manage the whole macro library')
  assert.match(stubPrompt, /^UIV-PROMPT: v3\n/)
  assert.ok(stubEnv >= 0 && stubPlaybook > stubEnv)
  assert.ok(stubPrompt.includes('restore_macro_trash'))

  const localPrompt = await run('uivision', true)
  assert.doesNotMatch(localPrompt, /^UIV-PROMPT:/)
  assert.ok(localPrompt.indexOf('Manage the whole macro library') > localPrompt.indexOf('Environment:'))
})

test('MCP delete_macro runtime propagates a failing macro-file tool result', async () => {
  const mocks = { './peer_pull': { registerSendToSessionHandler: () => {} } }
  const bridge = transpileAndLoad('src/services/mcp_bridge/index.ts', mocks, {}, '\nexports.__testClient = McpBridgeClient')
  const client = new bridge.__testClient()
  const calls = []
  const logs = []
  client.resolveMacroNode = async () => ({ fullPath: 'AI Generated/test.js', relativePath: 'AI Generated/test.js' })
  client.nodeDisplayName = () => 'AI Generated/test.js'
  client.getTools = () => ({ execute: async (name) => {
    calls.push(name)
    return name === 'read_macro_file'
      ? { text: JSON.stringify({ revision: 'fresh-revision' }) }
      : { text: 'Tool delete_macro_file failed: trash-uncertain', isError: true }
  } })
  client.log = text => logs.push(text)
  const result = await client.deleteMacro('test.js')
  assert.deepEqual(calls, ['read_macro_file', 'delete_macro_file'])
  assert.equal(result.isError, true)
  assert.match(result.text, /trash-uncertain/)
  assert.deepEqual(logs, [])
})

test('editor guard rejects updating the exact open macro at runtime', async () => {
  const { createMacroFileOps } = require('../../src/services/ai/macro_agent/macro_file_ops')
  const storage = {
    isWin32Path: () => true,
    getPathLib: () => require('node:path').posix,
    dirPath: dir => dir === '/' ? '/home/macro' : `/home/macro/${dir}`,
    filePath: id => `/home/macro/${id}`,
    async list() { return [{ name: 'test.js', relativePath: 'test.js', fullPath: '/home/macro/test.js', isFile: true, isDirectory: false, size: 10 }] },
    async read() { return { name: 'test.js', data: { script: 'original', commands: [] } } },
    async stat() { return { size: 10, lastModified: new Date(1), isFile: true } },
    async write() { throw new Error('write must be blocked by the editor guard') }
  }
  const store = { getState: () => ({ editor: { editing: { meta: { src: { id: '/home/macro/test.js' } } } } }), dispatch: () => {} }
  const manager = { getMacroStorage: () => storage, getCurrentStrategyType: () => 'XFile' }
  const mocks = {
    '@/common/web_extension': { __esModule: true, default: { storage: { local: { get: async () => ({}), set: async () => {} } } } },
    '@/redux': { store },
    '@/services/storage': { getStorageManager: () => manager, StorageStrategyType: { Browser: 'Browser' } },
    '@/services/xmodules/xfile': { getXFile: () => ({ getCachedConfig: () => ({ rootDir: '/home' }) }) },
    '@/services/filesystem': { getNativeFileSystemAPI: () => ({}) },
    '@/services/storage/trash/file_trash': { createFileTrash: () => ({}) },
    '@/services/storage/browser_macro_physical': { createBrowserMacroPhysical: () => ({}) },
    './macro_file_ops': { createBrowserMacroTrash: () => ({}), createMacroFileOps },
    '@/recomputed': { hasUnsavedMacro: () => false },
    '@/actions': {},
    '@/actions/action_types': { types: {} },
    '@/services/desktop_border': {},
    '@/services/desktop_app': {},
    '@/services/xy': {},
    '@/services/xmodules2/routing': {},
    '@/modules/script_runner': {},
    '@/modules/js_transpile': {},
    '@/modules/ocr': {},
    '../computer_use/computer_use': { __esModule: true, default: class ComputerUse {} }
  }
  const toolsModule = transpileAndLoad('src/services/ai/macro_agent/tools.ts', mocks)
  const tools = new toolsModule.MacroAgentTools({ logMessage: () => {}, shouldStop: () => false, captureScreenShotFunction: async () => new ArrayBuffer(0) })
  const result = await tools.execute('update_macro_file', { id: 'test.js', expectedRevision: 'not-needed', script: 'replacement' })
  assert.equal(result.isError, true)
  assert.match(result.text, /macro-open-in-editor/)
})

test('removeTestCase propagates storage rejection and MCP delete uses revision-guarded Trash', () => {
  const actions = read('src/actions/index.js')
  const removeStart = actions.indexOf('export function removeTestCase')
  const removeEnd = actions.indexOf('export function removeCurrentTestCase', removeStart)
  const removeBody = actions.slice(removeStart, removeEnd)
  assert.match(removeBody, /\.then\(\(result\) =>/)
  assert.doesNotMatch(removeBody, /\.catch\(e => log\.error/)
  assert.match(actions.slice(removeEnd, removeEnd + 250), /return removeTestCase\(id\)/)

  const bridge = read('src/services/mcp_bridge/index.ts')
  const deleteStart = bridge.indexOf('private deleteMacro = async')
  const deleteEnd = bridge.indexOf('\n  }\n}', deleteStart)
  const deleteBody = bridge.slice(deleteStart, deleteEnd)
  assert.match(deleteBody, /execute\('read_macro_file'/)
  assert.match(deleteBody, /execute\('delete_macro_file'/)
  assert.match(deleteBody, /if \(removed\.isError\)/)
  assert.match(deleteBody, /recoverable Trash/)
  assert.doesNotMatch(deleteBody, /removeTestCase\(/)
})

test('repeated identical assistant preamble across tool iterations is shown only once', async () => {
  const playbook = loadPlaybook()
  const config = { aiMacroAgentSystemPrompt: '', aiChatStyle: 'test style', ocrEngine: 98, aiDevLocalPrompt: false, uivisionEngine: 'standard' }
  const store = { getState: () => ({ config, editor: { editing: { meta: { src: null }, commands: [], script: '' } }, logs: [] }), dispatch: () => {} }
  let providerConfig = { provider: 'openai', model: 'test-model', baseURL: 'https://provider.test', label: 'Own key', apiKey: '', tier: 'free' }
  const logs = []
  const toolCall = (id) => ({ id, type: 'function', function: { name: 'noop_tool', arguments: '{}' } })
  const responses = [
    { choices: [{ message: { role: 'assistant', content: 'same preamble', tool_calls: [toolCall('c1')] } }], usage: {} },
    { choices: [{ message: { role: 'assistant', content: 'same preamble', tool_calls: [toolCall('c2')] } }], usage: {} },
    { choices: [{ message: { role: 'assistant', content: 'final answer' } }], usage: {} }
  ]
  const mocks = {
    '@anthropic-ai/sdk': { __esModule: true, default: class Anthropic {} },
    '@/services/usage': { reportUsage: () => {} },
    '@/common/constant': { DEFAULT_AI_CHAT_STYLE: 'balanced' },
    '@/services/xmodules2/routing': { getXModuleVersion: () => 'test-version' },
    '@/common/web_extension': { __esModule: true, default: { runtime: { getManifest: () => ({ version: 'test' }) } } },
    '@/redux': { store },
    '@/common/ipc/ipc_cs': { __esModule: true, default: { ask: () => Promise.resolve() } },
    '@/common/convert_utils': { toJSONString: value => JSON.stringify(value) },
    '@/common/dom_utils': { isFirefox: () => false },
    '@/common/ts_utils': { isMac: () => false, isWindows: () => true },
    '@/config/preinstall_js_scripts': { STARTER_SCRIPT: 'starter' },
    '@/common/utils': { delayMs: () => Promise.resolve() },
    '@/common/uiv_link': { chatCompletionsUrl: url => `${url}/chat/completions` },
    '@/services/xmodules2/native': { getXModule2API: () => ({ getVersion: async () => '1' }) },
    '@/modules/ocr': { isXModuleOcrAvailable: async () => false },
    '../anthropic': { NO_ANTHROPIC_API_KEY_ERROR: 'no key' },
    '../computer_use/service': { getAIProviderConfig: () => providerConfig },
    '@/common/firefox_permission': { ensureAllUrlsPermission: async () => {} },
    '../uivision_free_tier': { isFreeTierConsentPending: () => false, mapUIVisionFreeTierError: () => null, uivInstallHeader: () => ({}) },
    '../openai_compatible/reasoning': { openrouterReasoningParam: () => ({}), isReasoningMandatoryError: () => false, markReasoningMandatory: () => {} },
    './tools': { MACRO_AGENT_TOOLS: [], MacroAgentTools: class MacroAgentTools { async execute() { return { text: 'ok' } } }, isUntouchedPreinstallDemo: () => false, parseToolCallArgumentsLenient: JSON.parse, describeJsonParseError: String },
    './prompt_playbook': { MACRO_FILE_PLAYBOOK: playbook, AGENTS_SKILLS_PLAYBOOK: loadAgentsSkillsPlaybook() },
    './agent_context': { getAgentContextService: () => ({ refreshPromptSnapshot: async () => ({ workspaceLine: '', agentsBlock: '', skillsBlock: '', errors: {} }) }) },
    './prompt_context': { sanitizeInjected: (x) => x },
    '@macro-agent-prompt': { MACRO_AGENT_SYSTEM_PROMPT: 'base prompt' },
    '@/i18n': { t: key => key }
  }
  const serviceModule = transpileAndLoad('src/services/ai/macro_agent/service.ts', mocks, {
    fetch: async () => ({ ok: true, json: async () => responses.shift() }),
    window: { dispatchEvent: () => {} },
    Event: class Event { constructor(type) { this.type = type } }
  })
  const service = new serviceModule.MacroAgentService({ logMessage: (msg, sender) => logs.push({ msg, sender }), shouldStop: () => false, captureScreenShotFunction: async () => new ArrayBuffer(0) })
  await service.run('test request')
  const aiTexts = logs.filter(l => l.sender === 'ai').map(l => l.msg)
  assert.equal(aiTexts.filter(m => m === 'same preamble').length, 1)
  assert.equal(aiTexts.filter(m => m === 'final answer').length, 1)
})
