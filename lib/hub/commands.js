const text = (value) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 1000)

function resultValue(batch) {
  const result = batch?.results?.[0]?.result
  if (!result || result.isError === true) {
    const message = text(result?.value ?? result?.content ?? '远程工具调用失败')
    throw new Error(message || '远程工具调用失败')
  }
  return result.value ?? result
}

function invoke(tools, agents, agent, name, args = {}) {
  if (!agent || typeof agent.id !== 'string' || agent.id === '') throw new Error('无法识别当前 DSH 会话。')
  if (!tools || typeof tools.execute !== 'function') throw new Error('DSH 工具服务不可用。')
  const execute = () => tools.execute({
    agent,
    calls: [{ type: 'tool-call', id: `remote-command-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const result = typeof agents?.withInitiator === 'function' ? agents.withInitiator(agent, execute) : execute()
  return Promise.resolve(result).then(resultValue)
}

function command(name, description, hint, handler) {
  return { name, description, ...(hint ? { input: { hint } } : {}), handler }
}

function requireInput(rawInput, usage) {
  const value = String(rawInput ?? '').trim()
  if (!value) throw new Error(`用法：/${usage}`)
  return value
}

export function createRemoteCommands({ tools, agents, sessionGate = null } = {}) {
  async function call(agent, toolName, args) {
    const rejected = sessionGate?.guard?.({ name: toolName, agent })
    if (rejected) throw new Error(rejected)
    return invoke(tools, agents, agent, toolName, args)
  }

  return [
    command('remote-task', '把当前输入作为新任务派给在线副机，使用独立 Agent 会话。', '<任务目标>', async ({ agent, rawInput }) => {
      try {
        const goal = requireInput(rawInput, 'remote-task <任务目标>')
        const value = await call(agent, 'remote_task', { goal, mode: 'agent' })
        if (value?.status === 'uncertain') {
          const taskId = text(value?.taskId || '未知任务')
          return {
            kind: 'error',
            text: `派单回执未确认，任务可能已经开始。不要重复派发。taskId: ${taskId}。用 /remote-status ${taskId} 查询。${text(value?.error?.message || '')}`,
          }
        }
        if (value?.accepted === false) {
          return { kind: 'error', text: text(value?.error?.message || value?.hint || `任务未被副机接受：${value?.taskId ?? '未知任务'}`) }
        }
        return { kind: 'success', text: `已派单 ${text(value?.taskId || '未知任务')} → ${text(value?.node || value?.nodeId || '自动选择节点')}（${text(value?.status || '已受理')}）。后续用 /remote-status ${text(value?.taskId || '<taskId>')} 查看进度。` }
      } catch (error) { return { kind: 'error', text: text(error?.message || error) } }
    }),
    command('remote-status', '查询远程任务状态和最近进度。', '<taskId>', async ({ agent, rawInput }) => {
      try {
        const taskId = requireInput(rawInput, 'remote-status <taskId>').split(/\s+/, 1)[0]
        const value = await call(agent, 'remote_status', { taskId })
        const lines = [`任务 ${text(value?.taskId || taskId)} · ${text(value?.status || 'unknown')}`, `节点 ${text(value?.nodeId || '未知')}${value?.nodeOnline === false ? '（离线）' : ''}`]
        for (const item of Array.isArray(value?.progressTail) ? value.progressTail.slice(-5) : []) {
          const detail = text(item?.detail)
          lines.push(`- ${text(item?.phase || 'progress')}${detail ? `：${detail}` : ''}`)
        }
        if (value?.handoffAvailable) lines.push('交接卡已就绪，可在 DSH 中调用 remote_handoff 获取。')
        return { kind: 'success', text: lines.join('\n') }
      } catch (error) { return { kind: 'error', text: text(error?.message || error) } }
    }),
    command('remote-cancel', '请求副机取消一条仍在运行的任务。', '<taskId>', async ({ agent, rawInput }) => {
      try {
        const taskId = requireInput(rawInput, 'remote-cancel <taskId>').split(/\s+/, 1)[0]
        const value = await call(agent, 'remote_cancel', { taskId })
        return { kind: value?.requested ? 'success' : 'error', text: `${value?.requested ? '取消请求已发送' : '取消请求未送达'}：${text(value?.taskId || taskId)} · ${text(value?.status || 'unknown')}` }
      } catch (error) { return { kind: 'error', text: text(error?.message || error) } }
    }),
    command('remote-nodes', '列出远程副机及在线状态。', '', async ({ agent }) => {
      try {
        const value = await call(agent, 'remote_nodes', {})
        const nodes = Array.isArray(value?.nodes) ? value.nodes : []
        if (nodes.length === 0) return { kind: 'success', text: '当前没有已接入的远程节点。' }
        return { kind: 'success', text: nodes.slice(0, 20).map((node) => `${text(node?.nodeId || 'unknown')} · ${node?.online === true ? '在线' : '离线'} · 运行 ${Number(node?.taskCount) || 0}`).join('\n') }
      } catch (error) { return { kind: 'error', text: text(error?.message || error) } }
    }),
  ]
}
