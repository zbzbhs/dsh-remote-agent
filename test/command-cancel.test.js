import assert from 'node:assert/strict'
import fs from 'node:fs'
import process from 'node:process'
import test from 'node:test'
import { PLATFORM, runCommand } from '../lib/node/exec.js'

test('an already cancelled command does not prepare a script or start a process', async (t) => {
  const controller = new AbortController()
  controller.abort()
  t.mock.method(fs, 'mkdtempSync', () => { throw new Error('cancelled command prepared a script') })
  const result = await runCommand('unused', { platform: PLATFORM.WINDOWS, signal: controller.signal })
  assert.equal(result.ok, false)
  assert.equal(result.aborted, true)
  assert.equal(result.timedOut, false)
  assert.equal(result.exitCode, null)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
})

test('POSIX cancellation reaps descendants when the first kill only reaches the shell', {
  skip: process.platform === 'win32' ? 'requires native POSIX process groups' : false,
  timeout: 10000,
}, async (t) => {
  const kill = process.kill.bind(process)
  const controller = new AbortController()
  const groups = []
  let deadline
  let pending
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0 && signal === 'SIGKILL') {
      groups.push(pid)
      // Reproduce a descendant surviving the shell's first termination.
      if (groups.length === 1) return kill(-pid, signal)
    }
    return kill(pid, signal)
  })
  try {
    pending = runCommand('sleep 60 & printf "READY\\n"; wait', {
      platform: PLATFORM.POSIX,
      signal: controller.signal,
      onData: (chunk) => { if (chunk.includes('READY')) controller.abort() },
    })
    const result = await Promise.race([
      pending,
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('cancelled descendants still hold command output open')), 5000) }),
    ])
    assert.equal(result.aborted, true)
    assert.equal(result.ok, false)
    assert.equal(result.timedOut, false)
    assert.ok(groups.length >= 2 && groups.length <= 4, 'the original group needs bounded cleanup retries')
    assert.ok(groups.every((pid) => pid === groups[0]), 'retries must target only the original command group')
  } finally {
    clearTimeout(deadline)
    controller.abort()
    if (groups.length) {
      try { kill(groups[0], 'SIGKILL') } catch { /* command group has exited */ }
    }
    await pending
  }
})
