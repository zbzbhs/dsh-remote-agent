import test from 'node:test'
import assert from 'node:assert/strict'
import { createRemoteTaskMessage } from '../lib/node/runner.js'

test('remote agent followup is a complete identified DSH user message', () => {
  const message = createRemoteTaskMessage('inspect this repo', () => 'msg-fixed')
  assert.deepEqual(message, {
    id: 'msg-fixed',
    role: 'user',
    content: [{ type: 'text', text: 'inspect this repo' }],
    source: { kind: 'cordis-host-runner' },
  })
  assert.ok(Object.isFrozen(message.source), 'plugin source identity is shared immutable metadata')
})

test('remote agent followup IDs are unique and valid non-empty strings', () => {
  const first = createRemoteTaskMessage('one')
  const second = createRemoteTaskMessage('two')
  assert.equal(typeof first.id, 'string')
  assert.ok(first.id.length > 0)
  assert.notEqual(first.id, second.id)
})

test('resume refuses changed history, cancellation during load and persistence failure', async () => {
  const { InProcessRunner } = await import('../lib/node/runner.js')
  const message = createRemoteTaskMessage('prior')
  const events = [{ type: 'user/message', data: message }]
  const checkpoint = { sessionId: 'session-remote-test', messageId: message.id, length: 1 }
  const session = { header: { cwd: '/work' }, firstLiveSeq: 2, ownEvents: () => events.slice() }
  let submitted = 0, disposed = 0, duringLoad
  const agent = {
    id: checkpoint.sessionId, session,
    followup(data) { submitted++; events.push({ type: 'user/message', data }) },
    async whenIdle() {},
  }
  const services = { sessionPersistence: {}, sessions: {}, agentLoop: {
    async resume() {
      duringLoad?.()
      return { agent, async dispose() { disposed++; if (submitted) throw new Error('write failed') } }
    },
  } }
  const runner = new InProcessRunner({ ctx: { get: name => services[name] } })
  const run = () => runner.run({ taskId: 'child', goal: 'new', cwd: '/work', checkpoint })
  assert.equal((await run()).ok, false)
  session.firstLiveSeq = 1
  duringLoad = () => runner.cancel('child')
  assert.equal((await run()).aborted, true)
  assert.equal(submitted, 0)
  duringLoad = undefined
  const failed = await run()
  assert.equal(failed.ok, false)
  assert.equal(failed.checkpoint, undefined)
  assert.equal(disposed, 3)
  assert.equal(submitted, 1)
})


test('InProcessRunner uses the current DSH ctx.agents registry API', async () => {
  const { InProcessRunner } = await import('../lib/node/runner.js')
  const prior = createRemoteTaskMessage('prior')
  const events = [{ type: 'user/message', data: prior }]
  const session = { header: { cwd: '/work' }, firstLiveSeq: 0, ownEvents: () => events.slice() }
  let createOptions
  let resumeOptions
  let disposed = 0
  const agent = {
    id: 'session-registry',
    session,
    followup(message) { events.push({ type: 'user/message', data: message }) },
    async whenIdle() {},
  }
  const handle = { agent, async dispose() { disposed += 1 } }
  const services = {
    agents: {
      async create(options) { createOptions = options; agent.id = options.sessionId; session.firstLiveSeq = 0; return handle },
      async resume(options) { resumeOptions = options; session.firstLiveSeq = events.length; return handle },
    },
    agentLoop: {},
    sessions: {},
    sessionData: {},
    sessionPersistence: {},
  }
  const ctx = { get: (name) => services[name], on: () => () => {} }
  const runner = new InProcessRunner({ ctx, nodeId: 'worker' })

  assert.equal(runner.available, true)
  assert.equal(runner.supportsResume, true)
  const freshOnlyServices = { ...services, sessionPersistence: undefined }
  const freshOnly = new InProcessRunner({ ctx: { get: (name) => freshOnlyServices[name] }, nodeId: 'worker' })
  assert.equal(freshOnly.available, true, 'fresh registry creation does not require persistence')
  assert.equal(freshOnly.supportsResume, false, 'continuation requires persistence')
  const first = await runner.run({ taskId: 'first', goal: 'first turn', cwd: '/work', model: { provider: 'deepseek', model: 'deepseek-chat' } })
  assert.equal(first.ok, true)
  assert.equal(createOptions.sessionId, first.sessionId)
  assert.equal(createOptions.meta.cwd, '/work')
  assert.ok(first.checkpoint)

  const second = await runner.run({
    taskId: 'second', goal: 'continue', cwd: '/work', model: { provider: 'deepseek', model: 'deepseek-chat' },
    checkpoint: first.checkpoint,
  })
  assert.equal(second.ok, true)
  assert.equal(resumeOptions.resumeSessionId, first.sessionId)
  assert.equal(resumeOptions.signal instanceof AbortSignal, true)
  assert.ok(second.checkpoint)
  assert.equal(disposed, 2)
})
