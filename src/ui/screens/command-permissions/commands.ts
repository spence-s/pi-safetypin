import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionSelector} from '../../../config/permissions.ts';
import {showPermissionPage, type ScopedPermission} from './utilities.ts';

/**
 * Shows source rules rather than hiding inherited global denials behind an effective-policy view.
 */
export async function showCommands(ctx: ExtensionCommandContext, entries: ScopedPermission[], selectedId?: string): Promise<string | undefined> {
  return showPermissionPage(ctx, {
    title: 'Command Permissions',
    subtitle: 'Global + Local · Unmatched commands are allowed by this gate; sandbox restrictions still apply.',
  }, [
    ...entries.map(({scope, rule}) => ({
      id: `${scope.source}:${permissionSelector(rule)}`,
      label: permissionSelector(rule),
      currentValue: `${rule.action} · ${scope.source}`,
      description: [
        `${scope.source}: ${permissionSelector(rule)} → ${rule.action}`,
        `Exceptions: ${rule.passthrough === undefined ? 'none' : JSON.stringify(rule.passthrough)}`,
        'Global denials cannot be overridden locally.',
      ].join(' · '),
      values: [''],
    })),
    {
      id: 'add', label: 'Add command permission…', currentValue: '', values: [''],
    },
  ], selectedId);
}
