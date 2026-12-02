#!/usr/bin/env node
// i18n audit for the RPA fork.
//
// Three checks, one exit code:
//   1. Dict parity — every t(key, vars) call site resolves to a real key in
//      src/i18n/vi.js, and ${placeholder} sets match exactly (both ways).
//   2. Call-site coverage — the inventory files (side panel UI + shared
//      dialogs/actions in scope) must not contain raw chrome text: JSX text,
//      UI attribute strings, prompt/confirm/modal config literals, toast
//      template literals. Violations are reported unless whitelisted in
//      scripts/i18n-whitelist.json (technical terms, runtime data strings).
//   3. Mutation self-test — the scanner and dict checks are themselves
//      tested against small fixtures: an untranslated literal MUST be
//      caught, a whitelisted literal MUST pass, a missing key / wrong
//      interpolation MUST fail. An audit that cannot fail is not trusted,
//      so the self-test runs on every invocation.
//
// Exit 0 = clean. Non-zero = findings (or a broken self-test).
// Usage: node scripts/i18n-audit.js [--dict-only]
'use strict'

const fs = require('fs')
const path = require('path')

const parser = require('@babel/parser')
const traverse = require('@babel/traverse').default

const ROOT = path.resolve(__dirname, '..')
const DICT_PATH = path.join(ROOT, 'src', 'i18n', 'vi.js')
const WHITELIST_PATH = path.join(ROOT, 'scripts', 'i18n-whitelist.json')

// ---------------------------------------------------------------------------
// Inventory: everything that renders side-panel chrome, plus the two shared
// surfaces the panel flows open (DaSetupDialog; the prompt/confirm/modal
// helpers in simple_actions.ts that the Files tab drives).
// ---------------------------------------------------------------------------

const INVENTORY_DIRS = [path.join(ROOT, 'src', 'containers', 'sidepanel')]
const INVENTORY_FILES = [
  path.join(ROOT, 'src', 'components', 'da_setup_dialog.js'),
  path.join(ROOT, 'src', 'actions', 'simple_actions.ts')
]
const SKIP_DIR_NAMES = new Set(['node_modules', 'i18n'])

function collectInventory () {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIR_NAMES.has(entry.name)) walk(path.join(dir, entry.name))
      } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
        files.push(path.join(dir, entry.name))
      }
    }
  }
  INVENTORY_DIRS.forEach(walk)
  INVENTORY_FILES.forEach((f) => files.push(f))
  return files.sort()
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

// JSX attribute names whose string value is user-visible chrome.
const UI_ATTRS = new Set(['title', 'placeholder', 'okText', 'cancelText', 'alt', 'aria-label', 'label'])
// JSX attribute names that hold engine/config strings, never chrome.
const SKIP_ATTRS = new Set(['prompt'])
// Object property keys whose string value is user-visible chrome
// (prompt()/Modal/message configs, antd menu/tab items, Table locale...).
const UI_OBJ_KEYS = new Set(['title', 'content', 'placeholder', 'okText', 'cancelText', 'label', 'message', 'emptyText'])
// Object property keys that deliberately hold NON-chrome strings: AI engine
// prompts keep their English semantics (the label next to them is
// translated, the text sent to the model is not).
const ENGINE_OBJ_KEYS = new Set(['prompt'])
// Toast-style calls whose first string argument is chrome.
const TOAST_CALLEES = new Set(['success', 'error', 'info', 'warning', 'warn'])
// Native dialogs: window.prompt(title, ...), confirm(text), alert(text).
const NATIVE_DIALOG_CALLEES = new Set(['prompt', 'confirm', 'alert'])

const HAS_TEXT = /[\p{L}]{2,}/u
// Config tokens (view ids etc.) are not chrome: snake_case single tokens.
const CONFIG_TOKEN = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/

function hasChromeText (s) {
  const trimmed = s.trim()
  if (!trimmed || trimmed.length < 2) return false
  if (!HAS_TEXT.test(trimmed)) return false
  if (CONFIG_TOKEN.test(trimmed)) return false
  return true
}

function quoted (s) {
  return JSON.stringify(s.length > 60 ? s.slice(0, 57) + '...' : s)
}

function parse (code, file) {
  // The jsx syntax plugin only for JSX-capable files — on plain .ts the
  // jsx reader swallows generic type arguments like ActionFactory<any>.
  const jsx = /\.(js|jsx|tsx)$/.test(file)
  return parser.parse(code, {
    sourceType: 'unambiguous',
    plugins: jsx ? ['jsx', 'typescript', 'classProperties'] : ['typescript', 'classProperties'],
    errorRecovery: false
  })
}

