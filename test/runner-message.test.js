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
