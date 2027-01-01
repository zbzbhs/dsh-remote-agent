import assert from 'node:assert/strict'
import test from 'node:test'
import { createRemoteCommands } from '../lib/hub/commands.js'

const agent = { id: 'session-1' }
const makeTools = (respond) => ({
  async execute(request) {
    return respond(request)
  },
})
const ok = (value) => ({ results: [{ result: { isError: false, value } }] })
const failure = (text) => ({ results: [{ result: { isError: true, value: text } }] })

function command(commands, name) {
  const found = commands.find((item) => item.name === name)
  assert.ok(found, `missing /${name}`)
  return found
}

test('remote commands register thin wrappers for existing tools', async () => {
  const calls = []
  const initiators = []
  const commands = createRemoteCommands({
    agents: { withInitiator(current, operation) { initiators.push(current); return operation() } },
    tools: makeTools(async (request) => {
      calls.push(request)
      return ok({ taskId: 'ra-123', accepted: true, node: 'worker-a', status: 'queued' })
    }),
  })
  assert.deepEqual(commands.map((item) => item.name), ['remote-task', 'remote-status', 'remote-cancel', 'remote-nodes'])
  const result = await command(commands, 'remote-task').handler({ agent, rawInput: 'Fix the failing tests' })
  assert.equal(result.kind, 'success')
  assert.match(result.text, /ra-123/)
  assert.equal(calls[0].agent, agent)
  assert.deepEqual(initiators, [agent])
  assert.equal(calls[0].calls[0].name, 'remote_task')
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), { goal: 'Fix the failing tests', mode: 'agent' })
})

test('uncertain dispatch keeps the task id and tells the user to reconcile before retrying', async () => {
  const commands = createRemoteCommands({
    tools: makeTools(async () => ok({
      taskId: 'ra-uncertain-7', accepted: false, status: 'uncertain',
      hint: '回执超时，可能已经开始。',
    })),
  })
  const result = await command(commands, 'remote-task').handler({ agent, rawInput: 'continue the migration' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /不要重复派发/)
  assert.match(result.text, /\/remote-status ra-uncertain-7/)
})

test('remote task command rejects blank goals and invalid caller before tool execution', async () => {
  let calls = 0
  const commands = createRemoteCommands({ tools: makeTools(async () => { calls += 1; return ok({}) }) })
  assert.equal((await command(commands, 'remote-task').handler({ agent, rawInput: '  ' })).kind, 'error')
  assert.equal((await command(commands, 'remote-task').handler({ rawInput: 'do work' })).kind, 'error')
  assert.equal(calls, 0)
})

test('status, cancel and nodes commands call matching existing tools', async () => {
  const calls = []
  const commands = createRemoteCommands({
    tools: makeTools(async (request) => {
      calls.push(request.calls[0])
      if (request.calls[0].name === 'remote_status') return ok({ taskId: 'ra-123', status: 'running', progressTail: [{ phase: 'tool', detail: 'read_file' }] })
      if (request.calls[0].name === 'remote_cancel') return ok({ taskId: 'ra-123', requested: true })
      return ok({ nodes: [{ nodeId: 'worker-a', online: true }] })
    }),
  })
  const status = await command(commands, 'remote-status').handler({ agent, rawInput: 'ra-123' })
  const cancel = await command(commands, 'remote-cancel').handler({ agent, rawInput: 'ra-123' })
  const nodes = await command(commands, 'remote-nodes').handler({ agent, rawInput: '' })
  assert.deepEqual(calls.map((item) => item.name), ['remote_status', 'remote_cancel', 'remote_nodes'])
  assert.deepEqual(JSON.parse(calls[0].arguments), { taskId: 'ra-123' })
  assert.match(status.text, /running/)
  assert.match(status.text, /read_file/)
  assert.match(cancel.text, /取消请求已发送/)
  assert.match(nodes.text, /worker-a.*在线/)
})

test('remote commands honor the session gate and surface tool failures', async () => {
  let calls = 0
  const commands = createRemoteCommands({
    tools: makeTools(async () => { calls += 1; return failure('remote node offline') }),
    sessionGate: { guard: () => '远程能力在此会话默认关闭。' },
  })
  const result = await command(commands, 'remote-task').handler({ agent, rawInput: 'do work' })
  assert.equal(result.kind, 'error')
  assert.match(result.text, /默认关闭/)
  assert.equal(calls, 0)

  const open = createRemoteCommands({ tools: makeTools(async () => failure('remote node offline')) })
  const failed = await command(open, 'remote-status').handler({ agent, rawInput: 'ra-123' })
  assert.equal(failed.kind, 'error')
  assert.match(failed.text, /remote node offline/)
})


test('commands without arguments omit input and all input hints are nonempty', () => {
  const commands = createRemoteCommands()
  assert.equal(commands.find((item) => item.name === 'remote-nodes').input, undefined)
  for (const item of commands) {
    if (item.input) assert.ok(typeof item.input.hint === 'string' && item.input.hint.trim())
  }
})
