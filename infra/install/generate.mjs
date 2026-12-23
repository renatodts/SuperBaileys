// Makes infra/install/docker-compose.yml, the install that compiles nothing (AD-103), from the root
// docker-compose.yml, so the two cannot drift: `node infra/install/generate.mjs`. A test of
// `pnpm ci:check` fails while the committed file is not what this makes.
// The result stands alone: published images in place of `build`, and the files that the root one mounts
// from the repository written inside it (`configs`).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const target = join(root, 'infra/install/docker-compose.yml');
const read = (path) => readFileSync(join(root, path), 'utf8');

const HEADER = `# SuperBaileys from published images: nothing is compiled. The guide is README.md, in this folder.
# Made by infra/install/generate.mjs from the root docker-compose.yml: change that one, not this one. On a server,
# put changes in docker-compose.override.yml: an update replaces this file.
# Needs Docker Compose 2.23.1 or newer, on Linux x86-64.
# Only web (host port WEB_PORT, default 3000) is published; browsers reach the api through it. The api
# migrates the database on boot, before the other services start.
`;

/** The mounted files, by their path in the root compose, and the name each gets as a config. */
const FILES = {
  './infra/seaweedfs-entrypoint.sh': 's3-entrypoint',
  './infra/edge/Caddyfile': 'edge-caddyfile',
};

/** One occurrence or an error: a changed root file must not give a half-made install. */
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2)
    throw new Error(`expected once in docker-compose.yml: ${from}`);
  return text.replace(from, () => to);
}

export function installCompose() {
  let text = read('docker-compose.yml');
  text = HEADER + text.slice(text.indexOf('name: superbaileys\n'));

  // LiteLLM needs a configuration file of the operator: it stays in the root compose.
  const start = text.indexOf('  # Optional LiteLLM proxy');
  const end = text.indexOf('\nvolumes:\n');
  if (start < 0 || end < start)
    throw new Error('the litellm service or the volumes were not found');
  text = text.slice(0, start).trimEnd() + text.slice(end);

  let images = 0;
  text = text.replace(
    /^ {4}build: \{ context: \., target: ([\w-]+), args: \{.*\} \}$/gm,
    (_, app) => {
      images += 1;
      return `    image: \${IMAGE_PREFIX:-ghcr.io/renatodts/superbaileys-}${app}:\${SUPERBAILEYS_VERSION:?set it in .env}`;
    },
  );
  if (images !== 4) throw new Error(`expected 4 services to build, found ${images}`);

  text = replaceOnce(
    text,
    '    volumes:\n      - ./infra/seaweedfs-entrypoint.sh:/entrypoint.sh:ro\n      - s3data:/data\n',
    '    configs: [{ source: s3-entrypoint, target: /entrypoint.sh }]\n    volumes: [s3data:/data]\n',
  );
  text = replaceOnce(
    text,
    '    volumes:\n      - ./infra/edge/Caddyfile:/etc/caddy/Caddyfile:ro\n      - edgedata:/data\n',
    '    configs: [{ source: edge-caddyfile, target: /etc/caddy/Caddyfile }]\n    volumes: [edgedata:/data]\n',
  );
  if (/^ {4}build:|\.\/infra/m.test(text)) throw new Error('something still needs the repository');

  // `$` is Compose's own sign: doubled, it reaches the file as written.
  const configs = Object.entries(FILES).map(([path, name]) => {
    const lines = read(path.slice(2)).trimEnd().replaceAll('$', '$$$$').split('\n');
    return `  ${name}:\n    content: |\n${lines.map((l) => (l ? `      ${l}` : '')).join('\n')}\n`;
  });
  return `${text.trimEnd()}\nconfigs:\n${configs.join('')}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(target, installCompose());
