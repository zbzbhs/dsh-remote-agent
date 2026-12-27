import test from 'node:test'
import assert from 'node:assert/strict'
import { registerRemoteTools } from '../lib/hub/tools.js'
import { ERROR_CODE } from '../lib/protocol.js'

function setup(report, { awaitError } = {}) {
  const tools = new Map()
  const calls = []
  let created = 0
  let task = null
  const node = { nodeId: 'n1', online: true, status: 'online', hello: { caps: ['fs', 'exec', 'selfcheck'] }, roots: ['D:\\work'] }
  const registry = {
    list: () => [node],
    onlineNodes: () => [node],
    pickAutoNode: () => 'n1',
    getNode: () => node,
    fsRequest: async (...args) => { calls.push(args); return typeof report === 'function' ? report() : report },
    createTask: ({ nodeId, spec }) => { created += 1; task = { taskId: spec.taskId, nodeId, accepted: false, status: 'queued' } },
    awaitAccepted: async (taskId) => { if (awaitError) throw awaitError(taskId); return task },
    getTask: (taskId) => task?.taskId === taskId ? task : null,
    listTasks: () => [],
    taskView: () => null,
    limits: { ackTimeoutMs: 100 },
  }
  registerRemoteTools({
    ctx: { tools: { register(def) { tools.set(def.name, def); return () => {} } } },
    registry,
    pulls: {},
    defaults: {},
  })
  return { tools, calls, created: () => created, task: () => task }
}

const args = { goal: 'echo ok', mode: 'exec', approval: 'manual', workspace: 'D:\\work' }

test('remote_task refreshes selfcheck before dispatch by default', async () => {
  const env = setup({ verdict: 'ok', blockingFailures: [] })
  const result = await env.tools.get('remote_task').execute(args)
  assert.equal(result.status, 'pending_approval')
  assert.equal(env.created(), 1)
  assert.equal(env.calls.length, 1)
  assert.deepEqual(env.calls[0].slice(0, 3), ['n1', 'selfcheck', { purpose: 'exec' }])
})

test('a blocked fresh gate fails before creating a task', async () => {
  const env = setup({ verdict: 'blocked', blockingFailures: [{ id: 'root-writable' }] })
  await assert.rejects(env.tools.get('remote_task').execute(args), /root-writable/)
  assert.equal(env.created(), 0)
})

test('precheck:false explicitly skips the network probe', async () => {
  const env = setup({ verdict: 'blocked', blockingFailures: [{ id: 'root-writable' }] })
  const result = await env.tools.get('remote_task').execute({ ...args, precheck: false })
  assert.equal(result.status, 'pending_approval')
  assert.equal(env.calls.length, 0)
  assert.equal(env.created(), 1)
})

test('accept timeout returns a trackable uncertain task instead of hiding its taskId', async () => {
  const env = setup({ verdict: 'ok', blockingFailures: [] }, {
    awaitError: () => Object.assign(new Error('ack did not arrive'), { code: ERROR_CODE.TASK_ACCEPT_TIMEOUT }),
  })
  const result = await env.tools.get('remote_task').execute({ ...args, approval: 'auto' })
  assert.equal(result.accepted, false)
  assert.equal(result.status, 'uncertain')
  assert.match(result.taskId, /^t-/)
  assert.equal(result.taskId, env.task().taskId)
  assert.match(result.hint, /暂不要重新派发/)
  assert.equal(env.created(), 1)
})

test('non-timeout errors from accept waiting are still surfaced', async () => {
  const env = setup({ verdict: 'ok', blockingFailures: [] }, {
    awaitError: () => Object.assign(new Error('task wait aborted'), { code: 'aborted' }),
  })
  await assert.rejects(env.tools.get('remote_task').execute({ ...args, approval: 'auto' }), /task wait aborted/)
})
