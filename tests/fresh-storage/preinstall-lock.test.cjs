'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const parser = require('@babel/parser')

function loadFunction (relative, name, context) {
  const source = fs.readFileSync(path.join(__dirname, '../../', relative), 'utf8')
  const ast = parser.parse(source, { sourceType: 'module', plugins: ['jsx'] })
  const node = ast.program.body.find(x => x.type === 'FunctionDeclaration' && x.id.name === name)
  assert.ok(node)
  vm.runInNewContext(source.slice(node.start, node.end), context)
  return context[name]
}

test('preinstall writers refuse to run when Web Locks is missing', async () => {
  let touched = false
  const context = { navigator: {}, Promise, preinstallInfoWriteQueue: Promise.resolve(), storage: { get () { touched = true; return Promise.resolve({}) }, set () { touched = true; return Promise.resolve() } } }
  const update = loadFunction('src/index.js', 'updatePreinstallInfo', context)
  const lock = loadFunction('src/actions/index.js', 'withPreinstallLock', context)
  await assert.rejects(update(() => ({})), /unsupported-lock/)
  await assert.rejects(lock({}, () => { touched = true }), /unsupported-lock/)
  assert.equal(touched, false)
})
