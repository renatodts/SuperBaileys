import { type Checks, createLogger, runChecks } from '@superbaileys/config';
import Fastify, { type FastifyInstance } from 'fastify';
import { newAddress } from './legacy-names.js';
import { type InboxDeps, registerRoutes } from './routes.js';

export interface AppDeps {
  checks: Checks;
  /** The panel's routes (03-inbox); absent in health-only tests. */
  inbox?: InboxDeps;
}

/** The HTTP surface. Boot (migrations, roles, connections) lives in main.ts. */
export function buildApp(deps: AppDeps): FastifyInstance {
  // Errors are logged with message and code only: never bodies, cookies or message text.
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 64 * 1024,
    rewriteUrl: (req) => newAddress(req.url ?? '/'),
  });
  if (deps.inbox) app.log = createLogger('api') as unknown as FastifyInstance['log'];

  app.get('/health', async (_req, reply) => {
    const report = await runChecks(deps.checks);
    return reply.code(report.status === 'ok' ? 200 : 503).send(report);
  });

  if (deps.inbox) registerRoutes(app, deps.inbox);

  return app;
}
