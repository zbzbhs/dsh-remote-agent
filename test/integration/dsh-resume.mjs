/**
 * Optional real DSH AgentLoop integration test (#2). Run in a clean checkout against either supported release line:
 * npm install --no-save --ignore-scripts @deepseek-ai/dsh-agent-loop-testkit@0.3.0-rc.5 @deepseek-ai/dsh-session-persistence-jsonl@0.3.0-rc.5
 * npm install --no-save --ignore-scripts @deepseek-ai/dsh-agent-loop-testkit@0.4.0-rc.1 @deepseek-ai/dsh-session-persistence-jsonl@0.4.0-rc.1
 * node --test test/integration/dsh-resume.mjs
 * Only the provider is simulated. No credentials or network calls required.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { InProcessRunner } from '../../lib/node/runner.js'

test('DSH JSONL: restore only on request and return only this turn', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-real-resume-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const requests = []
  const events = []
  class OfflineAdapter extends LlmAdapter {
    async *stream(options) {
      requests.push(JSON.stringify(options.messages))
      const text = `reply-${requests.length}`
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: 'stop' }
    }
  }
  async function turn(n, checkpoint) {
    const ctx = new Context()
    try {
      await ctx.plugin(jsonl, { root: join(cwd, 'sessions') })
      await mountAgentLoopTestDependencies(ctx)
      await mountAgentLoopTestHarness(ctx)
      ctx.get('llm').registerAdapter(['offline'], new OfflineAdapter())
      const runner = new InProcessRunner({ ctx, nodeId: 'test' })
      const result = await runner.run({ taskId: `t-${n}`, goal: `question-${n}`, cwd,
        model: { provider: 'offline', model: 'test' }, timeoutMs: 5000, checkpoint,
        onEvent: (event) => events.push(event),
      })
      assert.ok(result.ok, result.stderr)
      assert.equal(result.final, `reply-${n}`)
      assert.ok(result.checkpoint)
      return result.checkpoint
    } finally {
      await ctx.fiber.dispose()
    }
  }
  const first = await turn(1)
  assert.ok(events.some((event) => event.kind === 'assistant' && event.text === 'reply-1'),
    'live assistant events must reach the remote task progress callback')
  const second = await turn(2, first)
  assert.equal(second.sessionId, first.sessionId)
  assert.match(requests[1], /question-1/)
  assert.match(requests[1], /reply-1/)
  const fresh = await turn(3)
  assert.notEqual(fresh.sessionId, first.sessionId)
  assert.doesNotMatch(requests[2], /question-[12]|reply-[12]/)
})
