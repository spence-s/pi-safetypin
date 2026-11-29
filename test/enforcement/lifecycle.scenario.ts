import process from 'node:process';
import assert from 'node:assert/strict';
import {
  access,
  mkdir,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {SandboxManager} from '@anthropic-ai/sandbox-runtime';
import {getSafetyPin} from '../../src/api.ts';
import {SafetyPin} from '../../src/safety-pin.ts';
import {runtime} from '../fixtures/runtime.ts';
/**
 * Checks real filesystem and subprocess boundaries without interpreting diagnostics as enforcement.
 */
void test('real SRT lifecycle, filesystem, environment, and command integration', {timeout: 90_000}, async t => {
  const inactive = new SafetyPin('.', {});
  assert.throws(() => inactive.getEnvironment(), /not started/v);
  await assert.rejects(inactive.run('true', {timeout: 5000}), /not started/v);
  await assert.rejects(inactive.spawn('true', {timeout: 5000}), /not started/v);
  await assert.rejects(getSafetyPin({config: {}, overrides: {}} as never), /either/v);
  const {pin, cwd, root, cleanup} = await runtime(t);
  /**
   * Literal paths exercise shell quoting without turning fixture names into commands.
   */
  const quote = (path: string) => `'${path.replaceAll('\'', '\'"\'"\'')}'`;
  const scratch = pin.getEnvironment().scratchPath;
  assert.equal(await getSafetyPin(), pin);
  await assert.rejects(getSafetyPin({config: {}}), /already active/v);
  await assert.rejects(getSafetyPin({overrides: {}}), /already active/v);
  await assert.rejects(new SafetyPin(cwd, {}).start(), /already active/v);
  assert.equal(SafetyPin.active, pin);
  const snapshot = pin.getEnvironment();
  snapshot.filesystem.allowWrite.length = 0;
  assert.ok(pin.getEnvironment().filesystem.allowWrite.includes(cwd));
  const previousEnv = process.env.SAFETYPIN_HOST_SECRET;
  process.env.SAFETYPIN_HOST_SECRET = 'synthetic-host-secret';
  t.after(() => {
    if (previousEnv === undefined) {
      delete process.env.SAFETYPIN_HOST_SECRET;
    } else {
      process.env.SAFETYPIN_HOST_SECRET = previousEnv;
    }
  });
  // eslint-disable-next-line no-template-curly-in-string -- Shell parameter expansion is deliberately literal.
  const env = await pin.run('printf "%s\\n" "$HOME" "$TMPDIR" "$CLAUDE_CODE_TMPDIR" "${SAFETYPIN_HOST_SECRET-unset}"', {timeout: 5000, reject: true});
  assert.deepEqual(env.stdout.split('\n'), [homedir(), scratch, scratch, 'unset']);
  await pin.run(`printf workspace > ${quote(join(cwd, 'file \' with spaces'))}; printf scratch > "$TMPDIR/allowed"`, {timeout: 5000});
  assert.equal(await readFile(join(cwd, 'file \' with spaces'), 'utf8'), 'workspace');
  assert.equal(await readFile(join(scratch, 'allowed'), 'utf8'), 'scratch');
  const outside = join(root, 'outside');
  await mkdir(outside);
  const deniedWrite = await pin.run(`printf forbidden > ${quote(join(outside, 'blocked'))}`, {timeout: 5000, reject: false});
  assert.notEqual(deniedWrite.exitCode, 0);
  await assert.rejects(access(join(outside, 'blocked')), {code: 'ENOENT'});
  await symlink(outside, join(cwd, 'escape'));
  const symlinkWrite = await pin.run(`printf forbidden > ${quote(join(cwd, 'escape', 'blocked'))}`, {timeout: 5000, reject: false});
  assert.notEqual(symlinkWrite.exitCode, 0);
  await assert.rejects(access(join(outside, 'blocked')), {code: 'ENOENT'});
  const output = await pin.run('printf output; printf error >&2; exit 7', {timeout: 5000, reject: false});
  assert.equal(output.stdout, 'output');
  assert.equal(output.stderr, 'error');
  assert.equal(output.exitCode, 7);
  // Shell startup can emit OS denials even when the requested command works.
  assert.ok(output.denials.every(denial => denial.commandId === output.commandId));
  await assert.rejects(pin.run('exit 7', {timeout: 5000}), error => error instanceof Error && 'exitCode' in error && error.exitCode === 7);
  const {process: stream} = await pin.spawn('printf first; sleep 0.1; printf second', {timeout: 5000, buffer: false});
  let streamed = '';
  stream.stdout.on('data', chunk => {
    streamed += String(chunk);
  });
  await stream;
  assert.equal(streamed, 'firstsecond');
  const timed = await pin.run('sleep 30', {timeout: 150, reject: false, forceKillAfterDelay: 100});
  assert.equal(timed.timedOut, true);
  const controller = new AbortController();
  const {process: long} = await pin.spawn('sleep 30 & echo $!; wait', {
    timeout: 5000, cancelSignal: controller.signal, reject: false, forceKillAfterDelay: 100,
  });
  let descendant = 0;
  try {
    descendant = await new Promise<number>((resolve, reject) => {
      long.stdout.once('data', chunk => {
        resolve(Number(String(chunk).trim()));
      });
      void long.then(() => {
        reject(new Error('Child exited before reporting its descendant PID'));
      }, reject);
    });
    assert.ok(descendant > 0);
    await assert.rejects(pin.stop(), /commands to finish/v);
  } finally {
    controller.abort();
    await long;
  }

  assert.equal((await long).isCanceled, true);
  // kill -0 observes the child from the sandbox rather than trusting the shell's exit status.
  assert.notEqual((await pin.run(`kill -0 ${descendant}`, {timeout: 5000, reject: false})).exitCode, 0);
  await pin.run(`rg --files -- ${quote(cwd)}`, {timeout: 3000});
  const explicitSearch = await pin.run(`rg workspace -- ${quote(join(cwd, 'file \' with spaces'))}`, {timeout: 3000});
  assert.equal(explicitSearch.stdout, 'workspace');
  // Pathless rg reads piped stdin; closing it is essential, independently of sandbox policy.
  const {process: pathlessSearch} = await pin.spawn('rg workspace', {stdin: 'pipe', timeout: 3000});
  pathlessSearch.stdin.end('workspace\n');
  assert.equal((await pathlessSearch).stdout, 'workspace');
  await pin.stop();
  assert.equal(SafetyPin.active, undefined);
  await assert.rejects(access(scratch), {code: 'ENOENT'});
  await assert.rejects(pin.run('true', {timeout: 5000}), /not started/v);
  const restricted = join(root, 'restricted');
  const exception = join(restricted, 'exception');
  await mkdir(exception, {recursive: true});
  await writeFile(join(restricted, 'secret'), 'synthetic-secret');
  await writeFile(join(exception, 'readable'), 'exception');
  await writeFile(join(cwd, 'locked'), 'original');
  const second = new SafetyPin(cwd, {
    sandbox: {
      isolatedHome: true, filesystem: {
        allowWrite: [cwd], denyWrite: [join(cwd, 'locked')], denyRead: [restricted], allowRead: [exception],
      },
    },
  });
  await second.start();
  cleanup.push(async () => second.stop());
  assert.equal((await second.run('printf %s "$HOME"', {timeout: 5000, reject: true})).stdout, second.getEnvironment().scratchPath);
  assert.notEqual((await second.run(`cat ${quote(join(restricted, 'secret'))}`, {timeout: 5000, reject: false})).exitCode, 0);
  assert.equal((await second.run(`cat ${quote(join(exception, 'readable'))}`, {timeout: 5000, reject: true})).stdout, 'exception');
  await symlink(join(restricted, 'secret'), join(cwd, 'secret-link'));
  assert.notEqual((await second.run(`cat ${quote(join(cwd, 'secret-link'))}`, {timeout: 5000, reject: false})).exitCode, 0);
  assert.notEqual((await second.run(`printf changed > ${quote(join(cwd, 'locked'))}`, {timeout: 5000, reject: false})).exitCode, 0);
  assert.equal(await readFile(join(cwd, 'locked'), 'utf8'), 'original');
  await second.stop();
  const before = (await readdir(tmpdir())).filter(name => name.startsWith('sloppi-v2-')).toSorted();
  // Inject startup failure, not enforcement, to deterministically check ownership rollback.
  const initialize = t.mock.method(SandboxManager, 'initialize', async () => {
    throw new Error('synthetic startup failure');
  });
  const invalid = new SafetyPin(cwd, {});
  await assert.rejects(invalid.start(), /synthetic startup failure/v);
  initialize.mock.restore();
  assert.equal(SafetyPin.active, undefined);
  assert.deepEqual((await readdir(tmpdir())).filter(name => name.startsWith('sloppi-v2-')).toSorted(), before);
  const firstOwner = new SafetyPin(cwd, {});
  const nextOwner = new SafetyPin(cwd, {});
  const [firstStart, nextStart] = await Promise.allSettled([firstOwner.start(), nextOwner.start()]);
  cleanup.push(async () => firstOwner.stop());
  assert.equal(firstStart.status, 'fulfilled');
  assert.equal(nextStart.status, 'rejected');
  await nextOwner.stop();
  assert.equal(SafetyPin.active, firstOwner);
  await firstOwner.stop();
  await firstOwner.stop();
});
