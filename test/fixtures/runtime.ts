import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import type {TestContext} from 'node:test';
import {getSafetyPin} from '../../src/api.ts';
import type {Config} from '../../src/config/index.ts';
/**
 * Each scenario owns disposable paths and one real SRT instance; startup errors are test failures.
 */
export async function runtime(t: TestContext, config: Config = {}) {
  assertUnsandboxed();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'safetypin-enforcement-')));
  const cleanup: Array<() => Promise<unknown>> = [async () => rm(root, {recursive: true, force: true})];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const release of cleanup.toReversed()) {
      try {
        await release();
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, 'Runtime fixture cleanup failed');
    }
  });
  const cwd = join(root, 'project with \' quotes');
  await mkdir(cwd);
  const pin = await getSafetyPin({cwd, config: {sandbox: {...config.sandbox, filesystem: {allowWrite: [cwd], ...config.sandbox?.filesystem}}}});
  cleanup.push(async () => pin.stop());
  await pin.start();
  return {
    root, cwd, pin, cleanup,
  };
}

/**
 * Nested sandboxes can give false results or fail before the actual policy is exercised.
 */
export function assertUnsandboxed() {
  if (process.env.CLAUDE_CODE_TMPDIR?.includes('sloppi-v2-')) {
    throw new Error('Run npm run test:enforcement from an unsandboxed terminal or CI, not an active Safety Pin sandbox.');
  }
}
