import {realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';
import type {Config} from './schema.ts';

/**
 * Grants workspace, skills, and required runtime files without exposing the rest of home.
 */
export async function getDefaultConfig(cwd: string): Promise<Config> {
  cwd = resolve(cwd);
  const home = homedir();
  const runtimeVendor = fileURLToPath(new URL('../vendor', import.meta.resolve('@anthropic-ai/sandbox-runtime')));
  const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(home, '.pi', 'agent');
  const skillPaths = [
    resolve(agentDir, 'skills'),
    resolve(agentDir, 'git'),
    resolve(agentDir, 'npm'),
    join(home, '.agents', 'skills'),
  ];
  const resolvedSkillPaths = await Promise.all(skillPaths.map(
    /**
     * Missing skill directories are normal; other resolution failures must remain visible.
     */
    async path => {
      try {
        return await realpath(path);
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
          throw error;
        }

        return path;
      }
    },
  ));

  return {
    sandbox: {
      isolatedHome: false,
      network: [],
      filesystem: {
        allowRead: [...new Set([
          cwd,
          ...skillPaths,
          ...resolvedSkillPaths,
          ...(process.platform === 'darwin' ? [join(home, '.CFUserTextEncoding')] : []),
          // Linux executes the bundled seccomp helper inside the sandbox, even for installs under home.
          ...(process.platform === 'linux' ? [runtimeVendor] : []),
        ])],
        allowWrite: [cwd],
        denyRead: cwd === home ? [] : [home],
        denyWrite: [],
      },
    },
  };
}
