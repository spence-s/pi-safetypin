import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionSelector} from '../../../config/permissions.ts';
import {getConfigStores} from '../../../config/utilities.ts';
import {showCommands} from './commands.ts';
import {addRule} from './add-rule.ts';
import {editRule} from './edit-rule.ts';
import type {PermissionScope} from './utilities.ts';

/**
 * Keeps source scopes separate and reloads after every completed edit to reflect what was actually saved.
 */
export async function showCommandPermissions(ctx: ExtensionCommandContext): Promise<void> {
  if (ctx.mode !== 'tui') {
    return;
  }

  const {globalStore, projectStore} = getConfigStores(ctx.cwd);
  const scopes: PermissionScope[] = [
    {source: 'Global', label: 'Global · All projects', store: globalStore},
    {source: 'Local', label: 'Local · This project', store: projectStore},
  ];
  let selectedId: string | undefined;
  try {
    while (true) {
      await Promise.all(scopes.map(async ({store}) => store.load()));
      const entries = scopes.flatMap(scope => (scope.store.config.permissions?.commands ?? []).map(rule => ({scope, rule})));
      const selection = await showCommands(ctx, entries, selectedId);
      if (selection === undefined) {
        return;
      }

      selectedId = selection;
      if (selection === 'add') {
        selectedId = await addRule(ctx, scopes) ?? selection;
        continue;
      }

      const entry = entries.find(({scope, rule}) => `${scope.source}:${permissionSelector(rule)}` === selection);
      if (entry !== undefined) {
        await editRule(ctx, entry);
      }
    }
  } catch (error) {
    ctx.ui.notify(`Command permissions: ${error instanceof Error ? error.message : String(error)}`, 'error');
  }
}
