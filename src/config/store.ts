import {randomUUID} from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import {dirname} from 'node:path';
import {parseConfig, type Config} from './schema.ts';

export type {Config} from './schema.ts';

export class ConfigStore {
  path: string;
  config: Config = {};

  /**
   * Gives each store one file so saving cannot mix global and project settings.
   */
  constructor(path: string) {
    this.path = path;
  }

  /**
   * Keeps ambiguous same-scope destinations out of settings without rejecting cross-scope overlap.
   */
  async load(): Promise<Config> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.path, 'utf8'));
      const config = parseConfig(parsed);
      const destinations = config.sandbox?.network?.map(rule => rule.destination) ?? [];
      if (new Set(destinations).size !== destinations.length) {
        throw new Error(`Duplicate network destinations in ${this.path}. Combine request alternatives in one rule.`);
      }

      this.config = config;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }

      this.config = {};
    }

    return this.config;
  }

  /**
   * Validates before atomic replacement so an interrupted save cannot leave a partial security policy.
   */
  async save(): Promise<void> {
    const config = parseConfig(this.config);
    const destinations = config.sandbox?.network?.map(rule => rule.destination) ?? [];
    if (new Set(destinations).size !== destinations.length) {
      throw new Error(`Duplicate network destinations in ${this.path}. Combine request alternatives in one rule.`);
    }

    await mkdir(dirname(this.path), {recursive: true});
    let isSymlink = false;
    try {
      const entry = await lstat(this.path);
      isSymlink = entry.isSymbolicLink();
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }
    }

    // Preserve existing config symlinks; refuse dangling links instead of replacing them.
    const destination = isSymlink ? await realpath(this.path) : this.path;
    const temporaryPath = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(config, undefined, 2)}\n`, {mode: 0o600});
      await rename(temporaryPath, destination);
    } finally {
      await rm(temporaryPath, {force: true});
    }
  }
}
