#!/usr/bin/env node
// Set-equality gate between the Docs-facing tool catalog and the MCP bridge.
//
// SPEC-2026-12-05-rpa-settings-docs-tab: TOOL_CATALOG (src/services/mcp_bridge/
// tool_catalog.ts) is a Docs-facing PROJECTION of the bridge's tool list —
// the bridge (mcp/uivision-mcp-bridge.js) owns the real TOOLS array. Every PR
// that touches either side must pass this gate.
//
// Both files are parsed with @babel/parser (NOT grepped: a blind `name:` scan
// would catch schema fields nested inside inputSchema). Extracted per side:
//   bridge  — the `name` StringLiteral of every element in the top-level
//             `const TOOLS = [...]` array, PLUS every name added at runtime
//             via `TOOLS.push({...})` (currently the get_page alias);
//   catalog — the `name` StringLiteral of every entry in `TOOL_CATALOG`, with
//             its optional `aliasOf` target.
// Reports missing (in bridge, not in catalog), extra (in catalog, not in
// bridge), duplicates per side, and alias consistency (a catalog alias must
// point at a real top-level bridge def).
//
// Exit 0 = two-way set-equality holds. Exit 1 = findings printed.
'use strict'

const fs = require('fs')
const path = require('path')

const parser = require('@babel/parser')
const traverse = require('@babel/traverse').default

const ROOT = path.resolve(__dirname, '..')
const CATALOG_PATH = path.join(ROOT, 'src', 'services', 'mcp_bridge', 'tool_catalog.ts')
const BRIDGE_PATH = path.join(ROOT, 'mcp', 'uivision-mcp-bridge.js')

function parse (code, file) {
  // typescript plugin covers tool_catalog.ts; the bridge is plain JS
  const jsx = /\.(js|jsx|tsx)$/.test(file)
  return parser.parse(code, {
    sourceType: 'unambiguous',
    plugins: jsx ? ['jsx', 'typescript', 'classProperties'] : ['typescript', 'classProperties'],
    errorRecovery: false
  })
}

const stringProp = (objExpr, key) => {
  const prop = objExpr.properties.find(
    p => p.type === 'ObjectProperty' && !p.computed && p.key && (p.key.name || p.key.value) === key &&
      p.value && p.value.type === 'StringLiteral'
  )
  return prop ? prop.value.value : null
}

// bridge: names from the top-level TOOLS array + runtime TOOLS.push(...) names
function extractBridgeTools (code) {
  const ast = parse(code, BRIDGE_PATH)
  const defs = []
  const pushed = []
  // aliasTargets: pushed alias name -> bridge-side target it aliases. The
  // bridge creates get_page by spreading TOOLS.find(t => t.name === '<def>')
  // then remapping the name — capture that target (reviewer F1 2026-12-05:
  // set-equality alone cannot see an alias silently re-pointed elsewhere).
  const aliasTargets = Object.create(null)
  let lastFindTarget = null
  traverse(ast, {
    VariableDeclaration (p) {
      for (const d of p.node.declarations) {
        if (d.id && d.id.name === 'TOOLS' && d.init && d.init.type === 'ArrayExpression') {
          for (const el of d.init.elements) {
            if (!el || el.type !== 'ObjectExpression') continue
            const name = stringProp(el, 'name')
            if (name) defs.push(name)
          }
        }
      }
    },
    CallExpression (p) {
      const c = p.node.callee
      if (c && c.type === 'MemberExpression' && !c.computed &&
          c.object && c.object.type === 'Identifier' && c.object.name === 'TOOLS' &&
          c.property && c.property.name === 'find') {
        lastFindTarget = null
        for (const a of p.node.arguments) {
          if (a.type !== 'ArrowFunctionExpression') continue
          let found = null
          const walk = (n) => {
            if (found || !n || typeof n !== 'object') return
            if (n.type === 'BinaryExpression' && n.operator === '===' &&
                n.left && n.left.type === 'MemberExpression' && n.left.property && n.left.property.name === 'name' &&
                n.right && n.right.type === 'StringLiteral') { found = n.right.value; return }
            for (const k of ['left', 'right', 'argument', 'body']) walk(n[k])
            if (Array.isArray(n.body)) for (const s of n.body) walk(s)
          }
          walk(a.body)
          if (found) lastFindTarget = found
        }
        return
      }
      if (c && c.type === 'MemberExpression' && !c.computed &&
          c.object && c.object.type === 'Identifier' && c.object.name === 'TOOLS' &&
          c.property && c.property.name === 'push') {
        for (const a of p.node.arguments) {
          if (a.type !== 'ObjectExpression') continue
          const name = stringProp(a, 'name')
          if (name) {
            pushed.push(name)
            if (lastFindTarget) aliasTargets[name] = lastFindTarget
          }
        }
      }
    }
  })
  return { defs, pushed, aliasTargets }
}

