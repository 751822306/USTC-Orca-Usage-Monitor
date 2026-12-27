import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildLabel, deploy, inventory, validateLive, withPrevious } from './transaction.mjs'

const plan = { candidate: 'b', installed: 'a', apply: true }

function fixture() {
  const key = 'local.cn-usage-monitor'
  const identity = { pluginKey: key, version: '0.3.0', resolvedCommit: null, contentHash: 'a', installedAt: 1 }
  const consentFingerprint = 'sha256-' + 'x'.repeat(43) + '='
  const record = { ...identity, source: { kind: 'local-path', path: 'reviewed' } }
  return {
    plugin: { ...identity, consentFingerprint, isDev: false, needsReconsent: false, status: 'running', restarts: 0,
      source: { kind: 'local-path', reference: 'reviewed', contentHash: 'a', resolvedCommit: null },
      hasWorker: true, execution: 'trusted-worker', capabilities: [], hooks: [], mcpServers: [],
      panels: [{ id: 'usage' }], commands: [{ id: 'usage.open', keybindings: [] }], statusBarItems: [{ id: 'usage' }] },
    entry: { ...record, capabilityHash: consentFingerprint }, provenance: { version: 1, entry: { ...record, consentFingerprint } },
    pointer: 'a', data: false, root: 'reviewed', version: '0.3.0'
  }
}

function fake(fault = '') {
  const events = []
  let hash = 'a'
  let revision = 0
  const check = name => {
    events.push(name)
    if (fault === name) throw new Error(name)
  }
  return {
    events, pointer: () => hash,
    guard(wanted) {
      check('guard ' + wanted)
      assert.equal(wanted, hash)
      return revision
    },
    test() { check('tests'); if (fault === 'concurrent') revision++ },
    backup() { check('backup'); if (fault === 'drift') revision++ },
    update() {
      check('before copy')
      hash = fault === 'other' ? 'unexpected' : 'b'
      check('after copy')
    },
    health(expected) {
      assert.equal(hash, expected)
      check('healthy ' + hash)
      if (fault === 'recovery failed' || fault === 'restore refused' && hash === 'b') throw new Error()
    },
    rollback() {
      check('rollback')
      if (fault === 'restore refused') throw new Error()
      hash = 'a'
    }
  }
}

test('same release, new content updates once, then rechecks health without a second write', () => {
  const io = fake()
  assert.equal(deploy(io, plan), 'updated')
  assert.equal(deploy(io, plan), 'unchanged')
  assert.equal(io.events.filter(e => e === 'before copy').length, 1)
  assert.equal(io.events.filter(e => e === 'backup').length, 1)
  assert.equal(io.events.filter(e => e === 'healthy b').length, 2)
})

test('verify-only and unexpected installed bytes never deploy', () => {
  const io = fake()
  assert.equal(deploy(io, { ...plan, apply: false }), 'verified')
  assert.throws(() => deploy(io, { ...plan, installed: 'wrong' }), /reviewed/)
  assert.ok(!io.events.includes('backup'))
  assert.equal(io.pointer(), 'a')
})

test('source, panel, permissions, approval, customization and worker status checks fail closed', () => {
  validateLive(fixture(), 'a', true)
  for (const change of [
    s => { s.plugin.source.kind = 'catalog' }, s => { s.plugin.source.reference = 'other' },
    s => { s.plugin.isDev = true }, s => { s.plugin.capabilities.push('new') },
    s => { s.plugin.panels[0].id = 'other' }, s => { s.plugin.commands.push({}) },
    s => { s.plugin.needsReconsent = true }, s => { s.entry.capabilityHash = 'different' },
    s => { s.provenance.entry.consentFingerprint = 'changed' }, s => { s.provenance.entry.contentHash = 'c' },
    s => { s.data = true }, s => { s.plugin.status = 'stopped' }, s => { s.plugin.restarts++ }
  ]) {
    const state = fixture()
    change(state)
    assert.throws(() => validateLive(state, 'a', true))
  }
})

