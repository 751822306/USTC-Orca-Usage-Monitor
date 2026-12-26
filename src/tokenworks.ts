import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isObject, parseTokenWorks } from './parse.ts'
import { failure, type Reading } from './protocol.ts'
import { installedVersion } from './releases.ts'

const ENDPOINT = 'https://id.ustc.edu.cn/ai/api/v1/usage'
const ISSUER = 'https://id.ustc.edu.cn/oidc'
const MAX_BYTES = 256 * 1024

// DSH writes a JSON session as a quoted scalar. Read that exact ref only. Do not
// load YAML tags, evaluate user paths/URLs, refresh a token or write back to DSH.
export function sessionAccess(text: string, now = Date.now()): string | null {
  try {
    const lines = text.split(/\r?\n/).filter(line => /^\s*DSH_OIDC_USTC_SESSION\s*:/.test(line))
    if (lines.length !== 1) return null
    const raw = lines[0].slice(lines[0].indexOf(':') + 1).trim().replace(/,\s*$/, '')
    const json = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1).replaceAll("''", "'")
      : raw.startsWith('"') ? JSON.parse(raw) : raw
    const session = JSON.parse(json)
    if (!isObject(session) || session.issuer !== ISSUER || typeof session.clientId !== 'string' ||
        !session.clientId || !isObject(session.identity) || typeof session.identity.sub !== 'string' ||
        'resourceBinding' in session || 'runtimeCredentialHash' in session ||
        typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt) ||
        session.expiresAt * 1000 <= now || typeof session.accessToken !== 'string' ||
        !/^[\x21-\x7e]{1,16384}$/.test(session.accessToken)) return null
    return session.accessToken
  } catch {
    return null
  }
}

async function productAgent(): Promise<string | null> {
  const env = process.env.TOKENWORKS_USER_AGENT_PRODUCT
  const valid = /^TokenWorks\/\d[0-9A-Za-z.+-]{0,39}$/
  if (env && valid.test(env)) return env
  const version = await installedVersion()
  return version && valid.test('TokenWorks/' + version) ? 'TokenWorks/' + version : null
}

export function retryDelay(header: string | null, now = Date.now()): number | undefined {
  const raw = header?.trim()
  if (!raw) return
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1000
    : /^[A-Za-z]{3}, .+ GMT$/.test(raw) ? Date.parse(raw) - now : NaN
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 600_000) : undefined
}

async function readBody(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let bytes = 0
  let json = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    json += decoder.decode(value, { stream: true })
  }
  try {
    return JSON.parse(json + decoder.decode())
  } catch {
    return null
  }
}

export async function readUsage(response: Response): Promise<Reading> {
  const delay = retryDelay(response.headers.get('retry-after'))
  let result: Reading
  if (response.ok) {
    result = parseTokenWorks(await readBody(response, MAX_BYTES))
  } else if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {})
    result = failure('login')
  } else {
    const body = await readBody(response, 16 * 1024).catch(() => null)
    const code = isObject(body) ? body.error : null
    const busy = code === 'llm_usage_busy' || response.status === 429 ||
      (response.status === 503 && code !== 'llm_usage_unavailable')
    result = failure(busy ? 'busy' : 'unavailable')
  }
  if (delay) result.retryAfterMs = delay
  return result
}

function loginFile() {
  const dir = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  return join(dir, 'tokenworks-desktop-harness', '.credentials.yaml')
}

// Invalidate in-memory readings on sign-out or replacement, without caching a credential.
export async function loginRevision() {
  return stat(loginFile()).then(s => [s.ino, s.ctimeMs, s.mtimeMs, s.size].join(':'), () => null)
}

export async function queryTokenWorks(signal: AbortSignal): Promise<Reading> {
  const access = await readFile(loginFile(), { encoding: 'utf8', signal })
    .then(text => sessionAccess(text), () => null)
  if (!access) return failure('login')
  const product = await productAgent()
  const timeout = AbortSignal.timeout(15_000)
  try {
    const response = await fetch(ENDPOINT, {
      method: 'GET', redirect: 'error', cache: 'no-store',
      headers: {
        accept: 'application/json', authorization: 'Bearer ' + access,
        ...(product ? { 'user-agent': product } : {})
      },
      signal: AbortSignal.any([signal, timeout])
    })
    return await readUsage(response)
  } catch {
    return failure(timeout.aborted ? 'timeout' : 'network')
  }
}
