import { getHubRuntime } from './runtime-registry.js'
import { registerRemoteTools } from './tools.js'
import { registerAdvancedTools } from './advanced-tools.js'
import { createRemoteAgentProvider } from './subagent-provider.js'

export const name = 'dsh-remote-agent-preset'
export const inject = ['tools', 'systemPrompt']

/** Register model-facing remote capabilities inside the selected Agent preset only. */
export function apply(ctx) {
  const shared = getHubRuntime(ctx)
  if (!shared) throw new Error('dsh-remote-agent preset tools require the Host dsh-remote-agent plugin')

  const { registry, pulls, cfg, log, sessionGate, audit } = shared
  const disposers = []
  const toolsSvc = ctx.tools
  if (!toolsSvc || typeof toolsSvc.register !== 'function') {
    throw new Error('dsh-remote-agent preset tools require the scoped tools service')
  }
  disposers.push(...registerRemoteTools({ ctx, registry, pulls, log, defaults: cfg.defaults, sessionGate }))
  disposers.push(...registerAdvancedTools({ ctx, registry, stateDir: cfg.stateDir, sessionGate, audit }))
  if (sessionGate.required && typeof toolsSvc.guard === 'function') {
    disposers.push(toolsSvc.guard((execution) => sessionGate.guard(execution)))
  }

  const systemPrompt = ctx.get?.('systemPrompt')
  if (cfg.systemPrompt && systemPrompt?.section) {
    disposers.push(systemPrompt.section({
      name: 'remote-agent',
      order: 152,
      text: shared.systemPromptText + (cfg.sessionGate
        ? '\n\n本会话远程工具默认关闭；只有用户明确输入 /remote-agent on 后才能调用，/remote-agent off 会再次关闭。不要尝试绕过门禁。'
        : ''),
    }))
  }
  const subagents = ctx.get?.('subagents')
  if (subagents?.registerProvider) {
    disposers.push(subagents.registerProvider(createRemoteAgentProvider({
      registry, pulls, log, defaults: cfg.defaults, sessionGate,
    })))
  }
  return () => {
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try { disposers[i]?.() } catch { /* best-effort scoped teardown */ }
    }
  }
}
