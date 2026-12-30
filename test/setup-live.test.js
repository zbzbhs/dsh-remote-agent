import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../lib/index.js'

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-config-')))
const originalHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DSH_PROFILE: process.env.DSH_PROFILE }
process.env.HOME = home
process.env.USERPROFILE = home
process.env.DSH_PROFILE = 'live-config-test'
test.after(() => {
  for (const [key, value] of Object.entries(originalHome)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function fixture(t, config = {}) {
  const folder = fs.mkdtempSync(path.join(home, 'case-'))
  const profile = path.join(home, '.dsh', 'profiles', 'live-config-test')
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), 'plugins: []\n')
  const routes = new Map(), upgrades = new Map(), tools = new Map()
  const register = (map, key, value) => {
    assert.ok(!map.has(key), `duplicate registration ${key}`)
    map.set(key, value)
    return () => { if (map.get(key) === value) map.delete(key) }
  }
  const ctx = {
    webServer: {
      register: (route) => register(routes, route.path, route.handler),
      registerUpgrade: (route) => register(upgrades, route.path, route.handler),
    },
    tools: { register: (tool) => register(tools, tool.name, tool) },
    systemPrompt: { section: () => () => {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    effect: (fn) => fn(),
    get: () => undefined,
  }
  const handles = apply(ctx, { role: '', stateDir: folder, listenPort: 0, systemPrompt: false, ...config })
  t.after(() => handles.dispose())
  async function request(endpoint, body) {
    const handler = routes.get(`/api/remote-agent/${endpoint}`)
    assert.equal(typeof handler, 'function', `missing ${endpoint}`)
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method: body === undefined ? 'GET' : 'POST', headers: { host: 'localhost', origin: 'http://localhost' } })
    let response
    const res = { statusCode: 200, writeHead(code) { this.statusCode = code }, end(data) { response = JSON.parse(data) } }
    await handler(req, res)
    assert.equal(res.statusCode, 200, JSON.stringify(response))
    return response
  }
  const worker = { role: 'worker', transportMode: 'direct', hubUrl: 'ws://127.0.0.1:1/api/remote-agent/node', roots: [folder], nodeId: 'live-test' }
  return { handles, folder, request, worker, tools }
}

test('same-role worker configuration updates live status and persisted settings', async (t) => {
  const { handles, folder, request, worker } = fixture(t)
  assert.equal((await request('setup/apply', worker)).applied, true)
  const first = handles.worker
  const roots = [path.join(folder, 'projects')]
  const update = { ...worker, nodeId: 'updated-worker', hubUrl: 'ws://127.0.0.1:2/api/remote-agent/node', roots }
  const result = await request('setup/apply', update)
  assert.equal(result.applied, true)
  assert.equal(result.restartRequired, false)
  assert.match(result.note, /配置已即时更新/)
  assert.notEqual(handles.worker, first)
  const status = await request('status')
  assert.equal(status.nodeId, update.nodeId)
  assert.equal(status.url, update.hubUrl)
  assert.deepEqual(status.roots, roots)
  const state = await request('setup/state')
  assert.equal(state.configured, true)
  assert.equal(state.effectiveRole, 'worker')
  assert.deepEqual(state.current.roots, roots)
  const saved = JSON.parse(fs.readFileSync(path.join(folder, 'instance.json'), 'utf8'))
  assert.equal(saved.hubUrl, update.hubUrl)
  assert.deepEqual(saved.roots, roots)
})

test('saving an unchanged live worker config leaves the connection and tasks intact', async (t) => {
  const { handles, request, worker } = fixture(t)
  await request('setup/apply', worker)
  const mounted = handles.worker
  const status = mounted.mobileStatus
  mounted.mobileStatus = () => ({ ...status(), running: 1, queued: 2 })
  const result = await request('setup/apply', worker)
  assert.equal(result.applied, true)
  assert.equal(result.restartRequired, false)
  assert.match(result.note, /当前配置已生效/)
  assert.equal(handles.worker, mounted)
})

test('worker tasks defer changed config and allow retry without restart', async (t) => {
  const { handles, folder, request, worker } = fixture(t)
  await request('setup/apply', worker)
  const mounted = handles.worker
  const status = mounted.mobileStatus
  mounted.mobileStatus = () => ({ ...status(), running: 1, queued: 2 })
  const update = { ...worker, nodeId: 'pending-worker' }
  const pending = await request('setup/apply', update)
  assert.equal(pending.applied, false)
  assert.equal(pending.restartRequired, false)
  assert.equal(pending.retryable, true)
  assert.match(pending.note, /1 条运行、2 条排队任务/)
  assert.equal(handles.worker, mounted)
  assert.equal((await request('setup/state')).current.nodeId, worker.nodeId)
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'instance.json'), 'utf8')).nodeId, update.nodeId)
  mounted.mobileStatus = status
  const applied = await request('setup/apply', update)
  assert.equal(applied.applied, true)
  assert.equal(applied.restartRequired, false)
  assert.equal((await request('status')).nodeId, update.nodeId)
})

test('same-role hub config updates without duplicate routes and respects active tasks', async (t) => {
  const { handles, request, tools } = fixture(t)
  await request('setup/apply', { role: 'hub', nodeId: 'hub-before' })
  const first = handles.hub
  first.registry.tasks.set('running-test', { taskId: 'running-test', status: 'running' })
  const update = { role: 'hub', nodeId: 'hub-after' }
  const pending = await request('setup/apply', update)
  assert.equal(pending.applied, false)
  assert.equal(pending.retryable, true)
  assert.equal(pending.restartRequired, false)
  assert.equal(handles.hub, first)
  first.registry.tasks.clear()
  const finished = { taskId: 'finished-test', status: 'completed', waiters: new Set(), summary: 'keep this result' }
  first.registry.tasks.set(finished.taskId, finished)
  const applied = await request('setup/apply', update)
  assert.equal(applied.applied, true)
  assert.equal(applied.restartRequired, false)
  assert.notEqual(handles.hub, first)
  assert.equal(handles.hub.registry.getTask(finished.taskId), finished)
  assert.ok(tools.size >= 24)
  const same = handles.hub
  assert.equal((await request('setup/apply', update)).applied, true)
  assert.equal(handles.hub, same)
})

test('same-role save during initial worker import waits for the mounted worker', async (t) => {
  const { handles, request, worker } = fixture(t, { role: 'worker' })
  const result = await request('setup/apply', worker)
  assert.equal(result.applied, true)
  assert.equal(result.restartRequired, false)
  assert.equal(handles.worker.mobileStatus().ready, true)
  assert.equal((await request('status')).url, worker.hubUrl)
})
