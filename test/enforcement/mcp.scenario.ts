import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {createSandboxMcpTransport} from '../../src/mcp.ts';
import {SafetyPin} from '../../src/safety-pin.ts';
import {runtime} from '../fixtures/runtime.ts';
/**
 * A tiny line server checks framing, literal arguments, explicit credentials, and shared ownership.
 */
void test('MCP stdio round-trip, validation, stdin closure, and cancellation', {timeout: 45_000}, async t => {
  const {pin, cwd, cleanup} = await runtime(t);
  const script = join(cwd, 'server \' quoted.mjs');
  const marker = join(cwd, 'stdin-closed');
  await writeFile(script, String.raw`
import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
const lines = createInterface({input: process.stdin});
lines.on('line', line => {
 const request = JSON.parse(line);
 const result = {
  value: request.params, env: process.env.EXPLICIT,
  absent: process.env.SAFETYPIN_HOST_SECRET ?? null, args: process.argv.slice(2),
 };
 process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: request.id, result}) + '\n');
});
lines.on('close', () => { writeFileSync(${JSON.stringify(marker)}, 'closed'); });
`);
  const previous = process.env.SAFETYPIN_HOST_SECRET;
  process.env.SAFETYPIN_HOST_SECRET = 'synthetic-host-secret';
  t.after(() => {
    if (previous === undefined) {
      delete process.env.SAFETYPIN_HOST_SECRET;
    } else {
      process.env.SAFETYPIN_HOST_SECRET = previous;
    }
  });
  const argument = 'literal \' ; $(echo not-executed)';
  const transport = createSandboxMcpTransport(pin, {
    command: process.execPath, args: [script, argument], cwd, env: {EXPLICIT: 'synthetic \' credential'},
  });
  cleanup.push(async () => transport.close());
  const reply = Promise.withResolvers<unknown>();
  transport.onMessage(reply.resolve);
  transport.onError(reply.reject);
  const timer = setTimeout(() => {
    reply.reject(new Error('MCP reply timed out'));
  }, 10_000);
  t.after(() => {
    clearTimeout(timer);
  });
  await transport.start();
  await transport.send({
    jsonrpc: '2.0', id: 1, method: 'echo', params: {value: 'hello\nworld'},
  });
  assert.deepEqual(await reply.promise, {
    jsonrpc: '2.0', id: 1, result: {
      value: {value: 'hello\nworld'}, env: 'synthetic \' credential', absent: null, args: [argument],
    },
  });
  await transport.close();
  assert.equal(await readFile(marker, 'utf8'), 'closed');
  assert.equal(SafetyPin.active, pin);
  assert.equal((await pin.run('printf owner', {timeout: 3000})).stdout, 'owner');
  for (const options of [{command: ''}, {command: process.execPath, env: {'BAD-NAME': 'value'}}, {command: process.execPath, env: {VALID: 'bad\0value'}}]) {
    const invalid = createSandboxMcpTransport(pin, options);
    await assert.rejects(invalid.start(), /required|Invalid MCP environment/v);
    await invalid.close();
  }

  await writeFile(script, 'process.stdin.resume(); setInterval(() => {}, 1000);');
  const stubborn = createSandboxMcpTransport(pin, {command: process.execPath, args: [script]});
  cleanup.push(async () => stubborn.close());
  await stubborn.start();
  await stubborn.close();
  assert.equal(SafetyPin.active, pin);
});
