import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isObject, parseQoder } from './parse.ts'
import { failure, type Reading } from './protocol.ts'

// Compatible with @qodercn-ai/qodercn-agent-sdk 1.0.63, daemon protocol v2.
// No session, prompt, tools, project, MCP server, or token payload is needed.
const SDK_VERSION = '1.0.63'
const INIT = {
  daemon_protocol_version: 2, sdk_version: SDK_VERSION,
  capabilities: ['multi_session_v2'], auth: { type: 'qodercli' }
}

function cliEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    QODER_AGENT_SDK_DAEMON: '1', QODER_AGENT_SDK_ENTRYPOINT: 'sdk-ts', QODER_AGENT_SDK_VERSION: SDK_VERSION
  }
  // In particular, never inherit agent credentials, Electron/Node switches, PATs
  // or service-account overrides. The CN CLI manages its own desktop login.
  const allowed = /^(SYSTEMROOT|WINDIR|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|TEMP|TMP|USERDOMAIN|USERNAME|COMPUTERNAME|PROGRAMDATA|PROGRAMFILES|PATH|PATHEXT|COMSPEC|PROCESSOR_ARCHITECTURE|LANG|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i
  for (const [key, value] of Object.entries(process.env)) if (allowed.test(key)) env[key] = value
  return env
}

function cliFailure(error: unknown): Reading {
  const code = isObject(error) ? error.code : error
  if (typeof code === 'string' && /unauth|not_logged_in|login_required|auth_required|sign.in|please log in|登录|401/i.test(code)) {
    return failure('login')
  }
  if (typeof code === 'string' && /unsupported|unknown.method|version.mismatch/i.test(code)) {
    return failure('unsupported')
  }
  return failure('unavailable')
}

export function quotaReply(body: unknown): Reading {
  if (!isObject(body)) return failure('invalid')
  // Session totals cannot be converted into an account balance.
  return body.usage == null ? cliFailure(body.usage_error) : parseQoder(body.usage)
}

export function queryQoder(signal: AbortSignal): Promise<Reading> {
  if (signal.aborted) return Promise.resolve(failure('unavailable'))
  const cwd = join(homedir(), '.qoder-cn')
  const cli = join(cwd, 'bin', 'qoderclicn', 'qoderclicn.exe')
  return new Promise<Reading>((resolve) => {
    const child = spawn(cli, ['--sdk'], {
      cwd, windowsHide: true, shell: false, env: cliEnvironment(), stdio: ['pipe', 'pipe', 'ignore']
    })
    let stage: 'init' | 'usage' | 'stop' = 'init'
    let result: Reading | null = null
    let buffer = ''
    let bytes = 0
    let closed = false
    let timer = setTimeout(() => finish(failure('timeout')), 15_000)
    const abort = () => finish(failure('unavailable'))
    function finish(reading: Reading) {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      child.stdin.destroy()
      child.stdout.destroy()
      if (child.exitCode === null && child.signalCode === null) child.kill()
      resolve(result ?? reading)
    }
    function send(type: string, args: Record<string, unknown> = {}) {
      const request = { type: 'daemon.' + type, ...args }
      child.stdin.write(JSON.stringify({ type: 'control_request', request_id: stage, request }) + '\n')
    }
    function shutdown(reading: Reading) {
      result = reading
      stage = 'stop'
      clearTimeout(timer)
      timer = setTimeout(() => finish(reading), 1500)
      send('shutdown')
    }
    function receive(line: string) {
      const frame = JSON.parse(line)
      if (frame?.type !== 'control_response') return
      const reply = frame.response
      if (reply?.request_id !== stage) return
      if (stage === 'stop') {
        child.stdin.end()
        return
      }
      if (reply.subtype !== 'success') {
        const failure = cliFailure(reply.error_code ?? reply.error)
        return stage === 'init' ? finish(failure) : shutdown(failure)
      }
      const body = reply.response
      if (stage === 'init') {
        if (body?.daemon_protocol_version !== 2 || !Array.isArray(body.capabilities) ||
            !body.capabilities.includes('daemon_queries_v1')) return shutdown(failure('unsupported'))
        stage = 'usage'
        send('get_usage_info')
      } else {
        shutdown(quotaReply(body))
      }
    }
    const ioError = () => finish(failure('unavailable'))
    child.on('error', (e: NodeJS.ErrnoException) => finish(failure(e.code === 'ENOENT' ? 'missing' : 'unavailable')))
    child.on('close', code => finish(failure(code === 41 ? 'login' : code === 42 ? 'unsupported' : 'unavailable')))
    child.stdin.on('error', ioError)
    child.stdout.on('error', ioError)
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (closed) return
      bytes += Buffer.byteLength(text)
      if (bytes > 256 * 1024) return finish(failure('invalid'))
      buffer += text
      try {
        let i: number
        while (!closed && (i = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, i).trim()
          buffer = buffer.slice(i + 1)
          if (line) receive(line)
        }
      } catch {
        finish(failure('invalid'))
      }
    })
    signal.addEventListener('abort', abort, { once: true })
    child.once('spawn', () => { if (!closed) send('initialize', INIT) })
  }).catch(() => failure('unavailable'))
}