function insideJsxExpression (path) {
  // A literal renders as chrome when the shortest route up to its
  // JSXExpressionContainer passes only pass-through nodes (ternary branches,
  // || fallbacks, parens). Reaching any other node first (a call argument
  // like cn('cls'), a === comparison, a style/config object, an array of
  // config values) means the string feeds logic, not the DOM.
  for (let p = path.parentPath; p; p = p.parentPath) {
    if (p.isJSXExpressionContainer()) return true
    if (
      p.isConditionalExpression() ||
      p.isLogicalExpression() ||
      p.isParenthesizedExpression()
    ) continue
    return false
  }
  return false
}

function literalText (node) {
  if (!node) return null
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.raw
  return null
}

// Template literal chrome: the static quasis carry the words.
function templateQuasiText (node) {
  if (!node || node.type !== 'TemplateLiteral') return null
  const raw = node.quasis.map((q) => q.value.raw).join('${...}')
  return raw
}

function scanSource (code, relFile) {
  const ast = parse(code, relFile)
  const findings = []

  const add = (node, kind, text) => {
    if (!hasChromeText(text)) return
    findings.push({
      file: relFile,
      line: node.loc ? node.loc.start.line : 0,
      kind,
      text: text.trim(),
      quoted: quoted(text.trim())
    })
  }

  traverse(ast, {
    JSXText (path) {
      add(path.node, 'jsx-text', path.node.value)
    },
    JSXAttribute (path) {
      const name = path.node.name && (path.node.name.name || path.node.name.namespaceName)
      if (!name || SKIP_ATTRS.has(name)) return
      if (!UI_ATTRS.has(name)) return
      const text = literalText(path.node.value)
      if (text !== null) add(path.node, 'jsx-attr', text)
    },
    ObjectProperty (path) {
      const keyNode = path.node.key
      const key = keyNode && (keyNode.name || keyNode.value)
      if (!key) return
      if (ENGINE_OBJ_KEYS.has(key)) return
      if (!UI_OBJ_KEYS.has(key)) return
      const value = path.node.value
      const text = literalText(value)
      if (text !== null) return add(path.node, 'obj-prop', text)
      const quasi = templateQuasiText(value)
      if (quasi !== null) add(path.node, 'obj-prop', quasi)
    },
    CallExpression (path) {
      const callee = path.node.callee
      let isToast = false
      let isNative = false
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const obj = callee.object
        const objName = obj && (obj.name || (obj.type === 'Identifier' ? obj.name : null))
        const prop = callee.property.name
        if (objName === 'message' && TOAST_CALLEES.has(prop)) isToast = true
        if (objName === 'window' && NATIVE_DIALOG_CALLEES.has(prop)) isNative = true
      } else if (callee.type === 'Identifier' && NATIVE_DIALOG_CALLEES.has(callee.name)) {
        isNative = true
      }
      if (!isToast && !isNative) return
      const first = path.node.arguments[0]
      let text = literalText(first)
      if (text === null) text = templateQuasiText(first) // message.success(`Saved ${n} items`)
      if (text !== null) add(path.node, isToast ? 'toast' : 'native-dialog', text)
    },
    StringLiteral (path) {
      // Raw hex colors must not appear in component code — color lives in
      // sidePanelTheme tokens and the theme scss files (calm single source).
      if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(path.node.value)) {
        add(path.node, 'hex', path.node.value)
        return
      }
      // Any string literal that ends up rendered inside JSX (children,
      // ternaries, || fallbacks, template pieces) must go through t().
      if (!insideJsxExpression(path)) return
      // t('...') arguments are handled by the dict check, not here.
      if (path.parentPath && path.parentPath.isCallExpression() && path.parentPath.node.callee.type === 'Identifier' && path.parentPath.node.callee.name === 't') return
      add(path.node, 'jsx-expr-string', path.node.value)
    },
    TemplateLiteral (path) {
      if (!insideJsxExpression(path)) return
      const quasi = templateQuasiText(path.node)
      if (quasi !== null) add(path.node, 'jsx-expr-string', quasi)
    }
  })

  return findings
}

// ---------------------------------------------------------------------------
// Dict parity: every used key must exist; placeholder sets must match.
// ---------------------------------------------------------------------------

function extractUsedKeys (code, relFile) {
  const ast = parse(code, relFile)
  const uses = []

  traverse(ast, {
    CallExpression (path) {
      const callee = path.node.callee
      if (callee.type !== 'Identifier' || callee.name !== 't') return
      const first = path.node.arguments[0]
      if (!first || first.type !== 'StringLiteral') return // dynamic key — cannot verify
      const varsNode = path.node.arguments[1]
      const vars = []
      if (varsNode && varsNode.type === 'ObjectExpression') {
        for (const prop of varsNode.properties) {
          if (prop.type === 'ObjectProperty' && prop.key && (prop.key.name || prop.key.value)) {
            vars.push(String(prop.key.name || prop.key.value))
          }
        }
      }
      uses.push({ file: relFile, key: first.value, vars, node: path.node })
    }
  })

  return uses
}

