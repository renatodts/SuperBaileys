import { pino } from 'pino';
import { redactSecrets } from './redact.js';

export type Logger = pino.Logger;

export function createLogger(name: string, level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    name,
    level,
    redact: {
      paths: ['password', '*.password', 'secret', '*.secret', 'authorization', '*.authorization'],
      censor: '[redacted]',
    },
    formatters: {
      log(object) {
        const err = object.err;
        if (err instanceof Error) {
          return {
            ...object,
            err: {
              type: err.name,
              message: redactSecrets(err.message),
              stack: err.stack ? redactSecrets(err.stack) : undefined,
            },
          };
        }
        return object;
      },
    },
    hooks: {
      logMethod(args, method) {
        method.apply(
          this,
          args.map((arg) => (typeof arg === 'string' ? redactSecrets(arg) : arg)) as Parameters<
            typeof method
          >,
        );
      },
    },
  });
}

/**
 * Runs an app's main function. Any thrown error is logged with secrets redacted and the
 * process exits with code 1.
 */
export function runMain(logger: Logger, main: () => Promise<void>): void {
  main().catch((err: unknown) => {
    const error = err instanceof Error ? err : new Error(String(err));
    logger.fatal({ err: error }, 'boot failed');
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 100).unref();
  });
}
