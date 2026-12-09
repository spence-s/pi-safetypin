import process from 'node:process';
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {getKeybindings, type TUI} from '@earendil-works/pi-tui';
import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {ConfigStore, getConfigStores, parseConfig} from '../src/config/index.ts';
import {showNetworkAccess} from '../src/ui/screens/network-access/index.ts';
import {showFileSystemAccess} from '../src/ui/screens/filesystem-access/index.ts';
import {editLocation} from '../src/ui/screens/filesystem-access/edit-location.ts';
import {inputValues} from '../src/ui/screens/network-access/input-values.ts';
/**
 * Scripted responses exercise the real screen loops and file stores without a terminal.
 */
void test('network editor saves only completed edits, retains blocked filters, and confirms removal', {timeout: 15_000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-settings-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const previousEnv = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(() => {
    if (previousEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousEnv;
    }
  });
  const {globalStore, projectStore} = getConfigStores(root);
  globalStore.config = parseConfig({sandbox: {network: ['global.example']}});
  await globalStore.save();
  const originalGlobal = await readFile(globalStore.path, 'utf8');
  const pages: Array<string | undefined> = [];
  const inputs: Array<string | undefined> = [];
  const confirmations: boolean[] = [];
  const notices: string[] = [];
  const ctx = {
    cwd: root, mode: 'tui', ui: {
      async custom() {
        assert.ok(pages.length > 0, 'unexpected page');
        return pages.shift();
      },
      async input() {
        assert.ok(inputs.length > 0, 'unexpected input');
        return inputs.shift();
      },
      async select() {
        return 'Block';
      },
      async confirm() {
        assert.ok(confirmations.length > 0);
        return confirmations.shift();
      },
      notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionCommandContext;
  pages.push('add', 'Local', undefined, undefined);
  inputs.push('new.example');
  await showNetworkAccess(ctx);
  assert.deepEqual(await projectStore.load(), {});
  pages.push('add', 'Local', 'access', 'filters', 'add', 'methods', 'get', undefined, undefined, undefined, undefined);
  inputs.push('bad.example/path', 'new.example');
  await showNetworkAccess(ctx);
  assert.equal(notices.filter(message => message.includes('without credentials')).length, 1);
  let rule = (await projectStore.load()).sandbox?.network?.[0];
  assert.equal(rule?.access, 'block');
  assert.deepEqual(rule?.requests, [{methods: ['GET']}]);
  assert.equal(await readFile(globalStore.path, 'utf8'), originalGlobal);
  pages.push('https://new.example', 'filters', '0', 'remove', undefined, undefined, undefined);
  await showNetworkAccess(ctx);
  rule = (await projectStore.load()).sandbox?.network?.[0];
  assert.equal(rule?.access, 'block');
  assert.equal(rule.requests, undefined);
  pages.push('https://new.example', 'remove', 'remove', undefined);
  confirmations.push(false, true);
  await showNetworkAccess(ctx);
  assert.deepEqual((await projectStore.load()).sandbox?.network, []);
  assert.equal(await readFile(globalStore.path, 'utf8'), originalGlobal);
  const savedBytes = await readFile(projectStore.path, 'utf8');
  const saveFailure = t.mock.method(ConfigStore.prototype, 'save', async () => {
    throw new Error('synthetic write failure');
  });
  pages.push('add', 'Local', 'access', undefined, undefined);
  inputs.push('failed.example');
  await showNetworkAccess(ctx);
  saveFailure.mock.restore();
  assert.equal(await readFile(projectStore.path, 'utf8'), savedBytes);
  assert.ok(notices.some(message => message.startsWith('Could not save network settings:')));
  assert.equal(pages.length, 0);
  assert.equal(inputs.length, 0);
  assert.equal(confirmations.length, 0);

  // A file in place of a directory reliably rejects loads even as an elevated CI user.
  await rm(join(root, '.pi'), {recursive: true});
  await writeFile(join(root, '.pi'), 'not a directory');
  pages.push(undefined);
  await showNetworkAccess(ctx);
  assert.ok(notices.some(message => message.startsWith('Network settings:')));
});
/**
 * Comma-separated editing must preserve exact header values rather than trim credentials.
 */
void test('quoted values retry malformed input and preserve commas and whitespace', async () => {
  const responses = ['"unterminated', String.raw`"a,b", " spaced ", "a\"b", plain`];
  const notices: string[] = [];
  const ctx = {
    ui: {
      async custom() {
        return responses.shift();
      }, notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionCommandContext;
  assert.deepEqual(await inputValues(ctx, 'synthetic values', ['a,b', ' spaced ']), ['a,b', ' spaced ', 'a"b', 'plain']);
  assert.equal(notices.length, 1);
  assert.equal(await inputValues(ctx, 'cancel', []), undefined);
});
/**
 * Filesystem editing must persist only the chosen scope and leave navigation write-free.
 */
void test('filesystem screen saves, cancels, removes, and reports failed writes', {timeout: 15_000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-filesystem-ui-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const previousEnv = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(() => {
    if (previousEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousEnv;
    }
  });
  const {globalStore, projectStore} = getConfigStores(root);
  globalStore.config = {sandbox: {filesystem: {denyWrite: [join(root, 'global')]}}};
  await globalStore.save();
  const original = await readFile(globalStore.path, 'utf8');
  const pages: Array<string | undefined> = ['', 'folder with spaces', 'Read/Write', 'Local · This project', undefined];
  const notices: string[] = [];
  const ctx = {
    cwd: root, mode: 'tui', ui: {
      async custom() {
        assert.ok(pages.length > 0);
        return pages.shift();
      },
      notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionCommandContext;
  await showFileSystemAccess(ctx);
  assert.deepEqual((await projectStore.load()).sandbox?.filesystem?.allowWrite, [join(root, 'folder with spaces')]);
  const saved = await readFile(projectStore.path, 'utf8');
  pages.push('', 'cancelled', undefined, undefined);
  await showFileSystemAccess(ctx);
  assert.equal(await readFile(projectStore.path, 'utf8'), saved);
  pages.push(JSON.stringify(join(root, 'folder with spaces')), 'Remove rule', undefined);
  await showFileSystemAccess(ctx);
  assert.deepEqual((await projectStore.load()).sandbox?.filesystem?.allowWrite, []);
  assert.equal(await readFile(globalStore.path, 'utf8'), original);
  const beforeFailure = await readFile(projectStore.path, 'utf8');
  const saveFailure = t.mock.method(ConfigStore.prototype, 'save', async () => {
    throw new Error('synthetic write failure');
  });
  pages.push('', 'failed', 'Read/Write', 'Local · This project');
  await showFileSystemAccess(ctx);
  saveFailure.mock.restore();
  assert.equal(await readFile(projectStore.path, 'utf8'), beforeFailure);
  assert.ok(notices.some(message => message.includes('synthetic write failure')));
  assert.equal(pages.length, 0);
  await rm(join(root, '.pi'), {recursive: true});
  await writeFile(join(root, '.pi'), 'not a directory');
  await showFileSystemAccess(ctx);
  assert.ok(notices.some(message => message.startsWith('Filesystem settings:')));
});

/**
 * Drives the real path editor so completion cannot change literal paths or prevent new entries.
 */
void test('filesystem path input completes files and directories and permits new paths', {timeout: 5000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-path-completion-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  await mkdir(join(root, 'folder with spaces'));
  await writeFile(join(root, 'folder with spaces', 'file[1].txt'), '');
  const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
  };
  for (const prefix of ['folder with sp', `${root}/folder with sp`]) {
    let isPrompt = true;
    const ctx = {
      cwd: root,
      ui: {
        async custom(factory: Parameters<ExtensionCommandContext['ui']['custom']>[0]) {
          if (!isPrompt) {
            return undefined;
          }

          isPrompt = false;
          let submitted: unknown;
          let rendered: (() => void) | undefined;
          const tui = {
            terminal: {rows: 40, columns: 200},
            requestRender() {
              rendered?.();
            },
          } as unknown as TUI;
          const component = await factory(tui, theme as never, getKeybindings() as never, value => {
            submitted = value;
          });
          assert.ok(component.handleInput);
          component.handleInput(prefix);
          let pending = Promise.withResolvers<void>();
          rendered = () => {
            if (component.render(200).join('\n').includes('folder with spaces/')) {
              pending.resolve();
            }
          };

          component.handleInput('\t');
          await pending.promise;
          component.handleInput('file[');
          pending = Promise.withResolvers<void>();
          rendered = () => {
            if (component.render(200).join('\n').includes('file[1].txt')) {
              pending.resolve();
            }
          };

          component.handleInput('\t');
          await pending.promise;
          component.handleInput('\r');
          assert.equal(submitted, `${prefix.startsWith('/') ? `${root}/` : ''}folder with spaces/file[1].txt`);
          return submitted;
        },
      },
    } as unknown as ExtensionCommandContext;
    assert.equal(await editLocation(ctx, '', new Map(), []), undefined);
  }
});
