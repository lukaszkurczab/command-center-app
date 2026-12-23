export type LogLevel = "debug" | "info" | "warn" | "error";
const order: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** Never pass RPC params, settings values, transcripts or secrets as fields. */
export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** One JSON object per line. The runtime writes to stderr, because stdout carries the protocol. */
export function createLogger(write: (line: string) => void, minimum: LogLevel, base: Record<string, unknown> = {}): Logger {
  const log = (level: LogLevel) => (msg: string, fields?: Record<string, unknown>) => {
    if (order[level] < order[minimum]) return;
    const { error, ...rest } = fields ?? {};
    write(
      JSON.stringify({
        ts: new Date().toISOString(),
        level,
        msg,
        ...base,
        ...rest,
        ...(error === undefined ? {} : { error: describeError(error) }),
      }) + "\n",
    );
  };
  return { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
}

function describeError(error: unknown): unknown {
  if (!(error instanceof Error)) return String(error);
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    ...("code" in error ? { code: error.code } : {}),
    ...(error.cause === undefined ? {} : { cause: describeError(error.cause) }),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
