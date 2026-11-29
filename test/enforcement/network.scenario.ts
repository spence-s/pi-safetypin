import assert from 'node:assert/strict';
import {once} from 'node:events';
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises';
import {createServer, type RequestListener} from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {execa} from 'execa';
import {assertUnsandboxed} from '../fixtures/runtime.ts';
/**
 * Fixture servers stay outside SRT, and a new worker trusts only a disposable upstream CA.
 */
void test('real proxy enforces origins, filters, inspected TLS, and non-HTTP isolation', {timeout: 90_000}, async t => {
  assertUnsandboxed();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'safetypin-network-')));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const cert = join(root, 'cert.pem');
  const key = join(root, 'key.pem');
  await execa('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ], {timeout: 15_000});
  const received: Array<{
    path: string;
    method: string;
    token: string | undefined;
  }> = [];
  let redirect = '';
  /**
   * Receipt is the enforcement oracle, not curl's error message or diagnostic timing.
   */
  const handler: RequestListener = (request, response) => {
    received.push({path: request.url ?? '', method: request.method ?? '', token: request.headers['x-token']?.toString()});
    if (request.url === '/redirect') {
      response.writeHead(302, {location: `${redirect}/escaped`});
    } else if (request.url === '/app403') {
      response.writeHead(403);
    }

    response.end('fixture-response');
  };

  const http = createServer(handler);
  const https = createHttpsServer({key: await readFile(key), cert: await readFile(cert)}, handler);
  const unlisted = createServer(handler);
  const globalBlocked = createServer(handler);
  const localBlocked = createServer(handler);
  for (const server of [http, https, unlisted, globalBlocked, localBlocked]) {
    server.requestTimeout = 5000;
    server.headersTimeout = 5000;
    server.listen(0, '127.0.0.1');
    // Every server is registered for cleanup before waiting for startup.
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((complete, reject) => {
        server.close(error => {
          if (error) {
            reject(error);
          } else {
            complete();
          }
        });
      });
    });
  }

  await Promise.all([once(http, 'listening'), once(https, 'listening'), once(unlisted, 'listening'), once(globalBlocked, 'listening'), once(localBlocked, 'listening')]);
  const httpOrigin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const httpsOrigin = `https://127.0.0.1:${(https.address() as AddressInfo).port}`;
  redirect = `http://127.0.0.1:${(unlisted.address() as AddressInfo).port}`;
  const worker = await execa(process.execPath, ['--test', '--test-reporter=tap', resolve('test/fixtures/network-worker.ts')], {
    timeout: 60_000,
    env: {
      // A nested runner otherwise inherits child-v8 and can exit without running its tests.
      NODE_TEST_CONTEXT: undefined,
      NODE_EXTRA_CA_CERTS: cert, SAFETYPIN_FIXTURE: JSON.stringify({
        root, httpOrigin, httpsOrigin, unlisted: redirect, globalBlocked: `http://127.0.0.1:${(globalBlocked.address() as AddressInfo).port}`, localBlocked: `http://127.0.0.1:${(localBlocked.address() as AddressInfo).port}`,
      }),
    },
  });
  assert.match(worker.stdout, /^# pass 1$/mv, 'network worker must execute its test');
  assert.deepEqual(received.map(entry => `${entry.method} ${entry.path}`).toSorted(), [
    'GET /allowed',
    'GET /allowed?query=1',
    'GET /alternative',
    'GET /app403',
    'GET /prefix',
    'GET /prefix/child',
    'GET /redirect',
    'GET /tls',
  ].toSorted());
  assert.ok(received.filter(entry => !['/tls', '/app403', '/redirect'].includes(entry.path)).every(entry => entry.token === 'synthetic-secret'));
  assert.ok(received.filter(entry => ['/app403', '/redirect'].includes(entry.path)).every(entry => entry.token === undefined), 'filters must never inject credentials');
});
