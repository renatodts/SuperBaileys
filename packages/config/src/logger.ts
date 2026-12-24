import { pino } from 'pino';
import { redactSecrets } from './redact.js';

export type Logger = pino.Logger;

export function createLogger(
  name: string,
  level = process.env.LOG_LEVEL ?? 'info',
  destination?: pino.DestinationStream,
): Logger {
  const options: pino.LoggerOptions = {
    name,
    level,
    redact: {
      paths: [
        'password',
        '*.password',
        'secret',
        '*.secret',
        'authorization',
        '*.authorization',
        // WhatsApp content and linking codes never reach the logs (02-baileys-gateway, criterion 8).
        'qr',
        '*.qr',
        'pairingCode',
        '*.pairingCode',
        'text',
        '*.text',
        'caption',
        '*.caption',
        // 03-inbox: notes, session tokens and cookies never reach the logs either
        'note',
        '*.note',
        'token',
        '*.token',
        'cookie',
        '*.cookie',
        'headers.cookie',
        'body',
        '*.body',
        // 04-inbox-media: a file's key and download path never reach the logs
        'mediaKey',
        '*.mediaKey',
        '*.*.mediaKey',
        'directPath',
        '*.directPath',
        '*.*.directPath',
        // 05-accounts: password fields of the profile routes never reach the logs
        'newPassword',
        '*.newPassword',
        'currentPassword',
        '*.currentPassword',
        // 13-ai-agents: an AI connection's key never reaches the logs (criterion 29)
        'apiKey',
        '*.apiKey',
        'api_key',
        '*.api_key',
        'x-api-key',
        '*.x-api-key',
      ],
      censor: '[redacted]',
    },
    formatters: {
      log(object) {
        // pino's err serializer may already have turned the Error into a plain object.
        const err = object.err as
          | { type?: string; name?: string; message?: string; stack?: string }
          | undefined;
        if (err && typeof err === 'object') {
          return {
            ...object,
            err: {
              type: err instanceof Error ? err.name : (err.type ?? err.name),
              message: redactSecrets(String(err.message ?? '')),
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
  };
  return destination ? pino(options, destination) : pino(options);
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
