import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { registerSetupRoutes } from '../lib/setup-routes.js'
import { encodePairCode, decodePairCode } from '../lib/pairing.js'
import { MANAGED_BEGIN, MANAGED_END } from '../lib/setup.js'

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-setup-pair-')))
const original = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DSH_PROFILE: process.env.DSH_PROFILE }
process.env.HOME = home
process.env.USERPROFILE = home
process.env.DSH_PROFILE = 'pairing-test'
test.after(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function fixture(t, previous = {}) {
  const stateDir = fs.mkdtempSync(path.join(home, 'state-'))
  fs.writeFileSync(path.join(stateDir, 'instance.json'), JSON.stringify(previous))
  const profile = path.join(home, '.dsh', 'profiles', 'pairing-test')
  fs.mkdirSync(profile, { recursive: true })
  const patch = path.join(profile, 'cordis.patch.yml')
  fs.writeFileSync(patch, `${MANAGED_BEGIN}\n- id: remote-agent\n  name: dsh-remote-agent\n  config:\n    role: worker\n    token: old-secret\n    pinnedHubFingerprint: old-fingerprint\n${MANAGED_END}\n`)
  const routes = new Map()
  const ctx = { webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } } }
  let applied
  const disposers = registerSetupRoutes(ctx, { role: 'worker', stateDir }, () => {}, {
    onApplied(next) { applied = next; return { applied: true, restartRequired: false } },
  })
  t.after(() => disposers.forEach((fn) => fn()))
  return {
    patch,
    saved: () => JSON.parse(fs.readFileSync(path.join(stateDir, 'instance.json'), 'utf8')),
    applied: () => applied,
    async request(body) {
      const req = Readable.from([Buffer.from(JSON.stringify(body))])
      Object.assign(req, { method: 'POST', headers: { host: 'localhost', origin: 'http://localhost' } })
      let result
      const res = { statusCode: 200, writeHead(status) { this.statusCode = status }, end(data) { result = JSON.parse(data) } }
      await routes.get('/api/remote-agent/setup/apply')(req, res)
      return { status: res.statusCode, ...result }
    },
  }
}
const url = 'ws://100.64.0.2:19387/api/remote-agent/node'
const fingerprint = 'hubfp1-' + 'a'.repeat(22)

test('pairing saves the address, credential and pinned identity and applies all three live', async (t) => {
  const f = fixture(t, { role: 'worker', token: 'old-secret', pair: 'stale-code' })
  const pair = encodePairCode({ hubUrl: url, token: 'nt_test_only', hubFingerprint: fingerprint, nodeId: 'suggested' })
  const result = await f.request({ role: 'worker', pair, transportMode: 'relay', hubUrl: '', roots: [home] })
  assert.equal(result.status, 200)
  assert.equal(result.applied, true)
  assert.equal(result.restartRequired, false)
  for (const config of [f.saved(), f.applied()]) {
    assert.equal(config.transportMode, 'direct')
    assert.equal(config.hubUrl, url)
    assert.equal(config.token, 'nt_test_only')
    assert.equal(config.pinnedHubFingerprint, fingerprint)
    assert.equal(config.nodeId, 'suggested')
    assert.equal(config.pair, undefined)
    assert.deepEqual(config.roots, [home])
  }
  const yaml = fs.readFileSync(f.patch, 'utf8')
  assert.match(yaml, /token: "nt_test_only"/)
  assert.match(yaml, /pinnedHubFingerprint: "hubfp1-/)
  assert.doesNotMatch(yaml, /old-secret|old-fingerprint|dshra1:\/\//)
  assert.doesNotMatch(JSON.stringify(result), /nt_test_only|dshra1:\/\//)
})

test('relay pairing retains its credential and respects the locally chosen node ID', async (t) => {
  const f = fixture(t)
  const pair = encodePairCode({ relayUrl: 'wss://relay.example.test/relay', token: 'relay_test_only', nodeId: 'suggested' })
  const result = await f.request({ role: 'worker', pair, nodeId: 'chosen', roots: [home] })
  assert.equal(result.status, 200)
  assert.equal(f.applied().transportMode, 'relay')
  assert.equal(f.saved().relayUrl, 'wss://relay.example.test/relay')
  assert.equal(f.saved().token, 'relay_test_only')
  assert.equal(f.saved().nodeId, 'chosen')
})

test('new pairing clears stale credentials and pins when the new hub omits them', async (t) => {
  const f = fixture(t, { role: 'worker', token: 'old-secret', pinnedHubFingerprint: fingerprint, pair: 'stale-code' })
  const result = await f.request({ role: 'worker', pair: encodePairCode({ hubUrl: url }), roots: [home] })
  assert.equal(result.status, 200)
  for (const config of [f.saved(), f.applied()]) {
    assert.equal(config.token, '')
    assert.equal(config.pinnedHubFingerprint, '')
    assert.equal(config.pair, undefined)
  }
  assert.doesNotMatch(fs.readFileSync(f.patch, 'utf8'), /old-secret|old-fingerprint/)
})

test('invalid pairing is rejected before any files are modified', async (t) => {
  const f = fixture(t, { role: 'worker' })
  const before = fs.readFileSync(f.patch, 'utf8')
  const result = await f.request({ role: 'worker', pair: 'broken-code', transportMode: 'relay', roots: [home] })
  assert.equal(result.status, 400)
  assert.equal(result.error, 'bad-pair')
  assert.equal(fs.readFileSync(f.patch, 'utf8'), before)
  assert.equal(f.applied(), undefined)
})

test('an empty relay address cannot be reported as a successful configuration', async (t) => {
  const f = fixture(t)
  const before = fs.readFileSync(f.patch, 'utf8')
  const result = await f.request({ role: 'worker', transportMode: 'relay', relayUrl: '', roots: [home] })
  assert.equal(result.status, 400)
  assert.equal(result.error, 'relay-url-required')
  assert.equal(fs.readFileSync(f.patch, 'utf8'), before)
})

test('the copied YAML pairing line can be pasted directly', () => {
  const pair = encodePairCode({ hubUrl: url, token: 'nt_test_only' })
  assert.deepEqual(decodePairCode(`pair: '${pair}'`), decodePairCode(pair))
})
import { Config, resolveRoleDetail } from '../lib/index.js'

test('a valid pairing selects worker in automatic mode and preserves credentials through schema validation', () => {
  const pair = encodePairCode({ hubUrl: url, token: 'nt_test_only', hubFingerprint: fingerprint })
  const parsed = Config({ pair })
  assert.equal(parsed.pair, pair)
  assert.equal(Config({ token: 'nt_test_only', pinnedHubFingerprint: fingerprint }).token, 'nt_test_only')
  assert.equal(resolveRoleDetail(parsed).role, 'worker')
  assert.equal(resolveRoleDetail({ ...parsed, role: 'hub' }).role, 'hub')
  assert.equal(resolveRoleDetail({ role: 'auto', pair: 'invalid' }).role, 'hub')
})
