const runtimes = new WeakMap()
const fallbackKey = {}

function keyFor(ctx) {
  // Cordis 4.x exposes the shared root under Symbol.for('cordis.root').
  const root = ctx?.[Symbol.for('cordis.root')] ?? ctx?.root
  return root && (typeof root === 'object' || typeof root === 'function') ? root : fallbackKey
}

/** Register the active Host runtime for a scoped Agent-preset consumer. */
export function registerHubRuntime(ctx, runtime) {
  const key = keyFor(ctx)
  const previous = runtimes.get(key)
  if (previous && previous !== runtime) {
    throw new Error('dsh-remote-agent: another Hub runtime is already registered in this Host')
  }
  runtimes.set(key, runtime)
  return () => {
    if (runtimes.get(key) === runtime) runtimes.delete(key)
  }
}

/** Resolve the Host plane from a plugin mounted inside an Agent preset. */
export function getHubRuntime(ctx) {
  return runtimes.get(keyFor(ctx))
}
