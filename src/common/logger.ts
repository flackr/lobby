export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug';

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

export interface LoggerInterface {
  error(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  info(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  child?(scope: string): LoggerInterface;
}

export const NOOP_LOGGER: LoggerInterface = {
  error() {},
  warn() {},
  info() {},
  debug() {},
  child() {
    return NOOP_LOGGER;
  },
};

export function normalizeLogLevel(
  value: unknown,
  fallback: LogLevel = 'warn'
): LogLevel {
  if (
    value === 'silent' ||
    value === 'error' ||
    value === 'warn' ||
    value === 'info' ||
    value === 'debug'
  ) {
    return value;
  }
  return fallback;
}

export function createLogger(
  level: LogLevel,
  scope: string = 'Lobby',
  sink?: Partial<Pick<Console, 'error' | 'warn' | 'info' | 'debug' | 'log'>>
): LoggerInterface {
  const threshold = LOG_LEVEL_WEIGHT[level] ?? 0;
  if (threshold <= 0) {
    return NOOP_LOGGER;
  }
  const target = sink ?? console;
  const prefix = `[${scope}]`;

  const emit = (
    method: 'error' | 'warn' | 'info' | 'debug',
    minWeight: number,
    args: unknown[]
  ) => {
    if (threshold < minWeight) return;
    const fn = target[method] ?? target.log;
    if (typeof fn === 'function') {
      fn.call(target, prefix, ...args);
    }
  };

  return {
    error: (...args: unknown[]) => emit('error', LOG_LEVEL_WEIGHT.error, args),
    warn: (...args: unknown[]) => emit('warn', LOG_LEVEL_WEIGHT.warn, args),
    info: (...args: unknown[]) => emit('info', LOG_LEVEL_WEIGHT.info, args),
    debug: (...args: unknown[]) => emit('debug', LOG_LEVEL_WEIGHT.debug, args),
    child: (subScope: string) =>
      createLogger(level, `${scope}:${subScope}`, target),
  };
}
