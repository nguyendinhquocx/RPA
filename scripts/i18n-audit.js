#!/usr/bin/env node
// i18n audit for the RPA fork.
//
// Three checks, one exit code:
//   1. Dict parity — every t(key, vars) call site resolves to a real key in
//      src/i18n/vi.js, and ${placeholder} sets match exactly (both ways).
//   2. Call-site coverage — the inventory files (side panel UI + shared
//      dialogs/actions in scope) must not contain raw chrome text: JSX text
//      (snake_case included), UI attribute strings, prompt/confirm/modal
//      config literals, toast template literals AND concatenated ('a' + b)
//      toasts. Violations are reported unless whitelisted in
//      scripts/i18n-whitelist.json (technical terms, runtime data strings);
//      one whitelist entry exempts exactly ONE finding — a duplicate literal
//      on the same line needs its own duplicated entry.
//   3. Mutation self-test — the scanner and dict checks are themselves
//      tested against small fixtures: an untranslated literal MUST be
//      caught, a whitelisted literal MUST pass, a missing key / wrong
//      interpolation / dynamic t() key / non-literal vars object / rendered
//      snake_case / concatenated toast / same-line whitelist collision MUST
//      fail. An audit that cannot fail is not trusted, so the self-test
//      runs on every invocation.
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

