'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { classifyFreshEvidence } = require('../../src/services/storage/fresh/fresh-proof.js')
const ticket = { token: 'install-token', installedAt: 123, version: '1.0', extensionId: 'fixture-extension' }
const candidate = () => ({ browser: 'chrome', production: true, extensionId: 'fixture-extension', version: '1.0', ticket, local: { rpa_install_ticket_v1: ticket }, sync: {}, browserFiles: 'empty', indexedDb: 'empty' })

test('fresh candidate requires every independent source to prove empty', () => {
  assert.equal(classifyFreshEvidence(candidate()).status, 'fresh-candidate')
  const cases = [
    { browser: 'firefox' }, { production: false }, { ticket: undefined }, { extensionId: 'different' },
    { local: { rpa_install_ticket_v1: ticket, config: {} } }, { sync: { existing: 1 } },
    { browserFiles: 'unknown' }, { browserFiles: 'nonempty' }, { indexedDb: 'unknown' }, { indexedDb: 'nonempty' },
    { local: null }, { sync: null }, { version: 'different' }
  ]
  for (const change of cases) assert.equal(classifyFreshEvidence({ ...candidate(), ...change }).status, 'existing-or-unknown', JSON.stringify(change))
})

test('ticket value must match local storage and be structurally valid', () => {
  for (const change of [
    { local: {} }, { local: { rpa_install_ticket_v1: { ...ticket, token: 'different' } } },
    { ticket: { ...ticket, installedAt: NaN } }, { ticket: { ...ticket, token: '' } },
    { local: { rpa_install_ticket_v1: ticket, ipc_cache: {} } }
  ]) assert.equal(classifyFreshEvidence({ ...candidate(), ...change }).status, 'existing-or-unknown')
})
