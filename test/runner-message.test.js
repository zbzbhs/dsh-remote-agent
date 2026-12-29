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
