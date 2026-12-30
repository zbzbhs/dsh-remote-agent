import { TERMINAL_STATUS } from './protocol.js'

/** Return an explanatory reason when unloading either role would strand work. */
export function roleSwitchBlocker({ hubTasks = [], workerStatus = {} } = {}) {
  const activeHubTasks = Array.isArray(hubTasks)
    ? hubTasks.filter((task) => !TERMINAL_STATUS.has(task?.status))
    : []
  if (activeHubTasks.length > 0) {
    return `当前仍有 ${activeHubTasks.length} 条远程任务未结束。等任务结束后再应用配置，避免丢失主机侧跟踪。`
  }
  const running = Number.isFinite(workerStatus?.running) ? Math.max(0, workerStatus.running) : 0
  const queued = Number.isFinite(workerStatus?.queued) ? Math.max(0, workerStatus.queued) : 0
  if (running > 0 || queued > 0) {
    return `副机仍有 ${running} 条运行、${queued} 条排队任务。请等任务结束后再应用配置，避免中断本机任务。`
  }
  return ''
}


/** Reject an idle fallback disposer returned after worker initialization failed. */
export function assertWorkerReady(mounted) {
  if (typeof mounted !== 'function') throw new Error('副机分支未能启动')
  if (typeof mounted.mobileStatus === 'function') {
    let status
    try { status = mounted.mobileStatus() } catch { throw new Error('副机状态不可用，无法确认启动结果') }
    if (status?.ready === false) throw new Error('副机初始化失败，无法即时切换')
  }
  return mounted
}

/** Switch role as a small transaction and restore the previous role after a failed mount. */
export async function runRoleTransition({
  nextRole,
  nextConfig,
  previousRole,
  previousUnconfigured,
  previousConfig,
  waitForInitialMount,
  disposeCurrent,
  replaceConfig,
  mountRole,
  commitRoleState,
  registerWorkspace,
  log = () => {},
}) {
  try {
    if (waitForInitialMount) await waitForInitialMount()
    disposeCurrent()
    replaceConfig(nextConfig)
    await mountRole(nextRole, nextConfig)
    commitRoleState(nextRole, false)
    try { registerWorkspace?.() } catch (error) {
      log('warn', 'remote-agent workspace registration after role change failed', { error: String(error?.message ?? error) })
    }
    log('info', 'remote-agent role changed without restarting DSH', { role: nextRole })
    return { applied: true, restartRequired: false, note: nextRole === previousRole && !previousUnconfigured
      ? '配置已即时更新，无需重启 DSH。'
      : `角色已即时切换为 ${nextRole}，无需重启 DSH。` }
  } catch (error) {
    disposeCurrent()
    replaceConfig(previousConfig)
    if (!previousUnconfigured) {
      try { await mountRole(previousRole, previousConfig) } catch (rollbackError) {
        log('error', 'remote-agent role rollback failed', { error: String(rollbackError?.message ?? rollbackError) })
      }
    }
    commitRoleState(previousRole, previousUnconfigured)
    log('warn', 'remote-agent live role switch failed; restart may be required', { error: String(error?.message ?? error) })
    return {
      applied: false,
      restartRequired: true,
      note: `即时应用失败，旧配置已尽力恢复。请重启 DSH 后生效。原因：${String(error?.message ?? error).slice(0, 180)}`,
    }
  }
}
