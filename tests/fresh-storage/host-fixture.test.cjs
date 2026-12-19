'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

// Test-only host: no native messaging and no user Home. Tests create all
// paths themselves and never introduce symlinks; lexical containment alone
// is not a security boundary against untrusted paths or filesystem races.
// This fixture is not evidence of real host semantics.
class FixtureHost {
  constructor (root) { this.root = root }

  resolve (relative) {
    if (typeof relative !== 'string' || path.isAbsolute(relative)) throw new Error('invalid fixture path')
    const target = path.resolve(this.root, relative)
    if (target === this.root || !target.startsWith(this.root + path.sep)) throw new Error('outside fixture root')
    return target
  }

  async createDirectory (relative) {
    try {
      await fs.mkdir(this.resolve(relative))
      return true
    } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
  }

  write (relative, value) { return fs.writeFile(this.resolve(relative), value, { flag: 'wx' }) }
  read (relative) { return fs.readFile(this.resolve(relative), 'utf8') }
}

test('fixture contains writes and preserves sentinel on duplicate create', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rpa-fresh-fixture-'))
  t.after(async () => {
    // Only the known artifacts created by this test; unexpected contents keep
    // the directory in place and make cleanup fail instead of deleting them.
    const removeIfPresent = async target => {
      try { await fs.unlink(target) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    await removeIfPresent(path.join(root, 'probe', 'token'))
    await removeIfPresent(path.join(root, 'sentinel'))
    try { await fs.rmdir(path.join(root, 'probe')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    await fs.rmdir(root)
  })
  const host = new FixtureHost(root)
  await fs.writeFile(path.join(root, 'sentinel'), 'original bytes')
  assert.equal(await host.createDirectory('probe'), true)
  assert.equal(await host.createDirectory('probe'), false)
  await host.write(path.join('probe', 'token'), 'fixture-token')
  assert.equal(await host.read(path.join('probe', 'token')), 'fixture-token')
  await assert.rejects(host.write(path.join('probe', 'token'), 'overwrite'), { code: 'EEXIST' })
  assert.throws(() => host.resolve('../outside'), /outside fixture root/)
  assert.throws(() => host.resolve(path.resolve(root, 'outside')), /invalid fixture path/)
  assert.equal(await fs.readFile(path.join(root, 'sentinel'), 'utf8'), 'original bytes')
})
