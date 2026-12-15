import process from 'node:process';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {access, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {SandboxManager} from '@anthropic-ai/sandbox-runtime';
import type {ExtensionAPI, ToolDefinition} from '@earendil-works/pi-coding-agent';
import extension from '../../src/extension.ts';
import {getConfigStores} from '../../src/config/index.ts';
import {SafetyPin} from '../../src/safety-pin.ts';
import {runtime} from '../fixtures/runtime.ts';
/**
 * Dispatches every registered lifecycle handler so permission gating and all seven tool contracts coexist.
 */
void test('Pi extension tools, live prompt, denial attribution, and shutdown', {timeout: 90_000}, async t => {
  const {pin, cwd, root, cleanup} = await runtime(t, {sandbox: {network: [{destination: 'https://synthetic.example', access: 'allow', requests: [{methods: ['GET'], headers: {'x-token': ['synthetic-secret']}}]}]}});
  // Extension owns startup; retire the fixture owner before emitting session_start.
  await pin.stop();
  const previousAgent = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(() => {
    if (previousAgent === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgent;
    }
  });
  const {projectStore} = getConfigStores(cwd);
  projectStore.config = {sandbox: {network: [{destination: 'https://synthetic.example', access: 'allow', requests: [{methods: ['GET'], headers: {'x-token': ['synthetic-secret']}}]}]}};
  await projectStore.save();
  const tools = new Map<string, ToolDefinition>();
  const events = new Map<string, (...args: never[]) => unknown>();
  const commands: string[] = [];
  const pi = {
    /**
     * Preserves registration order instead of silently replacing earlier permission lifecycle handlers.
     */
    on(name: string, listener: (...args: never[]) => unknown) {
      const previous = events.get(name);
      events.set(name, async (...args: never[]) => {
        await previous?.(...args);
        return listener(...args);
      });
    },
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    registerCommand(name: string) {
      commands.push(name);
    },
    getActiveTools() {
      return ['read', 'bash'];
    },
  } as unknown as ExtensionAPI;
  extension(pi);
  assert.deepEqual(commands, ['safetypin']);
  await events.get('session_start')!({} as never, {cwd} as never);
  const active = SafetyPin.active!;
  cleanup.push(async () => active.stop());
  assert.equal(tools.size, 7);
  assert.ok(tools.values().every(tool => tool.defaultActive === false));
  const executionContext = {cwd};
  /**
   * Calls the registered wrapper, not its uninstrumented operations getter.
   */
  const execute = async (name: string, parameters: Record<string, unknown>) => tools.get(name)!.execute(`test-${name}`, parameters, AbortSignal.timeout(10_000), undefined, executionContext as never);
  const path = 'sample \' quoted.txt';
  await execute('write', {path, content: 'before\nneedle\nafter\n'});
  const read = await execute('read', {path});
  assert.match(JSON.stringify(read), /needle/v);
  await execute('edit', {path, edits: [{oldText: 'needle', newText: 'changed'}]});
  assert.equal(await readFile(join(cwd, path), 'utf8'), 'before\nchanged\nafter\n');
  assert.match(JSON.stringify(await execute('ls', {path: '.'})), /sample/v);
  assert.match(JSON.stringify(await execute('find', {pattern: '*.txt', path: '.'})), /sample/v);
  assert.match(JSON.stringify(await execute('grep', {pattern: 'changed', path: join(cwd, path), context: 1})), /changed/v);
  const bash = await execute('bash', {command: 'printf output; printf error >&2; exit 7'});
  assert.match(JSON.stringify(bash), /output/v);
  assert.match(JSON.stringify(bash), /7/v);
  await assert.rejects(execute('read', {path: 'missing'}), /ENOENT|not found/v);
  const options: {
    selectedTools: string[];
    sections: Record<string, string>;
  } = {selectedTools: ['grep'], sections: {}};
  await events.get('before_agent_start')!({systemPromptOptions: options} as never, {cwd} as never);
  const prompt = options.sections.safety_pin!;
  assert.match(prompt, /sandboxed tools: grep/v);
  assert.ok(prompt.includes(active.getEnvironment().scratchPath));
  assert.ok(prompt.includes(cwd));
  assert.ok(prompt.includes('HOME'));
  assert.ok(prompt.includes('x-token'));
  assert.ok(!prompt.includes('synthetic-secret'));
  projectStore.config = {sandbox: {network: []}};
  await projectStore.save();
  options.sections = {};
  await events.get('before_agent_start')!({systemPromptOptions: options} as never, {cwd} as never);
  assert.equal(options.sections.safety_pin, prompt, 'saved settings must not change live policy');
  const store = SandboxManager.getSandboxViolationStore();
  const subscribe = store.subscribe.bind(store);
  let listeners = 0;
  t.mock.method(store, 'subscribe', (listener: Parameters<typeof store.subscribe>[0]) => {
    listeners++;
    const unsubscribe = subscribe(listener);
    return () => {
      listeners--;
      unsubscribe();
    };
  });
  store.addViolation({line: 'old event', timestamp: new Date(), encodedCommand: Buffer.from('old').toString('base64')});
  /**
   * Synthetic observations verify attribution deterministically; enforcement is tested separately.
   */
  const operation = async (label: string) => active.observeDenials(async () => {
    const {process: child, commandId} = await active.spawn('printf harmless', {timeout: 3000});
    store.addViolation({line: label, timestamp: new Date(), encodedCommand: Buffer.from(commandId).toString('base64')});
    store.addViolation({line: 'unattributed', timestamp: new Date()});
    await child;
    return label;
  });
  const [first, second] = await Promise.all([operation('first'), operation('second')]);
  // Assert synthetic attribution independently of incidental OS startup denials.
  const synthetic = new Set(['first', 'second', 'old event', 'unattributed']);
  assert.deepEqual(first.denials.map(denial => denial.line).filter(line => synthetic.has(line)), ['first']);
  assert.deepEqual(second.denials.map(denial => denial.line).filter(line => synthetic.has(line)), ['second']);
  assert.equal(listeners, 0);
  const failure = new Error('synthetic-operation-failure');
  await assert.rejects(active.observeDenials(async () => {
    throw failure;
  }), error => error === failure);
  assert.equal(listeners, 0);
  const scratch = active.getEnvironment().scratchPath;
  await events.get('session_shutdown')!({} as never, {} as never);
  assert.equal(SafetyPin.active, undefined);
  await assert.rejects(access(scratch), {code: 'ENOENT'});
});
