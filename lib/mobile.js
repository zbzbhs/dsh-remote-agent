/** Optional dsh-go surfaces. Never send registry objects, goals, commands, paths or logs. */
const PANEL_ID = 'remote-agents'
const LABELS = new Map([
  ['queued', ['排队中', 'Queued']], ['pending_approval', ['待审批', 'Awaiting approval']],
  ['running', ['运行中', 'Running']], ['completed', ['已完成', 'Completed']],
  ['failed', ['失败', 'Failed']], ['aborted', ['已取消', 'Cancelled']],
  ['interrupted', ['已中断', 'Interrupted']], ['rejected', ['已拒绝', 'Rejected']],
  ['uncertain', ['结果待核实', 'Unconfirmed']],
])
const short = (v) => typeof v === 'string' ? v.slice(0, 64).replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : ''
const isEnglish = (locale) => /^en(?:[-_]|$)/i.test(locale || '')
const label = (status, en) => LABELS.get(status)?.[en ? 1 : 0] ?? (en ? 'Unknown' : '未知')
const active = (t) => t.status === 'running' || t.status === 'queued'
const priority = (t) => t.status === 'pending_approval' ? 0 : active(t) ? 1 : 2
const timestamp = (t) => Number.isFinite(t.updatedAt) ? t.updatedAt : Number.isFinite(t.createdAt) ? t.createdAt : 0

function contextLabel(t, en) {
  if (t.continueFrom) return (en ? 'Continues ' : '续聊自 ') + short(t.continueFrom)
  if (t.mode === 'agent') return en ? 'New session' : '新会话'
  if (t.mode === 'exec') return en ? 'Command' : '命令任务'
  return ''
}

function nodeRow(n, en) {
  const online = n.online === true
  return { title: short(n.nodeId) || '—', icon: 'computer',
    trailing: online ? (en ? 'Online' : '在线') : (en ? 'Offline' : '离线'), tone: online ? 'good' : 'muted' }
}

// The same read-only panel is reachable from a chat and All features. Make
// host scope explicit; chat context is never read or used to select a task.
export function mobileSnapshot({ registry, worker, unconfigured }, locale) {
  const en = isEnglish(locale)
  const blank = { online: '—', active: '—', approval: '—', nodes: [], tasks: [] }
  const labels = en
    ? { online: 'Online', active: 'Running + queued', approval: 'Awaiting approval', nodes: 'Nodes', tasks: 'Recent tasks' }
    : { online: '在线节点', active: '运行与排队', approval: '待审批', nodes: '节点', tasks: '近期任务' }
  const base = { ...blank, title: en ? 'Remote agents' : '远程同事', labels }
  if (!registry && worker?.ready === false) return {
    ...base, online: 0, active: 0, approval: 0,
    note: en ? 'Worker did not initialize. Check DSH logs and worker state storage.'
      : '副机初始化失败。请检查 DSH 日志和副机状态目录。',
  }
  if (!registry && worker) return {
    ...base, online: worker.online ? 1 : 0, active: worker.running + worker.queued, approval: 0,
    nodes: [nodeRow(worker, en)],
    note: en ? `Worker · ${worker.running} running, ${worker.queued} queued. See the hub for tasks.`
      : `本机为副机 · 运行 ${worker.running}，排队 ${worker.queued}。请连接主机查看任务。`,
  }
  if (!registry) return {
    ...base, note: unconfigured ? (en ? 'Choose a role in the DSH web panel.' : '请先在 DSH 网页面板中选择角色。')
      : (en ? 'Overview unavailable. Check the DSH host.' : '暂时无法读取概览，请检查 DSH 主机。'),
  }
  const nodes = registry.list().filter(Boolean)
  const tasks = registry.listTasks().filter(Boolean)
  const online = new Set(nodes.filter((n) => n.online === true).map((n) => n.nodeId))
  const count = `${Math.min(nodes.length, 12)}/${nodes.length} ${en ? 'nodes' : '节点'} · ${Math.min(tasks.length, 20)}/${tasks.length} ${en ? 'tasks' : '任务'}`
  return {
    ...base, note: (en ? 'Host overview · read only · 4s · ' : '主机全局 · 只读 · 每 4 秒刷新 · ') + count,
    online: online.size, active: tasks.filter(active).length,
    approval: tasks.filter((t) => t.status === 'pending_approval').length,
    nodes: nodes.slice().sort((a, b) => Number(b.online === true) - Number(a.online === true)).slice(0, 12).map((n) => nodeRow(n, en)),
    tasks: tasks.slice().sort((a, b) => priority(a) - priority(b) || timestamp(b) - timestamp(a)).slice(0, 20).map((t) => {
      const offline = active(t) && !online.has(t.nodeId)
      const progress = Array.isArray(t.progressTail) ? t.progressTail : []
      const latest = progress.filter((item) => item?.phase !== 'assistant' && item?.phase !== 'tool').at(-1)
      const conversation = t.captureConversation === true
        ? progress.filter((item) => item?.phase === 'assistant' || item?.phase === 'tool').slice(-2)
        : []
      const details = [
        short(t.nodeId), contextLabel(t, en), offline ? (en ? 'Offline · last known' : '离线 · 上次状态') : '',
        latest
          ? `${en ? 'Progress' : '进度'}: ${short(latest.phase)}${short(latest.detail) ? ` · ${short(latest.detail)}` : ''}` : '',
        ...conversation.map((item) => `${item.phase === 'tool' ? (en ? 'Tool' : '工具') : (en ? 'Agent' : '副机 Agent')}: ${short(item.detail)}`),
      ].filter(Boolean).join(' · ')
      return {
        title: short(t.taskId) || '—', icon: 'job',
        subtitle: details.slice(0, 320),
        trailing: label(t.status, en),
        tone: offline || t.status === 'pending_approval' || t.status === 'uncertain' ? 'warn' : t.status === 'completed' ? 'good'
          : t.status === 'failed' ? 'bad' : active(t) ? 'info' : 'muted',
      }
    }),
  }
}

