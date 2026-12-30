import assert from 'node:assert/strict'
import test from 'node:test'
import { assertWorkerReady, roleSwitchBlocker, runRoleTransition } from '../lib/role-transition.js'

test('role switch protection includes running and durable queued tasks', () => {
  assert.match(roleSwitchBlocker({ hubTasks: [{ status: 'running' }] }), /1 条远程任务未结束/)
  assert.match(roleSwitchBlocker({ workerStatus: { running: 0, queued: 2 } }), /2 条排队任务/)
  assert.equal(roleSwitchBlocker({ hubTasks: [{ status: 'completed' }], workerStatus: { running: 0, queued: 0 } }), '')
})


test('role switch rejects an idle worker fallback but accepts initialized and legacy mounts', () => {
  const idle = Object.assign(() => {}, { mobileStatus: () => ({ ready: false, running: 0, queued: 0 }) })
  const ready = Object.assign(() => {}, { mobileStatus: () => ({ ready: true, online: false, running: 0, queued: 0 }) })
  assert.throws(() => assertWorkerReady(idle), /副机初始化失败/)
  assert.equal(assertWorkerReady(ready), ready)
  const legacy = () => {}
  assert.equal(assertWorkerReady(legacy), legacy)
})

test('role switch waits for the initial worker mount before replacing it', async () => {
  const events = []
  let role = 'worker'
  let config = { role: 'worker' }
  const nextConfig = { role: 'hub', roots: ['D:/submitted-workspace'], relay: { url: 'wss://relay.example.test' } }
  const result = await runRoleTransition({
    nextRole: 'hub', nextConfig, previousRole: role, previousUnconfigured: false, previousConfig: config,
    waitForInitialMount: async () => events.push('wait'),
    disposeCurrent: () => events.push('dispose'),
    replaceConfig: (value) => { config = value; events.push(`config:${value.role}`) },
    mountRole: async (value, mountedConfig) => {
      assert.equal(mountedConfig, nextConfig)
      assert.deepEqual(mountedConfig.roots, ['D:/submitted-workspace'])
      assert.equal(mountedConfig.relay.url, 'wss://relay.example.test')
      events.push(`mount:${value}`)
    },
    commitRoleState: (value) => { role = value; events.push(`commit:${value}`) },
  })
  assert.equal(result.applied, true)
  assert.equal(result.restartRequired, false)
  assert.equal(role, 'hub')
  assert.deepEqual(events, ['wait', 'dispose', 'config:hub', 'mount:hub', 'commit:hub'])
})

test('failed role mount restores the previous configuration and role', async () => {
  const events = []
  let role = 'hub'
  let config = { role: 'hub', keep: true }
  const previousConfig = { ...config }
  const result = await runRoleTransition({
    nextRole: 'worker', nextConfig: { role: 'worker' }, previousRole: role, previousUnconfigured: false, previousConfig,
    disposeCurrent: () => events.push('dispose'),
    replaceConfig: (value) => { config = value; events.push(`config:${value.role}`) },
    mountRole: async (value) => { events.push(`mount:${value}`); if (value === 'worker') throw new Error('missing dependency') },
    commitRoleState: (value) => { role = value; events.push(`commit:${value}`) },
  })
  assert.equal(result.applied, false)
  assert.equal(result.restartRequired, true)
  assert.match(result.note, /missing dependency/)
  assert.deepEqual(config, previousConfig)
  assert.equal(role, 'hub')
  assert.deepEqual(events, ['dispose', 'config:worker', 'mount:worker', 'dispose', 'config:hub', 'mount:hub', 'commit:hub'])
})

test('failed first configuration does not pretend there was an old role to restore', async () => {
  const roles = []
  await runRoleTransition({
    nextRole: 'hub', nextConfig: { role: 'hub' }, previousRole: 'hub', previousUnconfigured: true, previousConfig: {},
    disposeCurrent() {}, replaceConfig() {},
    mountRole: async () => { throw new Error('service missing') },
    commitRoleState: (role, unconfigured) => roles.push([role, unconfigured]),
  })
  assert.deepEqual(roles, [['hub', true]])
})
