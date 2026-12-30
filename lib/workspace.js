import fs from 'node:fs'
import path from 'node:path'
import { resolveStateDir } from './instance-config.js'

function getOptional(ctx, name) {
  try {
    const value = ctx?.[name]
    if (value !== undefined) return value
  } catch { /* service is outside the declared injection set */ }
  try { return typeof ctx?.get === 'function' ? ctx.get(name, false) : undefined } catch { return undefined }
}

/** Create the plugin-owned DSH workspace when the host exposes workspaceRegistry. */
export function registerRemoteWorkspace(ctx, config = {}, log = () => {}) {
  const registry = getOptional(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.create !== 'function') return { available: false }

  const directory = path.resolve(resolveStateDir(config), 'workspace')
  try {
    fs.mkdirSync(directory, { recursive: true })
  } catch (error) {
    log('warn', 'remote-agent workspace directory could not be created', {
      directory,
      error: String(error?.message ?? error),
    })
    return { available: true, directory, error: String(error?.message ?? error) }
  }

  try {
    const created = registry.create(directory, '远程同事')
    if (created && typeof created.then === 'function') {
      Promise.resolve(created).then(
        (workspace) => log('info', 'remote-agent DSH workspace ready', { directory, id: workspace?.id }),
        (error) => log('warn', 'remote-agent DSH workspace registration failed', { directory, error: String(error?.message ?? error) }),
      )
    } else {
      log('info', 'remote-agent DSH workspace ready', { directory, id: created?.id })
    }
    return { available: true, directory }
  } catch (error) {
    log('warn', 'remote-agent DSH workspace registration failed', {
      directory,
      error: String(error?.message ?? error),
    })
    return { available: true, directory, error: String(error?.message ?? error) }
  }
}
