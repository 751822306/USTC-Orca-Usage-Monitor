import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { stableVersion } from './protocol.ts'

const LIMIT = 128 * 1024
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const UUID = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const PRODUCT = new RegExp(
  String.raw`^HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\(?:\{${UUID}\}|${UUID})$`,
  'gim'
)
const run = promisify(execFile)
const HOUR = 3_600_000
let product: string | null = null
let expires = 0

// Usage can use an already verified product version but never waits on reg.exe.
export function knownVersion() {
  return Date.now() < expires ? product : null
}

export async function readProductVersion(query: (args: string[]) => Promise<string>): Promise<string | null> {
  try {
    const matches = await query(['query', UNINSTALL, '/s', '/e', '/d', '/f', '词元工坊'])
    const keys = matches.match(PRODUCT)
    if (keys?.length !== 1) return null
    const reply = await query(['query', keys[0], '/v', 'DisplayVersion'])
    const value = reply.match(/^[ \t]*DisplayVersion[ \t]+REG_SZ[ \t]+([\d.]+)[ \t]*$/im)?.[1]
    return stableVersion(value) ? value : null
  } catch {
    return null
  }
}

export async function installedVersion(): Promise<string | null> {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !/^[a-z]:\\/i.test(root)) return null
  product = await readProductVersion(async args => {
    const result = await run(join(root, 'System32', 'reg.exe'), args, {
      encoding: 'latin1', windowsHide: true, shell: false, timeout: 3500, maxBuffer: LIMIT
    })
    return result.stdout
  })
  expires = Date.now() + HOUR
  return product
}

type Get = (url: string, options: RequestInit) => Promise<Response>

export async function readReleaseIndex(signal: AbortSignal, get: Get): Promise<string | null> {
  try {
    const response = await get('https://tokenworks.ustc.edu.cn/releases/', {
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)])
    })
    if (response.status !== 200 || response.redirected || Number(response.headers.get('content-length')) > LIMIT) {
      await response.body?.cancel()
      return null
    }
    const reader = response.body?.getReader()
    if (!reader) return null
    const bytes = new Uint8Array(LIMIT)
    let length = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.byteLength > LIMIT) {
        await reader.cancel()
        return null
      }
      bytes.set(value, length)
      length += value.byteLength
    }
    // 官方索引按发布时间倒序，仅接受同目录的正式版链接，不请求链接目标。
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))
    const index = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    if (signal.aborted || /<(?:script|template|style)\b|<!--/i.test(index)) return null
    const first = index.match(/<li>\s*<a href="([\d.]+)\.html">\s*词元工坊\s+([^<>]+?)\s*<\/a>\s*<span>(\d{4}-\d\d-\d\d)<\/span>\s*<\/li>/)
    if (!first || !stableVersion(first[1]) || first[1] !== first[2]) return null
    const date = new Date(first[3])
    if (date.toISOString().slice(0, 10) !== first[3] || date.getTime() > Date.now() + 8 * HOUR) return null
    return first[1]
  } catch {
    return null
  }
}

export async function latestVersion(signal: AbortSignal): Promise<string | null> {
  return readReleaseIndex(signal, (url, init) => fetch(url, init))
}

// One serialized timer per worker. Never retain a failed or expired comparison.
export function watchVersions(signal: AbortSignal, local: typeof installedVersion, remote: typeof latestVersion,
  publish: (versions: { installed: string | null; latest: string | null }) => void) {
  let latest: string | null = null
  let due = 0
  let timer: ReturnType<typeof setTimeout>
  async function check() {
    const fetchIndex = Date.now() >= due
    const [installed, release] = await Promise.all([
      local().catch(() => null), fetchIndex ? remote(signal).catch(() => null) : latest
    ])
    if (signal.aborted) return
    latest = stableVersion(release) ? release : null
    if (fetchIndex) due = Date.now() + (latest ? 24 : 1) * HOUR
    publish({ installed: stableVersion(installed) ? installed : null, latest })
    timer = setTimeout(check, Math.min(HOUR, Math.max(0, due - Date.now())))
    timer.unref?.()
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  if (!signal.aborted) void check()
}
