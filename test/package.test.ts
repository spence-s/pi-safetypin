import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {execa} from 'execa';
/**
 * Exercises the tarball and Pi's loader so source and compiled entry points cannot hide split ownership.
 */
void test('built package imports, declarations, and Pi entry resolve in a temporary consumer', {timeout: 120_000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-package-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  await writeFile(join(root, 'npmrc'), '');
  await execa('npm', ['pack', '--pack-destination', root], {
    timeout: 60_000, env: {
      npm_config_cache: join(root, 'npm-cache'), npm_config_userconfig: join(root, 'npmrc'), npm_config_update_notifier: 'false', HUSKY: '0',
    },
  });
  const archive = (await readdir(root)).find(name => name.endsWith('.tgz'));
  assert.notStrictEqual(archive, undefined);
  await execa('tar', ['-xf', join(root, archive!), '-C', root], {timeout: 10_000});
  const packed = join(root, 'package');
  const files = await readdir(packed, {recursive: true});
  assert.ok(files.every(path => !/(?:^|\/)(?:v1|v2|test)(?:\/|$)/v.test(path)));
  // Dependencies stay installed offline; the packed module itself must come from the consumer.
  await symlink(resolve('node_modules'), join(packed, 'node_modules'));
  await mkdir(join(root, 'node_modules'));
  await symlink(packed, join(root, 'node_modules', 'pi-safetypin'));
  await symlink(resolve('node_modules/@types'), join(root, 'node_modules', '@types'));
  const manifest = JSON.parse(await readFile(join(packed, 'package.json'), 'utf8')) as {
    exports: {
      '.': {
        types: string;
      };
    };
    pi: {
      extensions: string[];
    };
  };
  assert.ok((await readFile(join(packed, manifest.exports['.'].types), 'utf8')).includes('getSafetyPin'));
  await writeFile(join(root, 'consumer.mjs'), `
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {SandboxManager} from ${JSON.stringify(import.meta.resolve('@anthropic-ai/sandbox-runtime'))};
import {loadExtensions} from ${JSON.stringify(new URL('core/extensions/loader.js', import.meta.resolve('@earendil-works/pi-coding-agent')).href)};
import {getSafetyPin} from 'pi-safetypin';
import {getSafetyPin as getSourceSafetyPin} from './package/src/api.ts';
import extension from ${JSON.stringify(`./package/${manifest.pi.extensions[0]}`)};
assert.equal(typeof getSafetyPin, 'function');
assert.equal(typeof extension, 'function');
const pin = await getSafetyPin({cwd: ${JSON.stringify(root)}, config: {}});
await assert.rejects(pin.run('true'), /not started/);
// Mock only SRT resource startup: this checks ownership, not OS enforcement.
let config;
/**
 * Keeps lifecycle checks offline without starting a nested sandbox.
 */
const initialize = mock.method(SandboxManager, 'initialize', async value => { config = value; });
/**
 * Reflects the exact configuration identity required by Safety Pin startup.
 */
mock.method(SandboxManager, 'getConfig', () => config);
/**
 * Lets shutdown release ownership without touching host sandbox resources.
 */
mock.method(SandboxManager, 'reset', async () => { config = undefined; });
const loaded = await loadExtensions([${JSON.stringify(join(packed, manifest.pi.extensions[0]!))}], ${JSON.stringify(root)});
assert.deepEqual(loaded.errors, []);
assert.equal(loaded.extensions.length, 1);
const loadedExtension = loaded.extensions[0];
/**
 * Dispatches real registered handlers in Pi's registration order.
 */
async function emit(name) {
  for (const handler of loadedExtension.handlers.get(name) ?? []) {
    await handler({type: name}, {cwd: ${JSON.stringify(root)}});
  }
}
try {
  await pin.start();
  assert.equal(await getSourceSafetyPin(), pin);
  await assert.rejects(getSourceSafetyPin({config: {}}), /already active/);
  await emit('session_start');
  assert.equal(await getSafetyPin(), pin);
  assert.equal(initialize.mock.callCount(), 1);
  assert.equal(loadedExtension.tools.size, 7);
  await emit('session_shutdown');
  await assert.rejects(pin.run('true'), /not started/);

  await emit('session_start');
  const extensionPin = await getSafetyPin();
  assert.equal(await getSourceSafetyPin(), extensionPin);
  assert.equal(extensionPin.getEnvironment().cwd, ${JSON.stringify(root)});
  assert.equal(initialize.mock.callCount(), 2);
  await assert.rejects(getSafetyPin({overrides: {}}), /already active/);
  await pin.stop();
  assert.equal(await getSafetyPin(), extensionPin, 'stale owners cannot stop a replacement');
  await emit('session_shutdown');
  await assert.rejects(extensionPin.run('true'), /not started/);
} finally {
  await emit('session_shutdown');
  mock.restoreAll();
}
`);
  await execa(process.execPath, [join(root, 'consumer.mjs')], {timeout: 20_000, env: {PI_CODING_AGENT_DIR: join(root, 'agent')}});
  await writeFile(join(root, 'consumer.mts'), `
import {getSafetyPin, type DenialObservation} from 'pi-safetypin';
const pin = await getSafetyPin({config: {}});
const denial: DenialObservation = {commandId: undefined, line: 'synthetic', timestamp: new Date()};
void pin;
void denial;
`);
  await execa(process.execPath, [
    resolve('node_modules/typescript/bin/tsc'),
    '--noEmit',
    '--module',
    'nodenext',
    '--target',
    'esnext',
    '--skipLibCheck',
    join(root, 'consumer.mts'),
  ], {cwd: root, timeout: 30_000});
});
