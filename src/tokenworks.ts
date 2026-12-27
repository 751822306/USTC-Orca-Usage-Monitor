import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isObject, parseTokenWorks } from './parse.ts'
import { failure, type Reading } from './protocol.ts'
import { knownVersion } from './releases.ts'

const ENDPOINT = 'https://id.ustc.edu.cn/ai/api/v1/usage'
const ISSUER = 'https://id.ustc.edu.cn/oidc'
const MAX_BYTES = 256 * 1024

// DSH writes a JSON session as a quoted scalar. Read that exact ref only. Do not
// load YAML tags, evaluate user paths/URLs, refresh a token or write back to DSH.
function sessionState(text: string, now: number) {
  const unreadable = { issue: 'authRead' } as const
  try {
    const lines = text.split(/\r?\n/)
    const indices = lines.flatMap((line, i) => /^\s*DSH_OIDC_USTC_SESSION\s*:/.test(line) ? [i] : [])
    if (!indices.length) return { issue: 'authPending' } as const
    if (indices.length !== 1) return unreadable
    const line = lines[indices[0]]
    const indent = line.search(/\S/)
    let raw = line.slice(line.indexOf(':') + 1).trim().replace(/,\s*$/, '')
    // The desktop YAML writer can fold a quoted scalar at a space or escape
    // the break inside a double-quoted string. Never absorb a sibling ref.
    if (raw.startsWith("'") || raw.startsWith('"')) {
      for (let i = indices[0] + 1; !raw.endsWith(raw[0]) && i < lines.length; i++) {
        if (lines[i].search(/\S/) <= indent || raw.length > MAX_BYTES) return unreadable
        const escaped = raw[0] === '"' && (raw.match(/\\+$/)?.[0].length ?? 0) % 2 === 1
        raw = (escaped ? raw.slice(0, -1) : raw + ' ') + lines[i].trim()
      }
    }
    const json = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1).replaceAll("''", "'")
      : raw.startsWith('"') ? JSON.parse(raw) : raw
    const session = JSON.parse(json)
    if (!isObject(session) || session.issuer !== ISSUER || typeof session.clientId !== 'string' ||
        !session.clientId || !isObject(session.identity) || typeof session.identity.sub !== 'string' ||
        'resourceBinding' in session || 'runtimeCredentialHash' in session ||
        typeof session.expiresAt !== 'number' || !Number.isFinite(session.expiresAt) ||
        typeof session.accessToken !== 'string' || !/^[\x21-\x7e]{1,16384}$/.test(session.accessToken)) return unreadable
    if (session.expiresAt * 1000 <= now) return { issue: 'authExpired' } as const
    return { access: session.accessToken }
  } catch {
    return unreadable
  }
}

export function sessionAccess(text: string, now = Date.now()): string | null {
  const state = sessionState(text, now)
  return state.issue ? null : state.access
}

function productAgent(): string | null {
  const env = process.env.TOKENWORKS_USER_AGENT_PRODUCT
  const valid = /^TokenWorks\/\d[0-9A-Za-z.+-]{0,39}$/
  if (env && valid.test(env)) return env
  const version = knownVersion()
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
  } else if (response.status === 401 || response.status === 403 || response.status === 426) {
    await response.body?.cancel().catch(() => {})
    result = failure(response.status === 401 ? 'login' : response.status === 403 ? 'forbidden' : 'incompatible')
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
  try {
    const s = await stat(loginFile())
    return [s.ino, s.ctimeMs, s.mtimeMs, s.size].join(':')
  } catch (error) {
    if (isObject(error) && error.code === 'ENOENT') return null
    throw new Error('authRead')
  }
}

export async function queryTokenWorks(signal: AbortSignal): Promise<Reading> {
  let session
  try {
    session = sessionState(await readFile(loginFile(), { encoding: 'utf8', signal }), Date.now())
  } catch (error) {
    return failure(isObject(error) && error.code === 'ENOENT' ? 'authPending' : 'authRead')
  }
  if (session.issue) return failure(session.issue)
  const product = productAgent()
  const timeout = AbortSignal.timeout(15_000)
  try {
    const response = await fetch(ENDPOINT, {
      method: 'GET', redirect: 'error', cache: 'no-store',
      headers: {
        accept: 'application/json', authorization: 'Bearer ' + session.access,
        ...(product ? { 'user-agent': product } : {})
      },
      signal: AbortSignal.any([signal, timeout])
    })
    return await readUsage(response)
  } catch {
    return failure(timeout.aborted ? 'timeout' : 'network')
  }
}