// catalog: every TOOL_CATALOG entry's name + optional aliasOf
function extractCatalog (code) {
  const ast = parse(code, CATALOG_PATH)
  const entries = []
  traverse(ast, {
    VariableDeclarator (p) {
      const node = p.node
      if (!node.id || node.id.name !== 'TOOL_CATALOG') return
      if (!node.init || node.init.type !== 'ArrayExpression') return
      for (const el of node.init.elements) {
        if (!el || el.type !== 'ObjectExpression') continue
        const name = stringProp(el, 'name')
        if (!name) continue
        entries.push({ name, aliasOf: stringProp(el, 'aliasOf') })
      }
    }
  })
  return entries
}

function duplicates (names) {
  const seen = new Map()
  const dupes = []
  for (const n of names) seen.set(n, (seen.get(n) || 0) + 1)
  for (const [n, count] of seen) if (count > 1) dupes.push(`${n} (x${count})`)
  return dupes
}

function main () {
  const errors = []
  const report = []

  const bridge = extractBridgeTools(fs.readFileSync(BRIDGE_PATH, 'utf8'))
  const catalog = extractCatalog(fs.readFileSync(CATALOG_PATH, 'utf8'))

  report.push(`bridge: ${bridge.defs.length} top-level defs + ${bridge.pushed.length} runtime TOOLS.push alias(es) [${bridge.pushed.join(', ') || 'none'}]`)
  report.push(`catalog: ${catalog.length} entries`)

  const dupBridge = duplicates([...bridge.defs, ...bridge.pushed])
  const dupCatalog = duplicates(catalog.map(e => e.name))
  if (dupBridge.length) errors.push(`duplicate tool names in bridge: ${dupBridge.join(', ')}`)
  if (dupCatalog.length) errors.push(`duplicate tool names in catalog: ${dupCatalog.join(', ')}`)

  const bridgeNames = new Set([...bridge.defs, ...bridge.pushed])
  const catalogNames = new Set(catalog.map(e => e.name))

  const missing = [...bridgeNames].filter(n => !catalogNames.has(n))
  const extra = [...catalogNames].filter(n => !bridgeNames.has(n))
  if (missing.length) errors.push(`missing from catalog (in bridge, not projected): ${missing.join(', ')}`)
  if (extra.length) errors.push(`extra in catalog (not in bridge): ${extra.join(', ')}`)

  // alias consistency: every catalog alias must point at a real bridge def,
  // AND at the same target the bridge itself aliases (F1 2026-12-05 — a
  // silently re-pointed alias must fail the gate, not pass on name equality)
  const defNames = new Set(bridge.defs)
  for (const e of catalog) {
    if (e.aliasOf && !defNames.has(e.aliasOf)) {
      errors.push(`catalog alias ${e.name} points at unknown def "${e.aliasOf}"`)
    }
    const bridgeTarget = bridge.aliasTargets[e.name]
    if (bridgeTarget && e.aliasOf && bridgeTarget !== e.aliasOf) {
      errors.push(`catalog alias ${e.name} aliasOf="${e.aliasOf}" but bridge aliases it to "${bridgeTarget}"`)
    }
  }

  console.log('== tool catalog set-equality ==')
  report.forEach(l => console.log('  ' + l))
  if (errors.length) {
    console.log('--- errors ---')
    errors.forEach(e => console.log('  ' + e))
    console.log(`TOOL CATALOG FAIL — ${errors.length} error(s)`)
    process.exit(1)
  }
  console.log(`TOOL CATALOG PASS — two-way set-equality holds (${bridgeNames.size} tools: defs + runtime aliases)`)
  process.exit(0)
}

if (require.main === module) main()
