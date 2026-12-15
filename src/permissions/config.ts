import {getConfigStores} from '../config/utilities.ts';
import {mergePermissionRules, type PermissionRule} from '../config/permissions.ts';

export type PermissionScope = 'global' | 'project';
export type {PermissionRule, PermissionAction} from '../config/permissions.ts';

export class PermissionConfig {
  private global: PermissionRule[] = [];
  private project: PermissionRule[] = [];
  private readonly stores: ReturnType<typeof getConfigStores>;

  /**
   * Uses Safety Pin's existing scope files instead of maintaining a second configuration format.
   */
  constructor(cwd: string) {
    this.stores = getConfigStores(cwd);
  }

  /**
   * Activates policy only after both scope files validate successfully.
   */
  async reload(): Promise<void> {
    const [global, project] = await Promise.all([this.stores.globalStore.load(), this.stores.projectStore.load()]);
    this.global = global.permissions?.commands ?? [];
    this.project = project.permissions?.commands ?? [];
  }

  /**
   * Keeps global denials available independently of longest-selector resolution.
   */
  getScopedRules(scope: PermissionScope): PermissionRule[] {
    return structuredClone(scope === 'global' ? this.global : this.project);
  }

  /**
   * Resolves identical selectors without allowing project overrides to erase global denials.
   */
  getEffectiveRules(): PermissionRule[] {
    return mergePermissionRules({commands: this.global}, {commands: this.project});
  }
}
