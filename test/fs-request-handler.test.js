import test from 'node:test'
import assert from 'node:assert/strict'
import { createFsRequestHandler } from '../lib/node/fs-request-handler.js'
import { NODE_TO_HUB } from '../lib/protocol.js'

function harness(overrides = {}) {
  const replies = []
  const logger = { debug() {}, warn() {} }
  const handler = createFsRequestHandler({
    fsService: {},
    processService: {},
    selfCheck: { check: async () => ({ verdict: 'ready', checks: [{ id: 'roots', status: 'pass' }], blockingFailures: [] }) },
    fileTransfer: {},
    desktop: {
      async capture() {
        return { id: 'shot-1', width: 2, height: 1, bytes: 4, sha256: 'abc123', format: 'png' }
      },
      release(id) { return id === 'shot-1' },
    },
    readDesktopChunk: async (_desktop, input) => ({ id: input.id, offset: input.offset, base64: 'UE5H', eof: true }),
    send: (type, payload) => replies.push({ type, payload }),
    logger,
    nodeId: 'worker-1',
    ...overrides,
  })
  return { handler, replies }
}

test('async selfcheck result is resolved before fs/res is sent', async () => {
  const { handler, replies } = harness()
  await handler({ id: 'req-selfcheck' }, { op: 'selfcheck', purpose: 'agent' })
  assert.deepEqual(replies, [{
    type: NODE_TO_HUB.FS_RES,
    payload: {
      replyTo: 'req-selfcheck',
      ok: true,
      result: { verdict: 'ready', checks: [{ id: 'roots', status: 'pass' }], blockingFailures: [] },
    },
  }])
})

test('async desktop capture returns metadata, not an empty serialized Promise', async () => {
  const { handler, replies } = harness()
  await handler({ id: 'req-shot' }, { op: 'desktopCapture' })
  assert.deepEqual(replies[0], {
    type: NODE_TO_HUB.FS_RES,
    payload: {
      replyTo: 'req-shot',
      ok: true,
      result: { id: 'shot-1', width: 2, height: 1, bytes: 4, sha256: 'abc123', format: 'png' },
    },
  })
})

test('async advanced-op rejection becomes a structured fs/res error', async () => {
  const { handler, replies } = harness({
    selfCheck: { check: async () => { throw Object.assign(new Error('probe failed'), { code: 'selfcheck-failed' }) } },
  })
  await handler({ id: 'req-fail' }, { op: 'selfcheck' })
  assert.equal(replies.length, 1)
  assert.equal(replies[0].payload.ok, false)
  assert.equal(replies[0].payload.replyTo, 'req-fail')
  assert.equal(replies[0].payload.code, 'selfcheck-failed')
  assert.equal(replies[0].payload.message, 'probe failed')
})
