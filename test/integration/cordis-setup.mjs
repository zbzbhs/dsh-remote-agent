/**
 * Optional integration probe with real Cordis and simulated DSH services.
 * Run after installing @deepseek-ai/cordis@4.3.0 in a clean checkout, or set
 * DSH_TEST_ROOT to an isolated directory containing that dependency.
 * node test/integration/cordis-setup.mjs
 * Configuration writes are restricted to a temporary HOME and profile.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { apply } from '../../lib/index.js'
const root = process.env.DSH_TEST_ROOT || fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(path.join(root, 'package.json'))
const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href)
const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'remote-release-cordis-')))
process.env.USERPROFILE = folder
process.env.HOME = folder
process.env.DSH_PROFILE = 'desktop'
assert.equal(os.homedir(), folder)
const profile = path.join(folder, '.dsh', 'profiles', 'desktop')
fs.mkdirSync(profile, { recursive: true })
fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), 'plugins: []\n')
const ctx = new Context()
const routes = new Map(), upgrades = new Map(), tools = new Map(), commands = new Map()
const logs = []
const store = (map, key, value) => { assert.ok(!map.has(key), `duplicate ${key}`); map.set(key,value); return () => { if(map.get(key) === value) map.delete(key) } }
ctx.provide('webServer', { register: (route) => store(routes, route.path, route), registerUpgrade: (route) => store(upgrades, route.path, route) })
ctx.provide('tools', { register: (tool) => { assert.equal(typeof tool.output?.render, 'function'); return store(tools, tool.name, tool) }, execute: async () => ({ results: [] }) })
ctx.provide('commands', { register: (command) => store(commands, command.name, command) })
ctx.provide('systemPrompt', { section: () => () => {} })
ctx.provide('connection', { requestRejection: () => undefined })
ctx.provide('logger', Object.fromEntries(['info','warn','error','debug'].map(level => [level, (...args) => logs.push([level,...args]) ])))
ctx.provide('workspaceRegistry', { create: async (directory) => ({ id: directory }) })
let handles
try {
  await ctx.plugin({ name: 'release-role-probe', inject: ['webServer'], apply: (child) => { handles = apply(child, { role: '', stateDir: path.join(folder, 'state'), listenPort: 0, systemPrompt: true }) } })
  async function save(role, overrides = {}) {
    const route = routes.get('/api/remote-agent/setup/apply')
    assert.ok(route)
    const input = { role, nodeId: 'release-probe', transportMode: 'direct', hubUrl: 'ws://127.0.0.1:1/api/remote-agent/node', roots: [folder], ...overrides }
    const req = Readable.from([Buffer.from(JSON.stringify(input))])
    Object.assign(req, { method: 'POST', headers: { host: 'localhost', origin: 'http://localhost' } })
    let status, data
    const res = { writeHead(code) { status = code }, end(value) { data = JSON.parse(value) } }
    await route.handler(req, res)
    assert.equal(status, 200, JSON.stringify(data))
    assert.equal(data.applied, true, JSON.stringify(data))
    assert.equal(data.restartRequired, false, JSON.stringify(data))
    assert.equal(handles.role, role)
    await new Promise(resolve => setTimeout(resolve, 80))
    if (role === 'hub') {
      assert.ok(tools.size >= 24, `tools ${tools.size}`)
      assert.ok(commands.has('remote-task'))
    } else {
      assert.equal(tools.size, 0)
      assert.equal(commands.size, 0)
      assert.equal(handles.worker.mobileStatus().ready, true)
    }
    return { input, data }
  }
  async function status() {
    let data
    routes.get('/api/remote-agent/status').handler({ method: 'GET' }, { end(value) { data = JSON.parse(value) } })
    return data
  }
  function report(role) {
    console.log(JSON.stringify({ role, tools: tools.size, commands: commands.size, routes: routes.size, persistedRole: JSON.parse(fs.readFileSync(path.join(folder, 'state', 'instance.json'))).role }))
  }
  await save('hub')
  report('hub')
  const hub = handles.hub
  await save('hub')
  assert.equal(handles.hub, hub, 'unchanged hub must keep its registrations')
  await save('hub', { nodeId: 'new-hub-id' })
  assert.notEqual(handles.hub, hub)
  await save('worker')
  report('worker')
  const worker = handles.worker
  const { input } = await save('worker', { nodeId: 'updated-worker', hubUrl: 'ws://127.0.0.1:2/api/remote-agent/node', roots: [path.join(folder, 'projects')] })
  assert.notEqual(handles.worker, worker)
  const live = await status()
  assert.equal(live.nodeId, input.nodeId)
  assert.equal(live.url, input.hubUrl)
  assert.deepEqual(live.roots, input.roots)
  const mounted = handles.worker
  await save('worker', input)
  assert.equal(handles.worker, mounted, 'unchanged worker must keep its connection')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'state', 'instance.json'))).roots, input.roots)
  await save('hub')
  report('hub')
  assert.equal(logs.filter(entry => entry[0] === 'error').length, 0, JSON.stringify(logs.filter(entry => entry[0] === 'error')))
  console.log('PASS real Cordis service access, role transitions, same-role config updates and unchanged saves with simulated DSH services')
} finally {
  handles?.dispose()
  await ctx.fiber.dispose()
  fs.rmSync(folder, { recursive: true, force: true })
}


