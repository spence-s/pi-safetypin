import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ExtensionAPI, ToolDefinition} from '@earendil-works/pi-coding-agent';
import {SafetyPin} from '../src/safety-pin.ts';
import {SafetyPinTools} from '../src/tools/index.ts';
/**
 * Tests the registered execution boundary independently of best-effort OS diagnostics.
 */
void test('registered tools preserve output and errors while attaching escaped, deduplicated diagnostics', async t => {
  const pin = new SafetyPin('.', {});
  const tools: ToolDefinition[] = [];
  const pi = {
    registerTool(tool: ToolDefinition) {
      tools.push(tool);
    },
  } as unknown as ExtensionAPI;
  const managed = new SafetyPinTools(pi, '.', pin);
  const result: {content: Array<{type: 'text'; text: string}>; details: {exitCode: number}; structuredContent: unknown; isError: boolean} = {
    isError: true, content: [{type: 'text' as const, text: 'partial output'}], details: {exitCode: 7}, structuredContent: {output: 'partial output', exit_code: 7},
  };
  const failure = new Error('synthetic failure');
  let isThrown = false;
  const execute = async () => {
    if (isThrown) {
      throw failure;
    }

    return result;
  };

  t.mock.getter(managed, 'bash', () => ({...managed.read, name: 'bash', execute}));
  managed.register();
  assert.deepEqual(tools.map(tool => tool.name), ['read', 'write', 'edit', 'bash', 'find', 'ls', 'grep']);
  assert.ok(tools.every(tool => tool.defaultActive === false));
  const bash = tools.find(tool => tool.name === 'bash')!;
  const denials = [{commandId: 'synthetic', line: 'blocked synthetic-secret\n\u{1B}[31m', timestamp: new Date()}];
  let isObserved = false;
  t.mock.method(pin, 'observeDenials', async <T>(operation: () => Promise<T>) => ({result: await operation(), denials: isObserved ? [...denials, ...denials] : []}));
  assert.equal(await bash.execute('id', {command: 'ignored'}, undefined, undefined, {} as never), result);
  isThrown = true;
  await assert.rejects(bash.execute('id', {command: 'ignored'}, undefined, undefined, {} as never), error => error === failure);
  isThrown = false;
  isObserved = true;
  const completed = await bash.execute('id', {command: 'ignored'}, undefined, undefined, {} as never);
  assert.deepEqual(completed.details, result.details);
  assert.deepEqual(completed.content[0], result.content[0]);
  const note = completed.content.at(-1);
  assert.equal(note?.type, 'text');
  assert.notEqual(note, undefined);
  assert.ok('text' in note);
  assert.equal(note.text.split('synthetic-secret').length, 2);
  assert.ok(note.text.includes(String.raw`\n\u001b`));
  assert.ok(!note.text.includes('\u{1B}'));
  assert.match(note.text, /may contain sensitive/v);
  assert.match(note.text, /Do not repeat the blocked operation unchanged/v);
  assert.deepEqual(completed.structuredContent, {exit_code: 7, output: `partial output\n\n${note.text}`});
  assert.equal(completed.isError, true);
  for (const structured of ['string output', {type: 'image', data: 'synthetic bytes', note: 'image note'}]) {
    result.structuredContent = structured;
    const next = await bash.execute('id', {command: 'ignored'}, undefined, undefined, {} as never);
    assert.deepEqual(next.structuredContent, typeof structured === 'string' ? `string output\n\n${note.text}` : {...structured, note: `image note\n\n${note.text}`});
  }

  isThrown = true;
  await assert.rejects(bash.execute('id', {command: 'ignored'}, undefined, undefined, {} as never), error => {
    assert.ok(error instanceof Error);
    assert.equal(error.cause, failure);
    assert.match(error.message, /synthetic failure/v);
    assert.match(error.message, /observed blocked operations/v);
    return true;
  });
});
