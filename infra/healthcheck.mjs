// Container healthcheck for the app images (no curl or wget in node:24-slim): exits 0 when
// http://127.0.0.1:$PORT$HEALTH_PATH answers 2xx within 3 s. Coolify runs it as `node /healthcheck.mjs`
// before a rolling update moves traffic to a new container.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: set by the image (Dockerfile ENV)
const port = process.env.PORT ?? '3000';
// biome-ignore lint/suspicious/noUndeclaredEnvVars: set by the image (Dockerfile ENV)
const path = process.env.HEALTH_PATH ?? '/health';

fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3000) })
  .then((res) => process.exit(res.ok ? 0 : 1))
  .catch(() => process.exit(1));