export function mobileView() {
  return { type: 'stack', title: { $: 'data.title' }, children: [
    { type: 'text', text: { $: 'data.note' }, tone: 'muted' },
    { type: 'row', children: [
      { type: 'metric', label: { $: 'data.labels.online' }, value: { $: 'data.online' } },
      { type: 'metric', label: { $: 'data.labels.active' }, value: { $: 'data.active' } },
      { type: 'metric', label: { $: 'data.labels.approval' }, value: { $: 'data.approval' } },
    ] },
    { type: 'text', text: { $: 'data.labels.nodes' } },
    { type: 'list', items: { $: 'data.nodes' } },
    { type: 'text', text: { $: 'data.labels.tasks' } },
    { type: 'list', items: { $: 'data.tasks' } },
  ] }
}

/** Poll only while subscribed. Both the bridge and the plugin may unload first. */
function attach(bridge, getState, report) {
  let detached = false
  const feeds = new Set()
  const unregister = bridge.panel(PANEL_ID, {
    view: mobileView,
    data(_scope, emit, caps) {
      if (detached) return () => {}
      const stop = () => { clearInterval(timer); feeds.delete(stop) }
      function push() {
        if (!feeds.has(stop)) return
        let data
        try { data = mobileSnapshot(getState(), caps?.locale) } catch {
          data = mobileSnapshot({}, caps?.locale)
        }
        try { emit(data) } catch { stop(); report() }
      }
      const timer = setInterval(push, 4000)
      timer.unref?.()
      feeds.add(stop)
      push()
      return stop
    },
  })
  return () => {
    if (detached) return
    detached = true
    for (const stop of feeds) stop()
    if (typeof unregister === 'function') unregister()
  }
}

export function registerMobilePanel(ctx, getState, log = () => {}) {
  if (typeof ctx.inject !== 'function') return () => {}
  let released = false
  let detach, fiber
  const report = () => log('warn', 'dsh-go native panel unavailable')
  try {
    fiber = ctx.inject(['dshGo'], (child) => {
      if (released) return
      try {
        detach?.()
        detach = attach(child.dshGo, getState, report)
        return detach
      } catch { report() }
    })
    if (typeof fiber?.then === 'function') Promise.resolve(fiber).catch(report)
  } catch { report() }
  return () => {
    if (released) return
    released = true
    try { detach?.() } catch { report() }
    try {
      const result = typeof fiber === 'function' ? fiber() : fiber?.dispose?.()
      Promise.resolve(result).catch(report)
    } catch { report() }
  }
}

/** Static cards survive in chat history, including when no bridge is present. */
export function mobileToolCard(name) {
  if (!['remote_nodes', 'remote_task', 'remote_status', 'remote_handoff'].includes(name)) return undefined
  return (args, value) => {
    try {
      let view
      if (name === 'remote_nodes') {
        const nodes = value.nodes.filter(Boolean)
        view = { type: 'stack', title: '远程节点', children: [
          { type: 'metric', label: '在线 / 全部', value: `${nodes.filter((n) => n.online === true).length} / ${nodes.length}` },
          { type: 'list', items: nodes.slice(0, 8).map((n) => nodeRow(n, false)) },
        ] }
      } else {
        const status = value.dryRun === true ? '仅预检，未派发' : label(value.status, false)
        const items = [['状态', status]]
        const node = short(value.nodeId || value.node)
        if (node) items.push(['节点', node + (value.nodeOnline === false ? '（离线）' : '')])
        const context = contextLabel(value, false) || (name === 'remote_task' ? contextLabel({ mode: args?.mode ?? 'agent' }, false) : '')
        if (context) items.push(['上下文', context])
        if (name === 'remote_handoff') items.push(['交接卡', value.available ? '已就绪' : '尚未收到'])
        if (name === 'remote_task' && !value.dryRun && !value.status) items[0][1] = value.accepted ? '已受理' : '未受理'
        view = { type: 'stack', title: '远程任务 · ' + status, children: [
          { type: 'text', text: short(value.taskId) || '—' }, { type: 'keyValue', items },
        ] }
      }
      return Buffer.byteLength(JSON.stringify(view), 'utf8') <= 8192 ? { 'dsh-go/view': view } : {}
    } catch { return {} }
  }
}
