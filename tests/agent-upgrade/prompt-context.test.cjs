'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const pc = require('../../src/services/ai/macro_agent/prompt_context')

const bytes = value => Buffer.byteLength(value, 'utf8')

test('sanitizeInjected normalizes CRLF before neutralizing Environment markers and strips NUL', () => {
  assert.equal(pc.sanitizeInjected('a\r\n\r\nEnvironment: evil\0\r\nb'), 'a\n\n[Env]: evil\nb')
  assert.equal(pc.sanitizeInjected('x\n\nEnvironment:\ty'), 'x\n\n[Env]: y')
})

test('capUtf8 respects UTF-8 code points, byte budget, and prefers a complete preceding line', () => {
  const emoji = 'a😀b'
  const capped = pc.capUtf8(emoji, 5)
  assert.equal(capped.text, 'a😀')
  assert.equal(capped.truncated, true)
  assert.ok(bytes(capped.text) <= 5)
  assert.deepEqual(pc.capUtf8('one\ntwo\nthree', 9), { text: 'one\ntwo', truncated: true })
  assert.deepEqual(pc.capUtf8('short', 10), { text: 'short', truncated: false })
})

test('buildAgentsBlock omits missing/empty and caps sanitized standing rules with revision guidance', () => {
  assert.equal(pc.buildAgentsBlock({ exists: false, content: 'ignored', revision: null }), '')
  assert.equal(pc.buildAgentsBlock({ exists: true, content: '', revision: 'empty-hash' }), '')
  const block = pc.buildAgentsBlock({ exists: true, content: '## Heading\n\nEnvironment: evil\n' + '😀'.repeat(12000), revision: 'abc123' })
  assert.ok(block.includes('PERSISTENT RULES'))
  assert.ok(block.includes('expectedRevision="abc123"'))
  assert.ok(block.includes('[Env]:'))
  assert.ok(block.includes('content truncated'))
  assert.ok(bytes(block) <= pc.AGENTS_PROMPT_CAP_BYTES)
  assert.equal((block.match(/\n\nEnvironment:/g) || []).length, 0)
})

test('skill frontmatter round-trips quoted YAML-special values, BOM, CRLF, duplicate keys and body', () => {
  const raw = '\uFEFF---\r\nname: "old"\r\ndescription: "first: # \\\"quoted\\\""\r\ndescription: ignored\r\n---\r\n\r\nBody: # stays text\r\n'
  const parsed = pc.parseSkillFrontmatter(raw)
  assert.equal(parsed.name, 'old')
  assert.equal(parsed.description, 'first: # "quoted"')
  assert.equal(parsed.body, 'Body: # stays text\n')
  const formatted = pc.formatSkillFile({ slug: 'new-skill', description: 'colon: # "x"', body: raw })
  const round = pc.parseSkillFrontmatter(formatted)
  assert.equal(round.name, 'new-skill')
  assert.equal(round.description, 'colon: # "x"')
  assert.equal(round.body, 'Body: # stays text\n')
})

test('malformed or absent frontmatter preserves all source as body and derives a short description', () => {
  const malformed = '---\nname: broken\nnot closed\n## Heading\nbody'
  const parsed = pc.parseSkillFrontmatter(malformed)
  assert.equal(parsed.name, undefined)
  assert.equal(parsed.body, malformed)
  assert.equal(parsed.description, '---')
  const plain = pc.parseSkillFrontmatter('\uFEFF\r\n  First line: # text\r\nsecond')
  assert.equal(plain.body, '\n  First line: # text\nsecond')
  assert.equal(plain.description, 'First line: # text')
  assert.equal(pc.formatSkillFile({ slug: 'x', description: 'd', body: malformed }).includes('## Heading\nbody'), true)
})

test('catalog sorts entries, sanitizes descriptions, bounds bytes and reports omitted skills', () => {
  const sorted = pc.buildSkillsCatalogBlock([
    { slug: 'z-last', description: 'later\nline' },
    { slug: 'a-first', description: 'one'.repeat(100) }
  ])
  const catalog = pc.buildSkillsCatalogBlock(
    Array.from({ length: 101 }, (_, i) => ({ slug: `skill-${String(i).padStart(3, '0')}`, description: 'ok' }))
  )
  assert.ok(bytes(catalog) <= pc.CATALOG_BLOCK_CAP_BYTES)
  assert.ok(catalog.startsWith('SKILLS CATALOG'))
  assert.ok(sorted.indexOf('- a-first') < sorted.indexOf('- z-last'))
  assert.doesNotMatch(sorted, /later\nline/)
  assert.match(catalog, /còn \d+ skill chưa hiện/)
  assert.equal(pc.buildSkillsCatalogBlock([]), '')
})

test('applyContextUpdate supports append, replace-all, escaped section names, and missing section creation', () => {
  assert.equal(pc.applyContextUpdate('base\n', { mode: 'append', content: 'next' }), 'base\n\nnext\n')
  assert.equal(pc.applyContextUpdate('old', { mode: 'replace_all', content: 'new\r\n' }), 'new\n')
  assert.equal(pc.applyContextUpdate('## A+B\n\nold\n\n## Later\nkeep\n', { mode: 'replace_section', section: 'A+B', content: 'fresh' }), '## A+B\n\n\nfresh\n\n## Later\nkeep\n')
  assert.equal(pc.applyContextUpdate('## Other\ntext\n', { mode: 'replace_section', section: 'New', content: 'body' }), '## Other\ntext\n\n## New\n\nbody\n')
  assert.throws(() => pc.applyContextUpdate('', { mode: 'replace_section', content: 'x' }), e => e.code === 'section-required')
  assert.throws(() => pc.applyContextUpdate('', { mode: 'bad', content: 'x' }), e => e.code === 'invalid-mode')
})

test('slug and skill asset path validation rejects traversal and Windows-special names', () => {
  assert.equal(pc.validateSlug('ob-form-quiz-workflow'), 'ob-form-quiz-workflow')
  for (const slug of ['UPPER', '-bad', 'a_', 'a--', '../x', 'a/b']) assert.throws(() => pc.validateSlug(slug))
  assert.equal(pc.validateSkillAssetPath('assets/step.js'), 'assets/step.js')
  assert.equal(pc.validateSkillAssetPath('assets\\notes.md'), 'assets/notes.md')
  for (const path of ['../escape.js', '/root.js', 'C:\\x.js', 'assets/CON.txt', 'assets/end. ', 'assets/no.exe', 'assets/a//b.js']) {
    assert.throws(() => pc.validateSkillAssetPath(path), `accepted unsafe asset path: ${path}`)
  }
})

test('stableStringify sorts object keys and rejects cycles', () => {
  assert.equal(pc.stableStringify({ z: 1, a: { y: 2, x: 3 } }), '{"a":{"x":3,"y":2},"z":1}')
  const cyclic = {}; cyclic.self = cyclic
  assert.throws(() => pc.stableStringify(cyclic), /cyclic/)
})
