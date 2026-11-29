import assert from 'node:assert/strict';
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {execa} from 'execa';
import {getConfigStores} from '../../src/config/index.ts';
import {assertUnsandboxed} from '../fixtures/runtime.ts';
/**
 * Uses the real launcher in fresh processes, preserving bytes rather than parsing MCP twice.
 */
void test('CLI usage, literal arguments, stdio, exit status, signals, and scratch cleanup', {timeout: 60_000}, async t => {
  assertUnsandboxed();
  const temporary = await realpath(tmpdir());
  const before = (await readdir(temporary)).filter(name => name.startsWith('sloppi-v2-')).toSorted();
  const root = await realpath(await mkdtemp(join(temporary, 'safetypin-cli-')));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const cli = resolve('src/cli.ts');
  // Nesting scratch under root exceeds macOS's Unix socket path limit.
  const env = {PI_CODING_AGENT_DIR: join(root, 'agent'), TMPDIR: temporary};
  // CI installs Node under the denied home directory; grant only its binary directory.
  const {projectStore} = getConfigStores(root);
  projectStore.config = {sandbox: {filesystem: {allowRead: [dirname(await realpath(process.execPath))]}}};
  await projectStore.save();
  const usage = await execa(process.execPath, [cli], {
    cwd: root, env, reject: false, timeout: 5000,
  });
  assert.equal(usage.exitCode, 1);
  assert.match(usage.stderr, /Usage:/v);
  const script = join(root, 'server.mjs');
  const argument = 'literal \' ; $(touch unexpected)';
  await writeFile(script, `
import {writeFileSync} from 'node:fs';
writeFileSync('scratch.txt', process.env.TMPDIR);
process.stdin.pipe(process.stdout);
process.stderr.write(JSON.stringify(process.argv.slice(2)));
process.stdin.on('end', () => { process.exitCode = 7; });
`);
  const message = '{"jsonrpc":"2.0","id":1,"method":"hello"}\n';
  const result = await execa(process.execPath, [cli, '--', process.execPath, script, argument], {
    cwd: root, env, input: message, reject: false, stripFinalNewline: false, timeout: 20_000,
  });
  assert.equal(result.exitCode, 7, result.stderr);
  assert.equal(result.stdout, message);
  assert.equal(result.stderr, JSON.stringify([argument]));
  const scratch = await readFile(join(root, 'scratch.txt'), 'utf8');
  await assert.rejects(access(scratch), {code: 'ENOENT'});
  assert.deepEqual((await readdir(temporary)).filter(name => name.startsWith('sloppi-v2-')).toSorted(), before);
  assert.ok(!scratch.includes('undefined'));
  assert.ok(!(await readdir(root)).includes('unexpected'));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const child = execa(process.execPath, [cli, process.execPath, '-e', 'console.log("ready"); setInterval(() => {}, 1000);'], {
      cwd: root, env, reject: false, timeout: 15_000,
    });
    try {
      await new Promise<void>((complete, reject) => {
        child.stdout.once('data', () => {
          complete();
        });
        void child.then(() => {
          reject(new Error('CLI exited before readiness'));
        }, reject);
      });
      child.kill(signal);
      const stopped = await child;
      assert.equal(stopped.exitCode, signal === 'SIGINT' ? 130 : 143);
      assert.deepEqual((await readdir(temporary)).filter(name => name.startsWith('sloppi-v2-')).toSorted(), before);
    } finally {
      child.kill('SIGKILL');
      await Promise.allSettled([child]);
    }
  }
});
