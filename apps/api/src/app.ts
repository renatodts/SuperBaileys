import { type Checks, runChecks } from '@superbaileys/config';
import Fastify, { type FastifyInstance } from 'fastify';

export interface AppDeps {
  checks: Checks;
}

/** The HTTP surface. Boot (migrations, roles, connections) lives in main.ts. */
export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get('/health', async (_req, reply) => {
    const report = await runChecks(deps.checks);
    return reply.code(report.status === 'ok' ? 200 : 503).send(report);
  });

  return app;
}
