import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDomainNet, type DnsResolver } from '../src/domain-net.js';

// 52-agency-domains criteria 9 and 10: which servers are asked, what counts as a failure, HTTPS.

const NS_IP = '198.51.100.53';
type Zone = Record<string, Record<string, unknown[]>>;
const fail = (code: string) => Object.assign(new Error(code), { code });

/** `system` answers a resolver with no servers set; `auth` one pointed at the zone's servers. */
function fakeDns(system: Zone, auth: Zone | 'down', own?: Zone) {
  const asked: string[] = [];
  const make = (): DnsResolver => {
    let servers: string[] = [];
    const get = (type: string) => async (name: string) => {
      const at = servers.length ? 'auth' : 'system';
      asked.push(`${at} ${type} ${name}`);
      if (at === 'auth' && (auth === 'down' || (servers.join() !== NS_IP && !own)))
        throw fail('ETIMEOUT');
      const zone =
        at === 'system' ? system : own && servers.join() !== NS_IP ? own : (auth as Zone);
      if (zone[name]?.fail) throw fail('ESERVFAIL');
      const r = zone[name]?.[type];
      if (!r) throw fail(zone[name] ? 'ENODATA' : 'ENOTFOUND');
      return r;
    };
    return {
      setServers: (s: string[]) => {
        servers = [...s];
      },
      resolveNs: get('NS'),
      resolveTxt: get('TXT'),
      resolve4: get('A'),
      resolve6: get('AAAA'),
      resolveCname: get('CNAME'),
    } as unknown as DnsResolver;
  };
  return { net: createDomainNet({ resolver: make }), asked };
}

const D = 'painel.sol.com.br';
const TXT = `_superbaileys.${D}`;
const PARENT: Zone = {
  'sol.com.br': { NS: ['ns1.dns.com'] },
  'com.br': { NS: ['a.dns.br'] },
  'ns1.dns.com': { A: [NS_IP] },
  'clientes.example.com': { A: ['203.0.113.7'] },
};

describe('dns (criterion 9)', () => {
  it("asks the zone's own servers and never a shared one for the new names", async () => {
    const { net, asked } = fakeDns(PARENT, {
      [TXT]: { TXT: [['superbaileys-', 'verify=abc']] },
      [D]: { CNAME: ['clientes.example.com'] },
    });
    expect(await net.lookup(D, TXT)).toEqual({
      txt: ['superbaileys-verify=abc'],
      addresses: ['203.0.113.7'],
    });
    // its own servers said the name exists, so asking whether it is a zone cannot cache it as missing
    const shared = (list: string[]) => list.filter((a) => a.startsWith('system') && a.endsWith(D));
    expect(shared(asked)).toEqual([`system NS ${D}`]);
    const early = fakeDns(PARENT, {});
    await early.net.lookup(D, TXT);
    expect(shared(early.asked)).toEqual([]);
    expect(await net.zoneOf(D)).toBe('sol.com.br');
    expect(await net.zoneOf('sol.com.br')).toBe('sol.com.br');
  });
  it('finds a zone of its own under any suffix or parent (review finding 1)', async () => {
    const own = '198.51.100.54';
    for (const d of ['agencia.sfx.zz', 'painel.sol.com.br']) {
      const up = d.slice(d.indexOf('.') + 1);
      const system: Zone = {
        [up]: { NS: ['ns1.dns.com'] },
        [d]: { NS: ['ns2.dns.com'] },
        'ns1.dns.com': { A: [NS_IP] },
        'ns2.dns.com': { A: [own] },
      };
      // the parent's servers only refer to the others: the name exists, with no answer
      const { net } = fakeDns(
        system,
        { [d]: {} },
        { [d]: { A: ['203.0.113.7'] }, [`_superbaileys.${d}`]: { TXT: [['x']] } },
      );
      expect(await net.zoneOf(d)).toBe(d);
      expect(await net.lookup(d, `_superbaileys.${d}`)).toEqual({
        txt: ['x'],
        addresses: ['203.0.113.7'],
      });
    }
  });
  it('missing records are an answer; a failed lookup is not', async () => {
    expect(await fakeDns(PARENT, {}).net.lookup(D, TXT)).toEqual({ txt: [], addresses: [] });
    const broken = { ...PARENT, [D]: { fail: [1] }, [TXT]: { fail: [1] } };
    expect(await fakeDns(broken, 'down').net.lookup(D, TXT)).toBeNull();
  });
  it('falls back to the system resolver, and never asks a private name server', async () => {
    const system = { ...PARENT, [D]: { A: ['203.0.113.7'] } };
    const down = fakeDns(system, 'down');
    expect((await down.net.lookup(D, TXT))?.addresses).toEqual(['203.0.113.7']);
    const inside = fakeDns({ ...system, 'ns1.dns.com': { A: ['10.0.0.2'] } }, {});
    expect((await inside.net.lookup(D, TXT))?.addresses).toEqual(['203.0.113.7']);
    expect(inside.asked.some((a) => a.startsWith('auth'))).toBe(false);
  });
});

describe('https probe (criterion 10)', () => {
  let dir: string;
  let server: Server;
  let port: number;
  let ca: string;
  let reply: { status: number; body: string };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'probe-'));
    const [key, cert] = [join(dir, 'k.pem'), join(dir, 'c.pem')];
    execFileSync(
      'openssl',
      `req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${cert} -days 2 -subj /CN=${D} -addext subjectAltName=DNS:${D}`.split(
        ' ',
      ),
      { stdio: 'ignore' },
    );
    ca = readFileSync(cert, 'utf8');
    server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
      res.writeHead(req.url === '/api/branding' ? reply.status : 404, {
        location: 'http://169.254.169.254/',
      });
      res.end(reply.body);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });
  const probe = (domain = D, addresses = ['127.0.0.1'], trust = ca) =>
    createDomainNet({ probe: { port, ca: trust, allowPrivate: true } }).probe(
      domain,
      (b) => b.workspaceId === 'A',
      addresses,
    );

  it('tells this panel from another site, and a bad certificate from no answer', async () => {
    reply = { status: 200, body: JSON.stringify({ workspaceId: 'A', pinned: true }) };
    expect(await probe()).toBe('ok');
    expect(await probe('outro.sol.com.br')).toBe('certificate');
    expect(await probe(D, ['127.0.0.1'], '')).toBe('certificate');
    reply = { status: 200, body: JSON.stringify({ workspaceId: 'B', pinned: true }) };
    expect(await probe()).toBe('other_site');
    reply = { status: 200, body: '<html>' };
    expect(await probe()).toBe('other_site');
    reply = { status: 302, body: '' };
    expect(await probe()).toBe('other_site');
    reply = { status: 502, body: '' };
    expect(await probe()).toBe('unreachable');
  });
  it('never connects to a private address', async () => {
    const net = createDomainNet();
    expect(await net.probe(D, () => true, ['127.0.0.1'])).toBe('unreachable');
    expect(await net.probe('localhost', () => true)).toBe('unreachable');
  });
});