const INVENTORY_DIRS = [
  path.join(ROOT, 'src', 'containers', 'sidepanel'),
  // SPEC-2026-12-03-rpa-settings-dashboard-vi-calm: settings app + dashboard
  // (tab "Tiện ích") join the audited surface; hardcoded EN found by this
  // expansion is pre-whitelisted as a translation backlog (T2/T5) and pruned
  // as each string goes through t().
  path.join(ROOT, 'src', 'settings'),
  path.join(ROOT, 'src', 'containers', 'dashboard')
]
const INVENTORY_FILES = [
  path.join(ROOT, 'src', 'components', 'da_setup_dialog.js'),
  path.join(ROOT, 'src', 'actions', 'simple_actions.ts'),
  path.join(ROOT, 'src', 'components', 'header.js'),
  path.join(ROOT, 'src', 'app.js'),
  path.join(ROOT, 'src', 'index.js'),
  path.join(ROOT, 'src', 'sidepanel_app.js'),
  path.join(ROOT, 'src', 'containers', 'sidebar', 'index.js'),
  path.join(ROOT, 'src', 'containers', 'sidebar', 'test_cases.js'),
  path.join(ROOT, 'src', 'containers', 'common', 'resource_not_loaded.tsx')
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
// JSX attribute names whose string value is user-visible chrome.
// KNOWN ACCEPTED FALSE-NEGATIVES (documented, not bugs): expression-typed
// attribute values that reach the visible attribute only through a call
// (title={format('...')}) are stopped by the CallExpression wall in
// insideJsxExpression, and input type given as an expression (type={'submit'})
// escapes the static type check of the value rule below — both are invisible
// to a static scan and stay manually reviewed.
const UI_ATTRS = new Set(['title', 'placeholder', 'okText', 'cancelText', 'alt', 'aria-label', 'aria-description', 'label'])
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

function hasChromeText (s) {
  const trimmed = s.trim()
  if (!trimmed || trimmed.length < 2) return false
  return HAS_TEXT.test(trimmed)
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
  // || fallbacks, parens, string concatenation — {'Hello ' + name} renders
  // its literal pieces). For JSX attributes, only known user-visible
  // attributes count — className/style/value and config props are not copy.
  // Reaching any other node first (a call argument like cn('cls'), a ===
  // comparison, a style/config object, an array of config values) means the
  // string feeds logic, not the DOM.
  for (let p = path.parentPath; p; p = p.parentPath) {
    if (p.isJSXExpressionContainer()) {
      const owner = p.parentPath
      if (!owner || !owner.isJSXAttribute()) return true
      const name = owner.node.name && (owner.node.name.name || owner.node.name.namespaceName)
      return !!name && UI_ATTRS.has(name) && !SKIP_ATTRS.has(name)
    }
    if (
      p.isConditionalExpression() ||
      p.isLogicalExpression() ||
      p.isParenthesizedExpression() ||
      (p.isBinaryExpression() && p.node.operator === '+')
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

// Concatenated chrome ('Saved ' + name + ' items'): walk the '+' tree and
// keep every literal piece — the static fragments carry the words even when
// runtime values sit between them. Returns null when no literal is found.
function concatText (node) {
  const parts = []
  const walk = (n) => {
    if (!n) return
    if (n.type === 'StringLiteral') { parts.push(n.value); return }
    if (n.type === 'TemplateLiteral') { parts.push(templateQuasiText(n) || ''); return }
    if (n.type === 'BinaryExpression' && n.operator === '+') { walk(n.left); walk(n.right) }
  }
  walk(node)
  return parts.length ? parts.join('+') : null
}

function scanSource (code, relFile) {
  const ast = parse(code, relFile)
  const findings = []

  // raw push without the chrome-text filter — kinds whose VALUE is by nature
  // not prose (hex color literals) must not be silently dropped by a text
  // heuristic that requires two adjacent letters
  const addRaw = (node, kind, text) => {
    findings.push({
      file: relFile,
      line: node.loc ? node.loc.start.line : 0,
      kind,
      text: text.trim(),
      quoted: quoted(text.trim())
    })
  }

  const add = (node, kind, text) => {
    if (!hasChromeText(text)) return
    addRaw(node, kind, text)
  }

  traverse(ast, {
    JSXText (path) {
      add(path.node, 'jsx-text', path.node.value)
    },
    JSXAttribute (path) {
      const name = path.node.name && (path.node.name.name || path.node.name.namespaceName)
      if (!name || SKIP_ATTRS.has(name)) return
      if (UI_ATTRS.has(name)) {
        const text = literalText(path.node.value)
        if (text !== null) add(path.node, 'jsx-attr', text)
        return
      }
      // <input type="submit|button|reset" value="…"> renders the value as
      // button text; every other value (Select options, data inputs) is state.
      // Accepted false-negative (see the UI_ATTRS note): expression-typed
      // type={...} cannot be resolved statically and stays unflagged.
      if (name === 'value') {
        const opening = path.parentPath
        if (!opening || !opening.isJSXOpeningElement()) return
        const elName = opening.node.name && (opening.node.name.name || opening.node.name.namespaceName)
        if (String(elName || '').toLowerCase() !== 'input') return
        const typeAttr = (opening.node.attributes || []).find(
          (a) => a.type === 'JSXAttribute' && a.name && a.name.name === 'type' && a.value && a.value.type === 'StringLiteral'
        )
        const typeVal = typeAttr ? String(typeAttr.value.value).toLowerCase() : null
        if (!['submit', 'button', 'reset'].includes(typeVal)) return
        const text = literalText(path.node.value)
        if (text !== null) add(path.node, 'jsx-attr', text)
      }
    },
    ObjectProperty (path) {
      const keyNode = path.node.key
      const key = keyNode && (keyNode.name || keyNode.value)
      if (!key) return
      if (ENGINE_OBJ_KEYS.has(key)) return
      if (!UI_OBJ_KEYS.has(key)) return
      const value = path.node.value
      let text = literalText(value)
      if (text === null) text = templateQuasiText(value)
      if (text === null) text = concatText(value) // message: 'Saved ' + n
      if (text !== null) add(path.node, 'obj-prop', text)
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
      if (text === null) text = concatText(first) // message.success('Saved ' + n)
      if (text !== null) add(path.node, isToast ? 'toast' : 'native-dialog', text)
    },
    StringLiteral (path) {
      // Raw hex colors must not appear in component code — color lives in
      // sidePanelTheme tokens and the theme scss files (calm single source).
      // addRaw: a hex literal is chrome BY KIND, not by prose shape — the
      // two-letter text heuristic would otherwise dead-code this whole gate.
      if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(path.node.value)) {
        addRaw(path.node, 'hex', path.node.value)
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
      const varsNode = path.node.arguments[1]
      const use = {
        file: relFile,
        line: path.node.loc ? path.node.loc.start.line : 0,
        key: first && first.type === 'StringLiteral' ? first.value : null,
        vars: [],
        dynamicKey: !first || first.type !== 'StringLiteral',
        unsupportedVars: false
      }
      if (varsNode) {
        if (varsNode.type !== 'ObjectExpression' || varsNode.properties.some((p) =>
          p.type !== 'ObjectProperty' || p.computed || !p.key || !['Identifier', 'StringLiteral', 'NumericLiteral'].includes(p.key.type)
        )) {
          // vars the audit cannot statically verify (an identifier, spread,
          // computed key such as {[key]: value}, etc.) must FAIL, not skip
          use.unsupportedVars = true
        } else {
          for (const prop of varsNode.properties) {
            if (prop.type === 'ObjectProperty' && prop.key && (prop.key.name || prop.key.value)) {
              use.vars.push(String(prop.key.name || prop.key.value))
            }
          }
        }
      }
      uses.push(use)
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
    if (use.dynamicKey) {
      errors.push(`${use.file}:${use.line}: dynamic t() key — the audit cannot verify it; use a literal key`)
      continue
    }
    if (use.unsupportedVars) {
      errors.push(`${use.file}:${use.line}: unsupported interpolation for t("${use.key}") — vars must be a plain object literal`)
      continue
    }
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
// ONE ENTRY EXEMPTS EXACTLY ONE FINDING: a second identical literal on the
// same line needs its own duplicated entry, or it stays a finding.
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
  // consume-once: each whitelist entry suppresses exactly one matching
  // finding. A `.some()`-style predicate could hide ANY number of duplicate
  // same-line findings behind one entry — new UI could silently inherit an
  // old exemption.
  const remaining = whitelist.map((w) => ({ w, used: false }))
  return findings.filter((f) => {
    const idx = remaining.findIndex(({ w, used }) =>
      !used &&
      f.file === w.file && f.line === w.line && f.text === w.string &&
      (!w.kind || f.kind === w.kind)
    )
    if (idx === -1) return true
    remaining[idx].used = true
    return false
  })
}

// entries that matched nothing — dead weight that hides intent (which literal
// is REALLY exempt?) and drifts as lines move. Reported by main; the file is
// expected to stay clean of them.
function findUnusedWhitelistEntries (findings, whitelist) {
  const remaining = whitelist.map((w) => ({ w, used: false }))
  findings.forEach((f) => {
    const idx = remaining.findIndex(({ w, used }) =>
      !used &&
      f.file === w.file && f.line === w.line && f.text === w.string &&
      (!w.kind || f.kind === w.kind)
    )
    if (idx !== -1) remaining[idx].used = true
  })
  return remaining.filter((r) => !r.used).map((r) => `${r.w.file}:${r.w.line} [${r.w.kind || 'any'}] ${JSON.stringify(r.w.string)}`)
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

  // 7. A dynamic t() key MUST fail the dict check, not silently skip it —
  //    a renamed key behind a variable would otherwise never be noticed.
  const uses7 = extractUsedKeys(`const k = 'a.b'
const x = t(k)`, 'fixture.js')
  expect('dynamic t() key must be recorded', uses7.length === 1 && uses7[0].dynamicKey === true)
  const e7 = checkDict(fixtureDict, uses7)
  expect('dynamic t() key must fail', e7.length === 1 && /dynamic t\(\) key/.test(e7[0]))

  // 8. Interpolation vars the audit cannot statically verify MUST fail.
  const uses8 = extractUsedKeys(`const x = t('ok', vars)`, 'fixture.js')
  expect('non-literal vars must be recorded', uses8.length === 1 && uses8[0].unsupportedVars === true)
  const e8 = checkDict(fixtureDict, uses8)
  expect('non-literal vars must fail', e8.length === 1 && /unsupported interpolation/.test(e8[0]))
  const uses8b = extractUsedKeys(`const x = t('greeting', {[key]: value})`, 'fixture.js')
  expect('computed vars key must be recorded as unsupported', uses8b.length === 1 && uses8b[0].unsupportedVars === true)
  const e8b = checkDict(fixtureDict, uses8b)
  expect('computed vars key must fail', e8b.length === 1 && /unsupported interpolation/.test(e8b[0]))

  // 9. Rendered snake_case is still user-visible chrome in JSX text,
  //    expression branches, UI attributes, and toast content — MUST be
  //    caught. A class token passed to cn() feeds styling, not visible text.
  const f9 = scanSource('<div>no_match_found</div>', 'fixture.jsx')
  expect('rendered snake_case text must be flagged', f9.some((f) => f.kind === 'jsx-text' && f.text === 'no_match_found'))
  const f9b = scanSource(`<div title={ready ? 'already_running' : ''}/>`, 'fixture.jsx')
  expect('rendered snake_case JSX expression must be flagged', f9b.some((f) => f.kind === 'jsx-expr-string' && f.text === 'already_running'))
  const f9c = scanSource(`<button aria-label={'open_log'}/>`, 'fixture.jsx')
  expect('rendered snake_case attribute expression must be flagged', f9c.some((f) => f.kind === 'jsx-expr-string' && f.text === 'open_log'))
  const f9d = scanSource(`message.success('folder_created')`, 'fixture.js')
  expect('snake_case toast must be flagged', f9d.some((f) => f.kind === 'toast' && f.text === 'folder_created'))
  const f9e = scanSource(`<div className={ready ? 'record_button_active' : 'record_button'}/>`, 'fixture.jsx')
  expect('rendered className tokens must not be flagged as chrome', !f9e.some((f) => f.text.includes('record_button')))

  // 9b. String concatenation in JSX children and visible attributes renders
  //     its literal pieces — MUST be caught. The same concat feeding a
  //     className call must stay exempt (real word tokens, not fragments —
  //     a fragment like 'a-' would pass the chrome-text filter regardless).
  const f9f = scanSource(`<div>{'Hello ' + name}</div>`, 'fixture.jsx')
  expect('concatenated JSX children must be flagged', f9f.some((f) => f.kind === 'jsx-expr-string' && f.text === 'Hello'))
  const f9g = scanSource(`<button title={'Open ' + name}/>`, 'fixture.jsx')
  expect('concatenated visible attribute must be flagged', f9g.some((f) => f.kind === 'jsx-expr-string' && f.text === 'Open'))
  const f9h = scanSource(`<div className={'button-primary ' + variant}/>`, 'fixture.jsx')
  expect('concatenated className tokens must not be flagged', !f9h.some((f) => f.text.includes('button-primary')))

  // 9c. Visible input values (submit/button/reset) are chrome; state values
  //     (Select options, text/data inputs) are not.
  const f9i = scanSource(`<input type="submit" value="send_form"/>`, 'fixture.jsx')
  expect('submit input value must be flagged', f9i.some((f) => f.kind === 'jsx-attr' && f.text === 'send_form'))
  const f9j = scanSource(`<><Select.Option value='all_items'/><input type="text" value="user_name"/></>`, 'fixture.jsx')
  expect('state value props must not be flagged', !f9j.some((f) => f.text === 'all_items' || f.text === 'user_name'))

  // 12. Hex literals are chrome BY KIND — flagged even though they carry no
  //     prose (this gate used to be dead code behind the text filter), and a
  //     matching whitelist entry consumes the finding.
  const f12 = scanSource(`const c = '#238653'`, 'fixture.js')
  expect('hex literal must be flagged', f12.some((f) => f.kind === 'hex' && f.text === '#238653'))
  const wl12 = [{ file: 'fixture.js', line: f12[0].line, string: '#238653', reason: 'self-test', kind: 'hex' }]
  expect('whitelisted hex must pass', applyWhitelist(f12, wl12).length === 0)

  // 10. A concatenated toast MUST be caught ('Saved ' + n).
  const f10 = scanSource(`message.success('Created folder ' + name)`, 'fixture.js')
  expect('concatenated toast must be flagged', f10.some((f) => f.kind === 'toast' && f.text.includes('Created folder')))

  // 11. One whitelist entry exempts exactly ONE finding: a duplicate literal
  //     on the SAME line needs its own duplicated entry.
  const f11 = scanSource('<><Button>Save changes</Button><Button>Save changes</Button></>', 'fixture.jsx')
  expect('same-line duplicates are both findings', f11.length === 2 && f11[0].line === f11[1].line)
  const wl11 = [{ file: 'fixture.jsx', line: f11[0].line, string: 'Save changes', reason: 'self-test' }]
  expect('single entry must leave the duplicate visible', applyWhitelist(f11, wl11).length === 1)
  const wl11b = wl11.concat([{ file: 'fixture.jsx', line: f11[1].line, string: 'Save changes', reason: 'self-test' }])
  expect('duplicated entry covers the duplicate', applyWhitelist(f11, wl11b).length === 0)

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
    const unusedEntries = findUnusedWhitelistEntries(raw, whitelist)
    if (unusedEntries.length) {
      report.push(`whitelist entries with NO matching finding (${unusedEntries.length}) — prune or fix line drift:`)
      unusedEntries.forEach((u) => report.push('    ' + u))
    }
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

module.exports = { scanSource, rel, loadDict, extractUsedKeys, checkDict, applyWhitelist, loadWhitelist }

if (require.main === module) main()
