import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {selectAction} from './select-action.ts';
import {editPassthrough} from './edit-passthrough.ts';
import {savePermissionRule, showPermissionPage, type ScopedPermission} from './utilities.ts';

/**
 * Edits one source rule in place; inherited global denials remain visible and cannot be weakened locally.
 */
export async function editRule(ctx: ExtensionCommandContext, entry: ScopedPermission): Promise<void> {
  const {scope} = entry;
  let {rule} = entry;
  let selectedId: string | undefined;
  while (true) {
    const selection = await showPermissionPage(ctx, {
      title: `Permission · ${rule.command}`,
      subtitle: `Editing ${scope.source} · Completed edits save immediately · Esc: back.`,
    }, [
      {
        id: 'action', label: 'Action', currentValue: rule.action, description: 'Global denials cannot be overridden locally. Stage runs the entire command outside the sandbox.', values: [''],
      },
      {
        id: 'passthrough', label: 'Argument exceptions…',
        currentValue: (rule.passthrough?.length ?? 0) > 0 ? JSON.stringify(rule.passthrough) : 'None',
        description: 'Comma-separated, e.g. --help, -h. Edit the full list; blank removes all. Matches before -- skip this rule; other rules may still apply.', values: [''],
      },
      {
        id: 'remove', label: 'Remove rule…', currentValue: '', values: [''],
      },
    ], selectedId);
    if (selection === undefined) {
      return;
    }

    selectedId = selection;
    if (selection === 'action') {
      const action = await selectAction(ctx, rule.command, rule.action);
      if (action !== undefined && await savePermissionRule(ctx, scope, rule.command, {...rule, action})) {
        rule = {...rule, action};
      }

      continue;
    }

    if (selection === 'passthrough') {
      const passthrough = await editPassthrough(ctx, rule.command, rule.passthrough);
      if (passthrough !== undefined) {
        const next = {command: rule.command, action: rule.action, ...(passthrough.length > 0 && {passthrough})};
        if (await savePermissionRule(ctx, scope, rule.command, next)) {
          rule = next;
        }
      }

      continue;
    }

    if (selection === 'remove' && await ctx.ui.confirm(`Remove ${rule.command} from ${scope.source}?`, 'Only this scope is removed. Another matching rule, or default allow, will apply.')
      && await savePermissionRule(ctx, scope, rule.command, undefined)) {
      return;
    }
  }
}
