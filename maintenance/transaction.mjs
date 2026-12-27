import { createHash } from 'node:crypto'
import {
  constants, copyFileSync, existsSync, linkSync, lstatSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export class Stop extends Error {}
export function requireSafe(value, reason) {
  if (!value) throw new Stop(reason)
}

export function physical(path, directory = true) {
  const info = lstatSync(path)
  requireSafe(!info.isSymbolicLink() && (directory ? info.isDirectory() : info.isFile() && info.nlink === 1)
    && realpathSync.native(path) === resolve(path), 'Unexpected link, alias or file type')
}

export function digest(file) {
  physical(file, false)
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

// Include even ignored files. Orca copies these from local-path installations.
export function inventory(root, repo = false) {
  const files = new Map()
  function visit(dir, prefix) {
    physical(dir)
    for (const name of readdirSync(dir).sort()) {
      if (repo && !prefix && name === '.git') continue
      const file = join(dir, name)
      if (lstatSync(file).isDirectory()) visit(file, prefix + name + '/')
      else files.set(prefix + name, digest(file))
    }
  }
  visit(root, '')
  return files
}

export function buildLabel(root) {
  const hash = createHash('sha256')
  const manifest = 'orca-plugin.json'
  const files = readdirSync(join(root, 'src')).filter(name =>
    /\.tsx?$/.test(name) && !/\.(?:test|check)\.tsx?$/.test(name) && name !== 'build.ts')
  for (const name of [manifest, ...files.sort().map(file => 'src/' + file)]) {
    hash.update(name + '\0' + digest(join(root, name)) + '\n')
  }
  const version = JSON.parse(readFileSync(join(root, manifest), 'utf8')).version
  return version + ' · 构建 ' + hash.digest('hex').slice(0, 12)
}

export function validateLive({ plugin, entry, provenance, pointer, root, data, version }, hash, requireRunning) {
  const key = 'local.cn-usage-monitor'
  requireSafe(!data, 'Unexpected plugin data or settings. Preserve and review them manually')
  requireSafe(plugin?.pluginKey === key && plugin.isDev === false && plugin.source?.kind === 'local-path'
    && plugin.source.reference === root && plugin.source.resolvedCommit === null && plugin.version === version
    && plugin.hasWorker && plugin.execution === 'trusted-worker' && plugin.capabilities.length === 0
    && plugin.panels.length === 1 && plugin.panels[0].id === 'usage'
    && plugin.commands.length === 1 && plugin.commands[0].id === 'usage.open'
    && plugin.statusBarItems.length === 1 && plugin.statusBarItems[0].id === 'usage'
    && !plugin.commands[0].keybindings.length && !plugin.hooks.length && !plugin.mcpServers.length,
  'Local plugin identity, source or grants differ')
  requireSafe(plugin.needsReconsent === false && /^sha256-[A-Za-z0-9+/]{43}=$/.test(plugin.consentFingerprint)
    && entry?.capabilityHash === plugin.consentFingerprint && provenance?.version === 1
    && provenance.entry?.consentFingerprint === plugin.consentFingerprint,
  'Approval absent, stale or inconsistent')
  for (const item of [entry, provenance.entry]) {
    requireSafe(item.pluginKey === key && item.version === version && item.contentHash === hash
      && item.resolvedCommit === null && item.installedAt === entry.installedAt
      && isDeepStrictEqual(item.source, { kind: 'local-path', path: root }), 'Installation records differ')
  }
  requireSafe(pointer === hash && plugin.source.contentHash === hash, 'Unexpected active content')
  if (requireRunning) requireSafe(plugin.status === 'running' && plugin.restarts === 0, 'Worker unhealthy')
}

// Orca re-copies only its registered folder. On recovery expose the verified old
// bytes there briefly. Never edit host storage or switch branches. Move the
// candidate originals to an exclusive same-volume staging directory excluded by
// Orca. Leave any conflicting file and its saved original intact for inspection.
export function withPrevious(root, backup, before, candidate, update) {
  requireSafe(isDeepStrictEqual(inventory(root, true), candidate)
    && isDeepStrictEqual(inventory(backup), before), 'Recovery inputs changed')
  const metadata = join(root, '.git')
  physical(metadata)
  const stage = mkdtempSync(join(metadata, 'usage-recovery-'))
  const moves = []
  try {
    for (const [name, value] of candidate) {
      if (value === before.get(name)) continue
      const file = join(root, name)
      const saved = join(stage, String(moves.length))
      requireSafe(digest(file) === value, 'Source changed during recovery')
      renameSync(file, saved)
      const move = { file, saved, value }
      moves.push(move)
      if (before.has(name)) {
        copyFileSync(join(backup, name), file, constants.COPYFILE_EXCL)
        move.temporary = before.get(name)
      }
    }
    requireSafe(isDeepStrictEqual(inventory(root, true), before), 'Previous build could not be reproduced')
    update()
  } finally {
    let conflict = false
    for (const { file, saved, temporary, value } of moves.reverse()) {
      try {
        requireSafe(digest(saved) === value, 'Saved file changed')
        if (temporary) {
          requireSafe(digest(file) === temporary, 'Temporary file changed')
          unlinkSync(file)
        }
        requireSafe(!existsSync(file), 'New local customization')
        // An exclusive hard link preserves the original identity, ACL and times.
        linkSync(saved, file)
        unlinkSync(saved)
        requireSafe(digest(file) === value, 'Failed to return candidate')
      } catch { conflict = true }
    }
    requireSafe(!conflict && isDeepStrictEqual(inventory(root, true), candidate),
      'Recovery conflict. Preserve the private backup and .git/usage-recovery-* for manual review')
    rmdirSync(stage)
  }
}

export function deploy(io, plan) {
  const { installed, candidate, apply } = plan
  const active = io.pointer()
  requireSafe(active === candidate || active === installed, 'Not the reviewed installation')
  const baseline = io.guard(active)
  io.test()
  requireSafe(io.guard(active) === baseline, 'Concurrent change during verification')
  if (active === candidate) {
    io.health(candidate)
    return 'unchanged'
  }
  if (!apply) return 'verified'
  io.backup()
  requireSafe(io.guard(installed) === baseline, 'Concurrent change before deployment')
  try {
    io.update()
    io.health(candidate)
    io.guard(candidate)
    return 'updated'
  } catch (error) {
    const reason = error instanceof Stop ? error.message : 'Host operation failed'
    try {
      const current = io.pointer()
      if (current === candidate) io.rollback()
      else requireSafe(current === installed, 'Unknown installation after failure')
      io.health(installed)
      io.guard(installed)
    } catch (failure) {
      const why = failure instanceof Stop ? failure.message : 'Inspect private backup'
      throw new Stop(reason + '. Recovery not verified: ' + why)
    }
    throw new Stop(reason + '. Original installation verified healthy')
  }
}
