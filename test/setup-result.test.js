import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function SetupView(')
const end = source.indexOf('    function Panel()', start)
assert.ok(start > 0 && end > start)

function setupView(result, fetchImpl = async () => ({ ok: true, json: async () => result })) {
  const states = []
  let index = 0
  const React = {
    useState(initial) {
      const slot = index++
      if (!(slot in states)) states[slot] = initial
      return [states[slot], (value) => { states[slot] = typeof value === 'function' ? value(states[slot]) : value }]
    },
  }
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })
  const renderView = vm.runInNewContext(`(${source.slice(start, end)})`, {
    React, h, StyleTag() {}, fetch: fetchImpl, SETUP_APPLY_PATH: '/api/remote-agent/setup/apply',
  })
  const props = { setup: { current: { role: 'worker', roots: ['D:/test'], hubUrl: 'ws://example.test/node', transportMode: 'direct' } } }
  renderView(props)
  states[5] = result
  return () => { index = 0; return renderView(props) }
}
function nodes(node) {
  if (!node || typeof node !== 'object') return []
  return [node, ...(node.children || []).flatMap(nodes)]
}
function text(node) {
  if (node === null || node === undefined || node === false) return ''
  return typeof node === 'object' ? (node.children || []).map(text).join(' ') : String(node)
}

test('setup result displays live worker role after same-role update', () => {
  const view = setupView({ role: 'worker', applied: true, restartRequired: false, note: '配置已即时更新，无需重启 DSH。' })()
  assert.match(text(view), /当前：worker/)
  assert.doesNotMatch(text(view), /未配置|必须|配置只在启动时读取/)
  assert.ok(nodes(view).some((node) => node.props.className === 'dra-ok' && /配置已即时更新/.test(text(node))))
})

test('saved config waiting for tasks is shown as pending and can be retried', async () => {
  let submitted
  const render = setupView({ role: 'worker', applied: false, restartRequired: false, retryable: true, note: '任务未结束，请稍后重试。' }, async (_url, request) => {
    submitted = JSON.parse(request.body)
    return { ok: true, json: async () => ({ role: 'worker', applied: true, restartRequired: false, note: '配置已即时更新' }) }
  })
  const view = render()
  assert.match(text(view), /已保存：worker（尚未应用）/)
  assert.doesNotMatch(text(view), /必须|当前：worker/)
  assert.ok(nodes(view).some((node) => node.props.className === 'dra-warn' && /任务未结束/.test(text(node))))
  const retry = nodes(view).find((node) => node.type === 'button' && text(node) === '重试应用')
  assert.ok(retry)
  retry.props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(submitted.role, 'worker')
  assert.equal(submitted.hubUrl, 'ws://example.test/node')
  assert.match(text(render()), /当前：worker/)
})

test('genuine restart requirement retains recovery guidance', () => {
  const view = setupView({ role: 'hub', applied: false, restartRequired: true, note: '缺少 tools 服务，需要重启 DSH。' })()
  assert.match(text(view), /缺少 tools 服务/)
  assert.match(text(view), /必须/)
  assert.match(text(view), /运行中的配置尚未切换/)
  assert.match(text(view), /上方已列出本次未能即时应用的原因/)
  assert.doesNotMatch(text(view), /配置只在启动时读取/)
})

test('retry errors remain visible on the saved result screen', async () => {
  const render = setupView({ role: 'worker', applied: false, restartRequired: false, retryable: true }, async () => { throw new Error('network disconnected') })
  nodes(render()).find((node) => node.type === 'button' && text(node) === '重试应用').props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(text(render()), /network disconnected/)
})
import { encodePairCode } from '../lib/pairing.js'

function pairingForm(fetchImpl) {
  const states = []
  let index = 0
  const React = {
    useState(initial) {
      const slot = index++
      if (!(slot in states)) states[slot] = initial
      return [states[slot], (next) => { states[slot] = typeof next === 'function' ? next(states[slot]) : next }]
    },
  }
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() })
  const component = vm.runInNewContext(`(${source.slice(start, end)})`, {
    React, h, StyleTag() {}, fetch: fetchImpl,
    SETUP_APPLY_PATH: '/api/remote-agent/setup/apply',
    window: { atob: (value) => Buffer.from(value, 'base64').toString('binary') },
  })
  const props = { setup: { current: { role: 'worker', roots: ['D:/test'], transportMode: 'relay' } } }
  const render = () => { index = 0; return component(props) }
  render()
  states[0] = 'worker'
  return render
}

for (const wrapped of [false, true]) {
  test(`pairing form forwards the complete credential-bearing code (${wrapped ? 'YAML line' : 'raw code'})`, async () => {
    let submitted
    const render = pairingForm(async (_url, request) => {
      submitted = JSON.parse(request.body)
      return { ok: true, json: async () => ({ role: 'worker', applied: true, restartRequired: false }) }
    })
    const pair = encodePairCode({ hubUrl: 'ws://100.64.0.2:19387/api/remote-agent/node', token: 'nt_test_only', hubFingerprint: 'hubfp1-' + 'a'.repeat(22) })
    const value = wrapped ? `pair: '${pair}'` : pair
    const input = nodes(render()).find((node) => node.type === 'input' && String(node.props.placeholder).startsWith('dshra1://'))
    assert.ok(input)
    input.props.onChange({ target: { value } })
    const view = render()
    assert.match(text(view), /已从配对码解析出连接信息/)
    const save = nodes(view).find((node) => node.type === 'button' && text(node) === '确认，写入配置')
    assert.ok(save)
    save.props.onClick()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(submitted.pair, value)
    assert.equal(submitted.transportMode, 'direct')
    assert.equal(submitted.hubUrl, 'ws://100.64.0.2:19387/api/remote-agent/node')
    assert.equal(submitted.token, undefined)
  })
}
