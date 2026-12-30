/**
 * Offline tests for the parts of dsh-zhilian-api that decide where requests go
 * and what routes get written: site addresses, protocol families and the
 * provider rows built for a site joined with a key.
 *
 * node --test sites.test.js
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// index.js reads settings at import time only through apply(); the home is
// redirected anyway so nothing here can touch a real profile.
const home = join(tmpdir(), `dsh-za-sites-${String(process.pid)}`)
mkdirSync(home, { recursive: true })
process.env.DSH_HOME = home
process.on('exit', () => {
  try { rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ }
})

const { normalizeOrigin, isAllowedOrigin, buildCustomProviders, buildProviders, familyOf } = await import('./index.js')

test('a bare host becomes an https origin', () => {
  assert.equal(normalizeOrigin('example.com'), 'https://example.com')
  assert.equal(normalizeOrigin(' https://example.com/v1 '), 'https://example.com')
  assert.equal(normalizeOrigin('http://127.0.0.1:3000/v1'), 'http://127.0.0.1:3000')
  // The scheme is matched without regard to letter case.
  assert.equal(normalizeOrigin('HTTPS://Example.COM'), 'https://example.com')
})

test('addresses that would send a key somewhere unsafe are refused', () => {
  assert.throws(() => normalizeOrigin(''), /请输入站点地址/)
  assert.throws(() => normalizeOrigin('http://example.com'), /https/)
  // Mixed-case schemes are recognised, not mistaken for a bare host.
  assert.equal(normalizeOrigin('hTtPs://Example.com'), 'https://example.com')
  assert.throws(() => normalizeOrigin('ftp://example.com'), /格式/)
  assert.throws(() => normalizeOrigin('https://user:pass@example.com'), /用户名或密码/)
  assert.throws(() => normalizeOrigin('https://exa mple.com'), /格式/)
})

test('only a loopback address may use plain http', () => {
  assert.equal(isAllowedOrigin('http://127.0.0.1:8080'), true)
  assert.equal(isAllowedOrigin('http://localhost'), true)
  assert.equal(isAllowedOrigin('http://[::1]:9000'), true)
  assert.equal(isAllowedOrigin('http://192.168.1.2:3000'), false)
  assert.equal(isAllowedOrigin('https://example.com'), true)
  assert.equal(isAllowedOrigin('not a url'), false)
})

test('a model name decides its protocol family', () => {
  assert.equal(familyOf('gpt-5.2'), 'gpt')
  assert.equal(familyOf('o3-mini'), 'gpt')
  assert.equal(familyOf('claude-sonnet-5-5'), 'claude')
  assert.equal(familyOf('anthropic/claude-opus-5-5'), 'claude')
})

test('a site joined with a key gets one route per family its models fall into', () => {
  const site = { origin: 'https://relay.example', title: 'Relay', models: ['gpt-5.2', 'claude-sonnet-5-5', 'deepseek-v4'] }
  const built = buildCustomProviders('7', site, 'DSH_SITE_7')
  assert.deepEqual(Object.keys(built.providers).sort(), ['zhilian-7-chat', 'zhilian-7-claude', 'zhilian-7-gpt'])
  const gpt = built.providers['zhilian-7-gpt']
  assert.equal(gpt.baseURL, 'https://relay.example/v1')
  assert.equal(gpt.api, 'openai-responses')
  assert.equal(gpt.apiKeyEnv, 'DSH_SITE_7')
  assert.deepEqual(gpt.models.map(model => model.id), ['gpt-5.2'])
  assert.equal(built.providers['zhilian-7-claude'].baseURL, 'https://relay.example')
  assert.equal(built.providers['zhilian-7-chat'].api, 'openai-completions')
  // A site without a display name is shown by its address.
  assert.equal(built.providers['zhilian-7-chat'].displayName, 'Relay · 通用')
})

test('a site with no models in a family gets no route for it', () => {
  const site = { origin: 'https://relay.example', title: '', models: ['deepseek-v4'] }
  const built = buildCustomProviders('2', site, 'DSH_SITE_2')
  assert.deepEqual(Object.keys(built.providers), ['zhilian-2-chat'])
  // With no title the address stands in for it.
  assert.equal(built.providers['zhilian-2-chat'].displayName, 'https://relay.example · 通用')
})

test('a duplicate model name is listed once', () => {
  const site = { origin: 'https://relay.example', title: '', models: ['deepseek-v4', 'deepseek-v4'] }
  const built = buildCustomProviders('3', site, 'DSH_SITE_3')
  assert.deepEqual(built.providers['zhilian-3-chat'].models.map(model => model.id), ['deepseek-v4'])
})

test('default-site routes keep their ids and gain the site origin in their address', () => {
  const catalog = new Map([['default', { gpt: ['gpt-5.2'], claude: [], chat: ['deepseek-v4'] }]])
  const built = buildProviders(catalog, { default: 'DSH_NEWAPI_G21' }, ['default'])
  assert.deepEqual(Object.keys(built.providers).sort(), ['zhilian-g21-chat', 'zhilian-g21-gpt'])
  assert.equal(built.providers['zhilian-g21-chat'].baseURL, 'https://si.zlink.win/v1')
})