function resolvePath (dict, key) {
  return key.split('.').reduce(
    (acc, part) => (acc && typeof acc === 'object' && acc[part] !== undefined ? acc[part] : undefined),
    dict
  )
}

const PLACEHOLDER_RE = /\$\{(\w+)\}/g

function placeholdersOf (value) {
  return [...String(value).matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort()
}

function checkDict (dict, uses) {
  const errors = []
  for (const use of uses) {
    const entry = resolvePath(dict, use.key)
    if (typeof entry !== 'string') {
      errors.push(`${use.file}: missing dict key "${use.key}" (vi.js has no such entry)`)
      continue
    }
    const expected = placeholdersOf(entry)
    const actual = [...use.vars].sort()
    const same =
      expected.length === actual.length &&
      expected.every((name, i) => name === actual[i])
    if (!same) {
      errors.push(
        `${use.file}: interpolation mismatch for "${use.key}" — dict expects {${expected.join(', ') || 'none'}}, call passes {${actual.join(', ') || 'none'}}`
      )
    }
  }
  return errors
}

function loadDict () {
  const code = fs.readFileSync(DICT_PATH, 'utf8')
  const ast = parse(code, DICT_PATH)
  let dict = null
  traverse(ast, {
    ExportDefaultDeclaration (path) {
      const decl = path.node.declaration
      if (decl.type === 'ObjectExpression') {
        dict = evalDictObject(decl)
      }
    }
  })
  if (!dict) throw new Error('could not read the default-exported object from ' + DICT_PATH)
  return dict
}

// Tiny literal-object evaluator: keys + string values only (dict shape).
function evalDictObject (node) {
  const out = {}
  for (const prop of node.properties) {
    if (prop.type !== 'ObjectProperty') continue
    const key = prop.key && (prop.key.name || prop.key.value)
    if (!key) continue
    if (prop.value.type === 'StringLiteral') out[key] = prop.value.value
    else if (prop.value.type === 'ObjectExpression') out[key] = evalDictObject(prop.value)
  }
  return out
}

// ---------------------------------------------------------------------------
// Whitelist: [{ file, line, kind?, string, reason }]. `file` is an exact
// repo-relative path, `line` is the finding's source line, and `string` must
// exactly equal its trimmed text (including `${...}` template placeholders).
// Optional `kind` adds another exact fence; there is no substring exemption.
// ---------------------------------------------------------------------------

function loadWhitelist () {
  if (!fs.existsSync(WHITELIST_PATH)) return []
  const list = JSON.parse(fs.readFileSync(WHITELIST_PATH, 'utf8'))
  for (const entry of list) {
    if (!entry.file || !Number.isInteger(entry.line) || entry.line < 1 || !entry.string || !entry.reason) {
      throw new Error('whitelist entries need { file, line, string, reason }: ' + JSON.stringify(entry))
    }
  }
  return list
}

function applyWhitelist (findings, whitelist) {
  return findings.filter((f) => {
    // A whitelist exception is pinned to one exact finding location and
    // literal. Substring/file-wide exemptions can accidentally hide new UI.
    return !whitelist.some((w) =>
      f.file === w.file && f.line === w.line && f.text === w.string && (!w.kind || f.kind === w.kind)
    )
  })
}

// ---------------------------------------------------------------------------
// Mutation self-test — the audit must be able to fail.
// ---------------------------------------------------------------------------

function selfTest () {
  const failures = []

  const fixtureDict = {
    ok: 'OK',
    greeting: 'Xin chào ${name}',
    plain: 'Bình thường'
  }

  const expect = (label, cond) => {
    if (!cond) failures.push('self-test failed: ' + label)
  }

  // 1. An untranslated JSX literal MUST be caught.
  const f1 = scanSource('<div className="x"><Button>Save changes</Button></div>', 'fixture.jsx')
  expect('untranslated JSX text must be flagged', f1.some((f) => f.kind === 'jsx-text' && f.text === 'Save changes'))

  // 2. Exact file+line+literal whitelist should pass only that occurrence.
  const f1TwoLines = scanSource('<><Button>Save changes</Button>\n<Button>Save changes</Button></>', 'fixture.jsx')
  const wl = [{ file: 'fixture.jsx', line: f1TwoLines[0].line, string: 'Save changes', reason: 'self-test', kind: 'jsx-text' }]
  expect('whitelisted literal at exact location must pass', applyWhitelist(f1TwoLines, wl).length === 1)
  expect('whitelist must not hide the same literal at another line', applyWhitelist(f1TwoLines, wl)[0].line === f1TwoLines[1].line)

  // 3. Toast + prompt-config + template literal MUST be caught.
  const f3 = scanSource(
    `message.success('Created folder X'); prompt({ title: 'Rename it', okText: 'OK' }); message.success(\`Saved \${n} items\`)`,
    'fixture.js'
  )
  expect('toast literal must be flagged', f3.some((f) => f.kind === 'toast' && f.text.includes('Created folder')))
  expect('prompt config title must be flagged', f3.some((f) => f.kind === 'obj-prop' && f.text === 'Rename it'))
  expect('template literal toast must be flagged', f3.some((f) => f.kind === 'toast' && f.text.includes('Saved ${...} items')))

  // 4. Engine prompts (AI chips) and config tokens MUST NOT be flagged.
  const f4 = scanSource(
    `<Chip label='Run it' prompt='Search Wikipedia for Solar cell'/>`,
    'fixture.jsx'
  )
  expect('engine prompt property must be skipped', !f4.some((f) => f.text.includes('Search Wikipedia')))
  expect('chip label must be flagged', f4.some((f) => f.kind === 'jsx-attr' && f.text === 'Run it'))

  // 5. Dict checks: missing key, interpolation both ways, exact match.
  const e1 = checkDict(fixtureDict, [{ file: 'f', key: 'missing.key', vars: [] }])
  expect('missing key must fail', e1.length === 1)
  const e2 = checkDict(fixtureDict, [{ file: 'f', key: 'greeting', vars: ['name'] }])
  expect('matching interpolation must pass', e2.length === 0)
  const e3 = checkDict(fixtureDict, [{ file: 'f', key: 'greeting', vars: ['name', 'extra'] }])
  expect('extra interpolation var must fail', e3.length === 1)
  const e4 = checkDict(fixtureDict, [{ file: 'f', key: 'plain', vars: ['x'] }])
  expect('vars on placeholder-free key must fail', e4.length === 1)

  // 6. A t() call inside JSX must not double-report as a raw string.
  const f6 = scanSource(`<span>{t('ok')} · <em>Raw label</em></span>`, 'fixture.jsx')
  expect('t() call must not be flagged', !f6.some((f) => f.text === 'ok'))
  expect('raw label next to t() must be flagged', f6.some((f) => f.text === 'Raw label'))

  return failures
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function rel (p) {
  return path.relative(ROOT, p).replace(/\\/g, '/')
}

function main () {
  const dictOnly = process.argv.includes('--dict-only')
  const errors = []
  const report = []

  // --- 1. real-dict self-test + dict parity -------------------------------
  let dict
  try {
    dict = loadDict()
  } catch (e) {
    console.error('AUDIT FAIL — cannot load vi.js:', e.message)
    process.exit(1)
  }

  const files = collectInventory()
  const sources = files.map((f) => ({ file: rel(f), code: fs.readFileSync(f, 'utf8') }))

  const uses = sources.flatMap((s) => extractUsedKeys(s.code, s.file))
  const dictErrors = checkDict(dict, uses)
  errors.push(...dictErrors)
  report.push(`dict keys used: ${uses.length} t() calls across ${files.length} inventory files`)

  // --- 2. call-site coverage ----------------------------------------------
  if (!dictOnly) {
    const whitelist = loadWhitelist()
    const raw = sources.flatMap((s) => scanSource(s.code, s.file))
    const findings = applyWhitelist(raw, whitelist)
    report.push(`coverage: ${raw.length} raw chrome-text findings, ${raw.length - findings.length} whitelisted, ${findings.length} remaining`)
    for (const f of findings) {
      errors.push(`${f.file}:${f.line} [${f.kind}] ${f.quoted}`)
    }
  }

  // --- 3. mutation self-test ----------------------------------------------
  const selfFailures = selfTest()
  if (selfFailures.length) {
    errors.push(...selfFailures)
  }
  report.push(`mutation self-test: ${selfFailures.length === 0 ? 'PASS' : 'FAIL'}`)

  console.log('== i18n audit ==')
  report.forEach((l) => console.log('  ' + l))
  if (errors.length) {
    console.log('--- errors ---')
    errors.forEach((e) => console.log('  ' + e))
    console.log(`AUDIT FAIL — ${errors.length} error(s)`)
    process.exit(1)
  }
  console.log('AUDIT PASS')
  process.exit(0)
}

main()
