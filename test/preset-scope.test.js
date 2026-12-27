import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../lib/hub/index.js'
import { apply as applyPreset } from '../lib/hub/preset.js'
import { registerHubRuntime } from '../lib/hub/runtime-registry.js'

function makeScopedContext(root) {
  const definitions = new Map()
  const sections = new Map()
  const ctx = {
    [Symbol.for('cordis.root')]: root,
    effect(fn) { return fn() },
    tools: {
      register(definition) {
        definitions.set(definition.name, definition)
        return () => definitions.delete(definition.name)
      },
      guard() { return () => {} },
    },
    get(name) {
      if (name === 'systemPrompt') return {
        section(section) {
          sections.set(section.name, section)
          return () => sections.delete(section.name)
        },
      }
      return undefined
    },
  }
  return { ctx, definitions, sections }
}

test('remote tool scope defaults to global and accepts only the explicit preset mode', () => {
  assert.equal(normalizeConfig({}).agentToolScope, 'global')
  assert.equal(normalizeConfig({ agentToolScope: 'preset' }).agentToolScope, 'preset')
  assert.equal(normalizeConfig({ agentToolScope: 'typo' }).agentToolScope, 'global')
})

test('preset consumer registers remote tools and prompt in the selected scope, then disposes them', () => {
  const root = {}
  const runtime = {
    registry: {}, pulls: {},
    cfg: { defaults: {}, stateDir: 'C:/state', sessionGate: false, systemPrompt: true },
    log() {}, sessionGate: { required: false }, audit: { record() {} },
    systemPromptText: 'Remote colleagues are available in this preset.',
  }
  const removeRuntime = registerHubRuntime({ [Symbol.for('cordis.root')]: root }, runtime)
  const scoped = makeScopedContext(root)
  const dispose = applyPreset(scoped.ctx)

  assert.ok(scoped.definitions.has('remote_nodes'))
  assert.ok(scoped.definitions.has('remote_selfcheck'))
  assert.ok(scoped.definitions.has('remote_screenshot'))
  assert.equal(scoped.sections.get('remote-agent').text, runtime.systemPromptText)

  dispose()
  assert.equal(scoped.definitions.size, 0)
  assert.equal(scoped.sections.size, 0)
  removeRuntime()
})

test('preset consumer refuses to mount without an active Host runtime', () => {
  assert.throws(() => applyPreset(makeScopedContext({}).ctx), /require the Host dsh-remote-agent plugin/)
})
