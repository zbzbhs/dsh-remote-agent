import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { mobileSnapshot, mobileToolCard, mobileView, registerMobilePanel } from '../lib/mobile.js'

test('dsh-go mobile entry labels fit compact controls and the panel is reachable from plugin details', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const { contributes } = manifest.dshGo
  const dispatch = contributes['composer.tools'].find((item) => item.id === 'remote-dispatch')
  assert.ok(dispatch, 'the chat composer should expose a remote agents entry')
  assert.deepEqual(dispatch.label, { zh: '远程同事', en: 'Agents' })
  for (const [locale, text] of Object.entries(dispatch.label)) {
    assert.ok(Array.from(text).length <= 8, `${locale} composer label must fit dsh-go's 8-character limit`)
  }
  const panel = contributes.panels.find((item) => item.id === 'remote-agents')
  assert.ok(panel.placement.includes('plugin'), 'the remote overview should be discoverable on the plugin details page')
  for (const fallback of ['session.tab', 'features', 'chat.panel']) {
    assert.ok(panel.placement.includes(fallback), `keep the existing ${fallback} entry for older app versions`)
  }
})

test('mobileSnapshot：只读、截断、待审批置顶，并且绝不泄漏任务正文和路径', () => {
  const tasks = [
    { taskId: 'old-done', nodeId: 'worker-1', status: 'completed', mode: 'agent', goal: 'secret goal with D:\\private\\file.txt', updatedAt: 1, logTail: ['private token'] },
    { taskId: 'running', nodeId: 'worker-1', status: 'running', mode: 'agent', updatedAt: 4 },
    { taskId: 'approval', nodeId: 'worker-2', status: 'pending_approval', mode: 'exec', goal: 'dangerous command', updatedAt: 2 },
    { taskId: 'interrupted', nodeId: 'offline', status: 'interrupted', mode: 'agent', updatedAt: 100 },
    ...Array.from({ length: 22 }, (_, i) => ({ taskId: `finished-${i}`, nodeId: 'worker-1', status: 'completed', updatedAt: i + 10 })),
  ]
  const nodes = Array.from({ length: 14 }, (_, i) => ({ nodeId: `node-${i}`, online: i < 2, roots: ['D:\\private'] }))
  const registry = {
    list: () => Object.freeze(nodes.slice()),
    listTasks: () => Object.freeze(tasks.slice()),
  }
  const result = mobileSnapshot({ registry }, 'zh-CN')
  assert.equal(result.online, 2)
  assert.equal(result.active, 1)
  assert.equal(result.approval, 1)
  assert.equal(result.nodes.length, 12)
  assert.equal(result.tasks.length, 20)
  assert.match(result.note, /12\/14/)
  assert.match(result.note, /20\/26/)
  assert.equal(result.tasks[0].title, 'approval')
  assert.equal(result.tasks[1].title, 'running')
  assert.match(result.tasks.find((x) => x.title === 'interrupted').trailing, /已中断/)
  const payload = JSON.stringify(result)
  assert.ok(!payload.includes('secret goal'))
  assert.ok(!payload.includes('D:\\private'))
  assert.ok(!payload.includes('private token'))
})

test('mobileSnapshot：显示有界任务进度，仅在派单显式开启时显示对话片段', () => {
  const registry = {
    list: () => [{ nodeId: 'desk', online: true }],
    listTasks: () => [
      { taskId: 'private-task', nodeId: 'desk', status: 'running', progressTail: [
        { phase: 'tool', detail: 'hidden-tool-name' },
        { phase: 'testing', detail: '正在跑回归测试' },
        { phase: 'assistant', detail: 'private answer from the worker' },
      ] },
      { taskId: 'captured-task', nodeId: 'desk', status: 'running', captureConversation: true, progressTail: [
        { phase: 'assistant', detail: '这是显式开启后回传的回答' },
        { phase: 'tool', detail: 'read_file' },
      ] },
    ],
  }
  const result = mobileSnapshot({ registry }, 'zh-CN')
  const privateTask = result.tasks.find((item) => item.title === 'private-task')
  const capturedTask = result.tasks.find((item) => item.title === 'captured-task')
  assert.match(privateTask.subtitle, /进度: testing · 正在跑回归测试/)
  assert.ok(!privateTask.subtitle.includes('private answer'))
  assert.ok(!privateTask.subtitle.includes('hidden-tool-name'))
  assert.match(capturedTask.subtitle, /副机 Agent: 这是显式开启后回传的回答/)
  assert.match(capturedTask.subtitle, /工具: read_file/)
  assert.ok(capturedTask.subtitle.length <= 320)
})

test('mobileSnapshot：worker / 未配置 / 英文回退状态有明确信息', () => {
  const worker = mobileSnapshot({ worker: { nodeId: 'desk', online: true, running: 2, queued: 3 } }, 'en-US')
  assert.equal(worker.online, 1)
  assert.equal(worker.active, 5)
  assert.match(worker.note, /Worker/)
  assert.equal(worker.nodes[0].trailing, 'Online')
  assert.match(mobileSnapshot({ worker: { ready: false, running: 0, queued: 0 } }, 'en-US').note, /did not initialize/)
  assert.equal(mobileSnapshot({ unconfigured: true }, 'zh-CN').online, '—')
  assert.match(mobileSnapshot({ unconfigured: true }, 'zh-CN').note, /选择角色/)
})

test('native view uses bounded JSON bindings only', () => {
  const view = mobileView()
  assert.equal(view.type, 'stack')
  assert.equal(view.children.length, 6)
  assert.equal(view.children.filter((x) => x.type === 'list').length, 2)
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 8192)
})

test('mobileToolCard：只对低风险结果类型生成有界、无路径卡片', () => {
  for (const name of ['remote_nodes', 'remote_task', 'remote_status', 'remote_handoff']) {
    const card = mobileToolCard(name)({}, { taskId: 'task-1', nodeId: 'node-1', status: 'uncertain', nodes: [], available: false })
    assert.equal(card['dsh-go/view'].type, 'stack')
    assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 8192)
    assert.ok(!JSON.stringify(card).includes('D:\\'))
  }
  assert.equal(mobileToolCard('remote_pull'), undefined)
})

test('optional dshGo injection never blocks the plugin and cleans feeds on unload', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const events = []
  let panelDef
  const child = { dshGo: { panel(id, def) {
    events.push(['register', id])
    panelDef = def
    return () => events.push(['unregister', id])
  } } }
  let childCleanup
  const ctx = { inject(names, callback) {
    assert.deepEqual(names, ['dshGo'])
    childCleanup = callback(child)
    return () => childCleanup?.()
  } }
  const dispose = registerMobilePanel(ctx, () => ({ worker: { nodeId: 'n', online: true, running: 1, queued: 2 } }))
  assert.deepEqual(events[0], ['register', 'remote-agents'])
  const emitted = []
  const stop = panelDef.data({}, (data) => emitted.push(data), { locale: 'zh-CN' })
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].active, 3)
  t.mock.timers.tick(4000)
  assert.equal(emitted.length, 2)
  stop()
  t.mock.timers.tick(4000)
  assert.equal(emitted.length, 2)
  dispose()
  dispose()
  assert.equal(events.filter((x) => x[0] === 'unregister').length, 1)
})

test('late optional bridge activation after unload does not register', () => {
  let callback
  const ctx = { inject(_names, fn) { callback = fn; return { dispose() {} } } }
  let registered = 0
  const dispose = registerMobilePanel(ctx, () => ({}))
  dispose()
  callback({ dshGo: { panel() { registered += 1; return () => {} } } })
  assert.equal(registered, 0)
})