for (const fault of ['tests', 'concurrent', 'backup', 'drift']) {
  test(fault + ' failure stops before any installation writes', () => {
    const io = fake(fault)
    assert.throws(() => deploy(io, plan))
    assert.equal(io.pointer(), 'a')
    assert.ok(!io.events.includes('before copy'))
  })
}

test('failure before any copy validates the original without a redundant host update', () => {
  const io = fake('before copy')
  assert.throws(() => deploy(io, plan), /Original installation verified healthy/)
  assert.ok(!io.events.includes('rollback'))
  assert.ok(io.events.includes('healthy a'))
})

for (const fault of ['after copy', 'healthy b', 'guard b']) {
  test(fault + ' failure after mutation restores the old build and verifies health', () => {
    const io = fake(fault)
    assert.throws(() => deploy(io, plan), /Original installation verified healthy/)
    assert.deepEqual(io.events.slice(-3), ['rollback', 'healthy a', 'guard a'])
    assert.equal(io.pointer(), 'a')
  })
}

test('a third build, rollback refusal or unhealthy recovery never reports success', () => {
  for (const fault of ['other', 'restore refused', 'recovery failed']) {
    const io = fake(fault)
    assert.throws(() => deploy(io, plan), /Recovery not verified/)
    if (fault === 'other') assert.ok(!io.events.includes('rollback'))
  }
})

function isolated(run) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'usage-fixture-'))
  try {
    const root = join(dir, 'candidate')
    const backup = join(dir, 'backup')
    for (const path of [root, backup]) {
      mkdirSync(join(path, 'src'), { recursive: true })
      writeFileSync(join(path, 'orca-plugin.json'), '{"version":"0.3.0"}')
      writeFileSync(join(path, 'src', 'worker.ts'), path === root ? 'new' : 'old')
    }
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'maintenance'))
    writeFileSync(join(root, 'maintenance', 'entry.mjs'), 'only in candidate')
    run(root, backup, inventory(backup), inventory(root, true))
  } finally {
    // Only the fresh synthetic fixture owned by this test.
    rmSync(dir, { recursive: true, force: false })
  }
}

test('the reversible overlay presents exact old bytes and returns all reviewed files even when the host throws', () => {
  isolated((root, backup, old, candidate) => {
    assert.throws(() => withPrevious(root, backup, old, candidate, () => {
      assert.deepEqual(inventory(root, true), old)
      throw new Error('synthetic refusal')
    }), /synthetic refusal/)
    assert.deepEqual(inventory(root, true), candidate)
    assert.deepEqual(readdirSync(join(root, '.git')), [])
  })
})

test('user edits and corrupt backups prevent restoring, including conflicting edits during recovery', () => {
  for (const when of ['before', 'backup', 'during']) isolated((root, backup, old, candidate) => {
    const file = join(when === 'backup' ? backup : root, 'src', 'worker.ts')
    let called = false
    if (when !== 'during') writeFileSync(file, 'custom')
    assert.throws(() => withPrevious(root, backup, old, candidate, () => {
      called = true
      writeFileSync(file, 'custom')
    }), /Recovery/)
    assert.equal(called, when === 'during')
    assert.equal(readFileSync(file, 'utf8'), 'custom')
  })
})

test('build label covers runtime sources but excludes itself, tests and generated declarations outside src', () => {
  isolated(root => {
    const before = buildLabel(root)
    writeFileSync(join(root, 'src', 'build.ts'), 'label')
    writeFileSync(join(root, 'src', 'worker.test.ts'), 'test')
    writeFileSync(join(root, 'generated.d.ts'), 'generated')
    assert.equal(buildLabel(root), before)
    writeFileSync(join(root, 'src', 'worker.ts'), 'change')
    assert.notEqual(buildLabel(root), before)
  })
})
