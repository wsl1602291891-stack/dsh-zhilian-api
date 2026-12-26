/**
 * Offline harness for the dsh-zhilian-api Host half.
 *
 * A fake Cordis context captures the plugin's loopback handler; `fetch` is
 * replaced so the site and the version manifest are answered locally. Nothing
 * here talks to the real site.
 *
 * Run with: node _harness.mjs
 */

import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = join(tmpdir(), `dsh-za-harness-${String(process.pid)}`)
mkdirSync(join(home, 'storages'), { recursive: true })
process.env.DSH_HOME = home
process.on('exit', () => {
  try { rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ }
})

// ── stand-in network ────────────────────────────────────────────────────────
const hits = []
const net = {
  /** Which hosts are unreachable at the connection level. */
  down: new Set(),
  /** The version manifest the site serves. */
  manifest: { plugins: { 'dsh-zhilian-api': { version: '1.2.0' } } }
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input))
  hits.push({ host: url.hostname, path: url.pathname, method: init.method ?? 'GET' })
  if (net.down.has(url.hostname)) throw new TypeError('fetch failed')
  const json = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (url.pathname === '/dsh/versions.json') return json(200, net.manifest)
  if (url.pathname === '/api/status') {
    return json(200, { success: true, data: { quota_per_unit: 500000, usd_exchange_rate: 1, system_name: 'stand-in' } })
  }
  if (url.pathname === '/api/pricing') return json(200, { success: true, data: [] })
  return json(404, { success: false, message: 'not found' })
}

const plugin = await import('./index.js')

// ── fake context ────────────────────────────────────────────────────────────
let handler
const installs = []
const manager = {
  listBundles: async () => [
    { name: 'dsh-zhilian-api', installed: true, removable: true, source: 'https://codeload.github.com/wsl1602291891-stack/dsh-zhilian-api/tar.gz/a8aa817' }
  ],
  installBundle: async (spec, options) => {
    installs.push({ spec, options })
    return { application: 'restart-required', changed: true, version: '9.9.9' }
  }
}
const ctx = {
  webServer: {
    register(route) {
      handler = route.handler
      return () => { handler = undefined }
    }
  },
  effect(fn) {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  get(name) {
    return name === 'pluginManager' ? manager : undefined
  }
}

plugin.apply(ctx)
await new Promise((resolve) => setTimeout(resolve, 100))

/** Drive the captured handler with plain request and response objects. */
const call = (method, path, body) =>
  new Promise((resolve) => {
    const req = {
      method,
      url: path,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
      [Symbol.asyncIterator]: async function* () {
        if (body !== undefined) yield Buffer.from(body)
      }
    }
    const chunks = []
    const res = {
      headersSent: false,
      status: 0,
      headers: {},
      writeHead(status, headers) {
        this.status = status
        this.headers = headers ?? {}
        this.headersSent = true
      },
      end(text) {
        if (text !== undefined) chunks.push(text)
        const raw = chunks.join('')
        try {
          resolve({ status: this.status, raw, body: raw === '' ? null : JSON.parse(raw) })
        } catch {
          resolve({ status: this.status, raw, body: null })
        }
      }
    }
    Promise.resolve(handler(req, res)).catch((error) => {
      resolve({ status: 0, error: String(error?.message ?? error) })
    })
  })

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${detail}`}`)
}

const BASE = '/plugins/dsh-zhilian-api'

// ── site requests: new host first, previous host as fallback ────────────────
let r = await call('GET', `${BASE}/state`)
check('state answers 200', r.status === 200, JSON.stringify(r.body).slice(0, 120))
check('state names the new host as the site', r.body?.site === 'https://si.zlink.win', r.body?.site)
check('the site was asked on the new host', hits.some((h) => h.host === 'si.zlink.win' && h.path === '/api/status'))

net.down.add('si.zlink.win')
const before = hits.length
await call('POST', `${BASE}/refresh`, '{}')
const fallback = hits.slice(before)
check(
  'when the new host is unreachable the previous one is asked',
  fallback.some((h) => h.host === 'si.888425.xyz'),
  JSON.stringify(fallback.map((h) => `${h.host}${h.path}`))
)
net.down.delete('si.zlink.win')

// ── self-update ─────────────────────────────────────────────────────────────
r = await call('GET', `${BASE}/update/state`)
check('update state answers 200', r.status === 200, JSON.stringify(r.body))
check(
  'no update is offered when the versions match',
  r.body?.available === false && r.body?.latest === '1.2.0',
  JSON.stringify(r.body)
)
check('installed version is reported', /^\d+\.\d+\.\d+$/.test(String(r.body?.version)), String(r.body?.version))

net.manifest = { plugins: { 'dsh-zhilian-api': { version: '9.9.9' } } }
// The manifest is cached for an hour; the test changes it, so the next read must bypass the cache.
r = await call('GET', `${BASE}/update/state?force=1`)
check('a newer manifest version is reported', r.body?.available === true && r.body?.latest === '9.9.9', JSON.stringify(r.body))

r = await call('POST', `${BASE}/update/install`, '{}')
check('install answers 200', r.status === 200, JSON.stringify(r.body))
check('install went through the plugin manager', installs.length === 1 && installs[0].spec.endsWith('dsh-zhilian-api-9.9.9.tgz'), installs[0]?.spec)
check('install names the exact package and version', JSON.stringify(installs[0]?.options?.expected) === '{"name":"dsh-zhilian-api","version":"9.9.9"}', JSON.stringify(installs[0]?.options?.expected))
check('install reports a restart is needed', r.body?.application === 'restart-required', r.body?.application)

r = await call('POST', `${BASE}/update/install`, '{}')
check('a repeat install is still allowed (the manager decides)', r.status === 200, JSON.stringify(r.body))

r = await call('GET', `${BASE}/update/state`)
check('after install the version on disk is still the running one until restart', r.body?.version !== '9.9.9', String(r.body?.version))

const failed = results.filter((entry) => !entry.ok)
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} passed`)
if (failed.length > 0) process.exitCode = 1
process.exit(process.exitCode ?? 0)
