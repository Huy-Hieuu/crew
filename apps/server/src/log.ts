// The server's log: one JSON line per entry on standard error. Entries carry ids, paths, statuses and timings only,
// never a token, a secret, a login detail or a body.

export interface ServerLogger {
  info(event: string, fields?: Record<string, unknown>): void
  error(event: string, fields?: Record<string, unknown>): void
}

function line(level: string, event: string, fields: Record<string, unknown> | undefined): void {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), level, event, ...fields })}\n`)
}

export const stderrLogger: ServerLogger = {
  info: (event, fields) => line('info', event, fields),
  error: (event, fields) => line('error', event, fields),
}

export const silentLogger: ServerLogger = { info() {}, error() {} }
