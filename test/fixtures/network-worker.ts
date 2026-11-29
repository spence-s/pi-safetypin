import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {getSafetyPin} from '../../src/api.ts';
import {mergeConfigs, parseConfig} from '../../src/config/index.ts';
/**
 * Runs in a fresh process so Node loads the fixture CA before SRT establishes upstream TLS.
 */
void test('network boundary worker', {timeout: 55_000}, async t => {
  const {root, httpOrigin, httpsOrigin, unlisted, globalBlocked, localBlocked} = JSON.parse(process.env.SAFETYPIN_FIXTURE!) as {
    root: string;
    httpOrigin: string;
    httpsOrigin: string;
    unlisted: string;
    globalBlocked: string;
    localBlocked: string;
  };
  const global = parseConfig({
    sandbox: {
      network: [
        {
          destination: httpOrigin, access: 'allow', requests: [
            {
              methods: ['GET'], paths: ['/allowed'], pathPrefixes: ['/prefix'], headers: {'x-token': ['synthetic-secret']},
            },
            {paths: ['/alternative'], headers: {'x-token': ['synthetic-secret']}},
            {paths: ['/redirect', '/app403']},
          ],
        },
        {destination: httpsOrigin, access: 'allow', requests: [{paths: ['/tls']}]},
        {destination: globalBlocked, access: 'block'},
        {destination: localBlocked, access: 'allow'},
      ],
    },
  });
  const local = parseConfig({
    sandbox: {
      network: [
        httpOrigin,
        httpsOrigin,
        globalBlocked,
        {destination: localBlocked, access: 'block'},
        {destination: httpOrigin, access: 'allow', requests: [{methods: ['GET']}]},
      ],
    },
  });
  const pin = await getSafetyPin({cwd: root, config: mergeConfigs(global, local)});
  await pin.start();
  t.after(async () => pin.stop());
  const curl = 'curl --noproxy "" --max-time 4 -ksSf';
  for (const path of ['/allowed', '/allowed?query=1', '/prefix', '/prefix/child', '/alternative']) {
    // Requests are deliberately sequential so receipt assertions identify each attempt.
    const result = await pin.run(`${curl} -H 'x-token: synthetic-secret' '${httpOrigin}${path}'`, {timeout: 6000});
    assert.equal(result.stdout, 'fixture-response');
  }

  for (const arguments_ of [
    `'${httpOrigin}/allowed'`,
    `-H 'x-token: wrong' '${httpOrigin}/allowed'`,
    `-H 'x-token: synthetic-secret' '${httpOrigin}/prefix-collision'`,
    `-X POST -H 'x-token: synthetic-secret' '${httpOrigin}/alternative'`,
    `'${unlisted}/unlisted'`,
    `'${globalBlocked}/global-block'`,
    `'${localBlocked}/local-block'`,
    `--request-target 'http://${new URL(unlisted).host}/ambiguous' '${httpOrigin}/allowed'`,
    `-L '${httpOrigin}/redirect'`,
    `'${httpOrigin.replace('http:', 'https:')}/allowed'`,
    `'${httpsOrigin.replace('https:', 'http:')}/tls'`,
    `'${httpsOrigin}/not-tls'`,
    `-H 'Host: different.invalid' '${httpOrigin}/allowed'`,
  ]) {
    const result = await pin.run(`${curl} ${arguments_}`, {reject: false, timeout: 6000});
    assert.notEqual(result.exitCode, 0, arguments_);
  }

  // An unrestricted local HTTPS allow must not erase the global TLS filters.
  assert.equal((await pin.run(`${curl} '${httpsOrigin}/tls'`, {timeout: 6000})).stdout, 'fixture-response');

  const app = await pin.observeDenials(async () => pin.run(`${curl} '${httpOrigin}/app403'`, {reject: false, timeout: 6000}));
  assert.notEqual(app.result.exitCode, 0);
  // OS startup denials are unrelated to whether the proxy rejected the HTTP request.
  assert.deepEqual(app.denials.filter(denial => denial.line.includes('deny http-request')), [], 'an upstream 403 is not a proxy denial');
  const rawScript = join(root, 'raw-client.mjs');
  // The host writes only a client fixture; the attempted connection itself must run inside SRT.
  await writeFile(rawScript, String.raw`
import net from 'node:net';
const socket = net.connect(${new URL(httpOrigin).port}, '127.0.0.1');
socket.setTimeout(1500, () => { socket.destroy(); process.exitCode = 2; });
socket.on('connect', () => socket.end('GET /raw HTTP/1.0\r\n\r\n'));
socket.on('data', () => { process.exitCode = 0; });
socket.on('error', () => { process.exitCode = 3; });
`);
  assert.notEqual((await pin.run(`'${process.execPath}' '${rawScript}'`, {reject: false, timeout: 4000})).exitCode, 0);
  // Neither proxy protocol may turn a connection grant into an opaque tunnel.
  assert.notEqual((await pin.run(`${curl} --proxytunnel -x "$HTTP_PROXY" '${httpOrigin}/opaque'`, {reject: false, timeout: 6000})).exitCode, 0);
  assert.notEqual((await pin.run(`${curl} --proxy "socks5h://\${HTTP_PROXY#http://}" '${httpOrigin}/socks'`, {reject: false, timeout: 6000})).exitCode, 0);
});
