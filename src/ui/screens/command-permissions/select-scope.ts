import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {showPermissionPage, type PermissionScope} from './utilities.ts';

/**
 * Makes the save destination explicit without copying a rule between scopes.
 */
export async function selectScope(ctx: ExtensionCommandContext, scopes: PermissionScope[]): Promise<PermissionScope | undefined> {
  const selection = await showPermissionPage(ctx, {
    title: 'Command permission scope',
    subtitle: 'Only the selected scope is edited. Global denials always apply.',
  }, scopes.map(scope => ({
    id: scope.source, label: scope.label, currentValue: '', values: [''],
  })), 'Local');
  return scopes.find(scope => scope.source === selection);
}
