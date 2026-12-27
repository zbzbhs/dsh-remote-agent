import { ERROR_CODE, NODE_TO_HUB } from '../protocol.js'

function msgOf(err) {
  if (err instanceof Error) return err.message
  if (err && typeof err.message === 'string') return err.message
  return String(err)
}

/**
 * Build the worker's FS RPC handler independently from the Cordis lifecycle.
 * Every operation may be synchronous or asynchronous; replies are sent only
 * after the returned value has settled so Promise objects never cross JSON.
 */
export function createFsRequestHandler({
  fsService,
  processService,
  selfCheck,
  fileTransfer,
  desktop,
  readDesktopChunk,
  send,
  logger = {},
  nodeId = '',
}) {
  const ops = {
    ls: 'ls', read: 'read', grep: 'grep', tree: 'tree',
    write: 'write', mkdir: 'mkdir', move: 'move', delete: 'delete',
    ps: 'ps', port: 'port', kill: 'kill',
  }
  const advancedOps = {
    selfcheck: (input) => selfCheck.check(input),
    fileStat: (input) => fileTransfer.stat(input),
    fileRead: (input) => fileTransfer.readChunk(input),
    fileBegin: (input) => fileTransfer.beginWrite(input),
    fileWrite: (input) => fileTransfer.writeChunk(input),
    fileCommit: (input) => fileTransfer.commit(input),
    fileAbort: (input) => fileTransfer.abort(input),
    desktopCapture: () => desktop.capture(),
    desktopRead: (input) => readDesktopChunk(desktop, input),
    desktopRelease: (input) => ({ id: input.id, released: desktop.release(input.id) }),
  }

  return function handleFsReq(frame, input = {}) {
    const d = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
    const op = typeof d.op === 'string' ? d.op : ''
    const fn = ops[op]
    const advanced = advancedOps[op]
    if (!fn && !advanced) {
      send(NODE_TO_HUB.FS_RES, {
        replyTo: frame.id,
        ok: false,
        code: ERROR_CODE.WORKSPACE_DENIED,
        message: `unknown fs op: ${op || '(empty)'}`,
      })
      return
    }

    const started = Date.now()
    return Promise.resolve().then(async () => {
      // Process services have a separate safety model from workspace paths.
      const svc = (op === 'ps' || op === 'port' || op === 'kill') ? processService : fsService
      const result = await (advanced ? advanced(d) : svc[fn](d))
      logger.debug?.('fs op done', { op, ms: Date.now() - started, nodeId })
      send(NODE_TO_HUB.FS_RES, { replyTo: frame.id, ok: true, result })
    }).catch((err) => {
      const code = typeof err?.code === 'string' ? err.code : ERROR_CODE.INTERNAL
      logger.warn?.('fs op failed', { op, ms: Date.now() - started, code, error: msgOf(err) })
      send(NODE_TO_HUB.FS_RES, {
        replyTo: frame.id,
        ok: false,
        code,
        message: msgOf(err),
        ...(Number.isSafeInteger(err?.details?.expectedOffset) ? { expectedOffset: err.details.expectedOffset } : {}),
        ...(Number.isSafeInteger(err?.details?.actualOffset) ? { actualOffset: err.details.actualOffset } : {}),
      })
    })
  }
}
