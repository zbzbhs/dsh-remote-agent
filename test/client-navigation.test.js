import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import test from 'node:test'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function mountPanel(options = {}) {
  let definition
  const window = { location: { port: '19387', protocol: 'http:' }, __ModuleLoader__: { load(value) { definition = value } } }
  const fetchImpl = options.fetch || (() => Promise.resolve({ ok: true, json: async () => ({}) }))
  vm.runInNewContext(source, { window, fetch: fetchImpl })
  assert.equal(definition?.id, 'dsh-remote-agent')

  let cursor = 0
  const cells = []
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
    useState(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = index === 0
        ? (options.initialState || { loading: false, error: '', nodes: [], tasks: [], counts: { online: 0, nodes: 0 }, caps: {}, connection: null, mode: 'hub' })
        : initial
      return [cells[index], (next) => { cells[index] = typeof next === 'function' ? next(cells[index]) : next }]
    },
    useEffect() { cursor++ },
    useRef(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { current: initial }
      return cells[index]
    },
  }
  const plugin = definition.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected client dependency: ${id}`)
  })
  let Panel
  plugin.apply({
    slots: {
      inject(_name, apply) { apply() },
      register(spec, component) {
        if (spec.name === 'main' && spec.key === 'dsh-remote-agent') Panel = component
        return () => {}
      },
    },
    get() { return null },
  })
  assert.equal(typeof Panel, 'function')
  const render = () => { cursor = 0; return Panel() }
  return { render }
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  if (!node || typeof node !== 'object') return
  visit(node)
  walk(node.children, visit)
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return textOf(node.children)
}

test('the mounted panel switches navigation routes and renders only the selected page', () => {
  const panel = mountPanel()
  let tree = panel.render()
  let nav
  walk(tree, (node) => { if (node.type === 'nav' && node.props.className === 'dra-nav') nav = node })
  assert.ok(nav, 'primary navigation should be present')
  assert.match(textOf(tree), /连接你的第一位远程同事/)
  assert.match(textOf(tree), /不必打开此面板.*\/remote-task.*\/remote-status/, 'direct chat dispatch and status commands should be discoverable on the overview')
  const bodyOf = (value) => {
    let body
    walk(value, (node) => { if (node.type === 'div' && node.props.className === 'dra-body') body = node })
    return body
  }
  assert.equal(bodyOf(tree)?.props.key, 'page-overview')
  assert.match(source, /\.dra-nav-btn:focus-visible/, 'keyboard focus must remain visible on the new navigation')

  for (const [label, pageId, pageText] of [
    ['派单', 'dispatch', '派发任务'],
    ['任务', 'tasks', '任务'],
    ['节点', 'nodes', '节点'],
    ['副机接入', 'pairing', '副机接入'],
    ['设置', 'settings', '主机设置（当前生效值）'],
    ['概览', 'overview', '连接你的第一位远程同事'],
  ]) {
    let target
    walk(nav, (node) => {
      if (node.type === 'button' && textOf(node) === label) target = node
    })
    assert.ok(target, `navigation button ${label} exists`)
    target.props.onClick()
    tree = panel.render()
    assert.match(textOf(tree), new RegExp(pageText), `${label} should open its own page`)
    assert.equal(bodyOf(tree)?.props.key, `page-${pageId}`, 'route changes should reset the content scroll position')
    let active
    walk(tree, (node) => {
      if (node.type === 'button' && node.props['aria-current'] === 'page') active = textOf(node)
    })
    assert.equal(active, label, 'the visible route should match the accessible active state')
  }
})


test('successful dispatch opens task tracking and clears stale task filters', async () => {
  const panel = mountPanel({
    initialState: {
      loading: false, error: '',
      nodes: [{ nodeId: 'worker-1', online: true, os: 'win32', taskCount: 0, caps: [] }],
      tasks: [], counts: { online: 1, nodes: 1 }, caps: {}, connection: null, mode: 'hub',
    },
    fetch: async (url) => ({
      ok: true,
      json: async () => url.endsWith('/dispatch') ? { taskId: 'task-created' } : {},
    }),
  })
  let tree = panel.render()
  let tasksTab
  walk(tree, (node) => { if (node.type === 'button' && textOf(node) === '任务') tasksTab = node })
  tasksTab.props.onClick()
  tree = panel.render()
  let finishedFilter, search
  walk(tree, (node) => {
    if (node.type === 'button' && textOf(node) === '已结束') finishedFilter = node
    if (node.type === 'input' && node.props.type === 'search') search = node
  })
  finishedFilter.props.onClick()
  search.props.onChange({ target: { value: 'a task that will not match' } })
  tree = panel.render()

  let dispatchTab
  walk(tree, (node) => { if (node.type === 'button' && textOf(node) === '派单') dispatchTab = node })
  dispatchTab.props.onClick()
  tree = panel.render()

  let goal
  walk(tree, (node) => { if (node.type === 'textarea' && node.props.className === 'dra-ta') goal = node })
  assert.ok(goal)
  goal.props.onChange({ target: { value: '检查构建并报告结果' } })
  tree = panel.render()
  let submit
  walk(tree, (node) => { if (node.type === 'button' && textOf(node) === '派发') submit = node })
  assert.ok(submit)
  submit.props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  tree = panel.render()
  assert.match(textOf(tree), /已派发：task-created/)
  let active
  walk(tree, (node) => {
    if (node.type === 'button' && node.props['aria-current'] === 'page') active = textOf(node)
  })
  assert.equal(active, '任务')
  let allFilter, searchAfterDispatch
  walk(tree, (node) => {
    if (node.type === 'button' && textOf(node) === '全部') allFilter = node
    if (node.type === 'input' && node.props.type === 'search') searchAfterDispatch = node
  })
  assert.equal(allFilter?.props['aria-pressed'], true, 'new tasks must not be hidden by the previous filter')
  assert.equal(searchAfterDispatch?.props.value, '', 'new tasks must not be hidden by stale search text')
  assert.equal(tree.children.find((node) => node?.props?.className === 'dra-body')?.props.key, 'page-tasks')
})


test('overview task shortcuts open the matching detailed task and reveal filtered tasks', () => {
  const panel = mountPanel({
    initialState: {
      loading: false, error: '',
      nodes: [{ nodeId: 'worker-1', online: true, os: 'win32', taskCount: 1, caps: [] }],
      tasks: [{ taskId: 'task-recent', goal: '检查最近一次构建', nodeId: 'worker-1', status: 'running', startedAt: 10 }],
      counts: { online: 1, nodes: 1 }, caps: {}, connection: null, mode: 'hub',
    },
  })
  let tree = panel.render()
  let shortcut
  walk(tree, (node) => {
    if (node.type === 'button' && node.props.className === 'dra-overview-task') shortcut = node
  })
  assert.ok(shortcut, 'overview should expose a recent task shortcut')
  shortcut.props.onClick()
  tree = panel.render()
  let active
  let selectedRow
  walk(tree, (node) => {
    if (node.type === 'button' && node.props['aria-current'] === 'page') active = textOf(node)
    if (node.props.role === 'button' && node.props['aria-pressed'] === true) selectedRow = node
  })
  assert.equal(active, '任务')
  assert.match(textOf(selectedRow), /检查最近一次构建/)
})


test('offline configured nodes lead to pairing, not a disabled dispatch form', () => {
  const panel = mountPanel({
    initialState: {
      loading: false, error: '',
      nodes: [{ nodeId: 'worker-offline', online: false, os: 'win32', taskCount: 0, caps: [] }],
      tasks: [], counts: { online: 0, nodes: 1 }, caps: {}, connection: null, mode: 'hub',
    },
  })
  const tree = panel.render()
  assert.match(textOf(tree), /副机暂时离线/)
  let primary
  walk(tree, (node) => {
    if (node.type === 'button' && node.props.className === 'dra-btn dra-primary') primary = node
  })
  assert.equal(textOf(primary), '接入副机')
  primary.props.onClick()
  const updated = panel.render()
  let active
  walk(updated, (node) => {
    if (node.type === 'button' && node.props['aria-current'] === 'page') active = textOf(node)
  })
  assert.equal(active, '副机接入')
})


test('worker connection settings load the effective role and preserve existing roots', async () => {
  const setup = { configured: true, current: { role: 'worker', roots: ['D:/work'], hubUrl: 'ws://hub.test/node', transportMode: 'direct' } }
  const requested = []
  const panel = mountPanel({
    initialState: { loading: false, error: '', mode: 'worker', nodes: [], tasks: [], worker: { online: true, tasks: {}, roots: ['D:/work'] } },
    fetch: async (url) => { requested.push(url); return { ok: true, json: async () => setup } },
  })
  let settings
  walk(panel.render(), (node) => { if (node.type === 'button' && textOf(node) === '连接与角色') settings = node })
  assert.ok(settings)
  settings.props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  const form = panel.render()
  assert.ok(requested.some((url) => url.endsWith('/setup/state')))
  assert.equal(form.type.name, 'SetupView')
  assert.equal(form.props.setup, setup)
  assert.equal(form.props.switching, true)
  form.props.onCancel()
  assert.match(textOf(panel.render()), /已连上主机/)
})

test('worker settings fetch failure keeps the current panel and shows an error', async () => {
  const panel = mountPanel({
    initialState: { loading: false, error: '', mode: 'worker', nodes: [], tasks: [], worker: { online: true, tasks: {} } },
    fetch: async () => { throw new Error('offline') },
  })
  let settings
  walk(panel.render(), (node) => { if (node.type === 'button' && textOf(node) === '连接与角色') settings = node })
  settings.props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(textOf(panel.render()), /读取连接设置失败.*offline/)
  assert.match(textOf(panel.render()), /已连上主机/)
})
