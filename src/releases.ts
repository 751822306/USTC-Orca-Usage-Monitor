import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const LIMIT = 128 * 1024
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const UUID = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const PRODUCT = new RegExp(
  String.raw`^HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\(?:\{${UUID}\}|${UUID})$`,
  'gim'
)
const run = promisify(execFile)
let cached: { until: number; version: Promise<string | null> } | undefined

export async function readProductVersion(query: (args: string[]) => Promise<string>): Promise<string | null> {
  try {
    const matches = await query(['query', UNINSTALL, '/s', '/e', '/d', '/f', '词元工坊'])
    const keys = matches.match(PRODUCT)
    if (keys?.length !== 1) return null
    const reply = await query(['query', keys[0], '/v', 'DisplayVersion'])
    return reply.match(/^[ \t]*DisplayVersion[ \t]+REG_SZ[ \t]+(\d{1,6}\.\d{1,6}\.\d{1,6})[ \t]*$/im)?.[1] ?? null
  } catch {
    return null
  }
}

export async function installedVersion(): Promise<string | null> {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !/^[a-z]:\\/i.test(root)) return null
  const now = Date.now()
  if (!cached || now >= cached.until) {
    const version = readProductVersion(async args => {
      const result = await run(join(root, 'System32', 'reg.exe'), args, {
        encoding: 'latin1', windowsHide: true, shell: false, timeout: 3500, maxBuffer: LIMIT
      })
      return result.stdout
    })
    cached = { until: now + 3_600_000, version }
  }
  return cached.version
}

type Get = (url: string, options: RequestInit) => Promise<Response>

export async function readReleaseIndex(signal: AbortSignal, get: Get): Promise<string | null> {
  try {
    const response = await get('https://tokenworks.ustc.edu.cn/releases/', {
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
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
    return html.match(/<a\b[^<>]*?\shref\s*=\s*(["'])(\d{1,6}\.\d{1,6}\.\d{1,6})\.html\1(?=\s|>)/i)?.[2] ?? null
  } catch {
    return null
  }
}

export async function latestVersion(signal: AbortSignal): Promise<string | null> {
  return readReleaseIndex(signal, (url, init) => fetch(url, init))
}
