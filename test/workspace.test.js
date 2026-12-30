import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { registerRemoteWorkspace } from '../lib/workspace.js'

function tempDir(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-remote-workspace-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('workspace registry gets one existing plugin-owned absolute workspace', async (t) => {
  const root = tempDir(t)
  const calls = []
  const logs = []
  const context = { get(name, strict) {
    assert.equal(name, 'workspaceRegistry')
    assert.equal(strict, false)
    return { async create(directory, title) { calls.push({ directory, title }); return { id: 'workspace-1' } } }
  } }
  const result = registerRemoteWorkspace(context, { stateDir: root }, (...args) => logs.push(args))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(result.available, true)
  assert.equal(path.isAbsolute(result.directory), true)
  assert.equal(fs.statSync(result.directory).isDirectory(), true)
  assert.deepEqual(calls, [{ directory: result.directory, title: '远程同事' }])
  assert.equal(logs.some((entry) => entry[1] === 'remote-agent DSH workspace ready'), true)
})

test('workspace registration is optional and does not block unsupported hosts', () => {
  const result = registerRemoteWorkspace({ get: () => undefined }, { stateDir: path.join(os.tmpdir(), 'unused-workspace') })
  assert.deepEqual(result, { available: false })
})

test('workspace failures are reported without failing plugin setup', () => {
  const logs = []
  const context = { get: () => ({ create() { throw new Error('workspace unavailable') } }) }
  const result = registerRemoteWorkspace(context, { stateDir: path.join(os.tmpdir(), 'dsh-remote-workspace-fail') }, (...args) => logs.push(args))
  assert.match(result.error, /workspace unavailable/)
  assert.equal(logs.length, 1)
})
