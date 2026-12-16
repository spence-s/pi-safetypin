/* eslint-disable unicorn/no-break-in-nested-loop -- Rejected field drafts remain editable until accepted or cancelled. */
/* eslint-disable unicorn/consistent-boolean-name -- Save callbacks report whether the scoped write succeeded. */
import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionSelector, permissionRuleSchema, type PermissionRule} from '../../../config/permissions.ts';
import {inputValues} from '../shared/input-values.ts';
import {editRuleJson} from './edit-rule-json.ts';
import {selectAction} from './select-action.ts';
import {editOptions} from './options.ts';
import {editExceptions} from './exceptions.ts';
import {savePermissionRule, showPermissionPage, type ScopedPermission} from './utilities.ts';

/**
 * Keeps every field edit scoped to the selected rule, preserving the other fields and rejected drafts.
 */
export async function editRule(ctx: ExtensionCommandContext, entry: ScopedPermission): Promise<void> {
  const {scope} = entry;
  let {rule} = entry;

  /**
   * Nested editors must validate and persist the whole rule so conflicts cannot partially change permissions.
   */
  async function saveRule(next: PermissionRule): Promise<boolean> {
    const result = permissionRuleSchema.safeParse(next);
    if (!result.success) {
      ctx.ui.notify(result.error.issues[0]?.message ?? 'Invalid command permission.', 'warning');
      return false;
    }

    if (!await savePermissionRule(ctx, scope, permissionSelector(rule), result.data)) {
      return false;
    }

    rule = result.data;
    return true;
  }

  /**
   * Clearing option definitions must not remove arguments or exceptions.
   */
  async function saveOptions(options: NonNullable<PermissionRule['options']>): Promise<boolean> {
    const next = {...rule};
    delete next.options;
    if (Object.keys(options).length > 0) {
      next.options = options;
    }

    return saveRule(next);
  }

  /**
   * Persist the full selector alongside exception edits so a fallback rule stays separate.
   */
  async function saveExceptions(passthrough: NonNullable<PermissionRule['passthrough']>): Promise<boolean> {
    const next = {...rule};
    delete next.passthrough;
    if (passthrough.length > 0) {
      next.passthrough = passthrough;
    }

    return saveRule(next);
  }

  let selectedId: string | undefined;
  while (true) {
    const selection = await showPermissionPage(ctx, {
      title: `Permission · ${permissionSelector(rule)}`,
      subtitle: `Editing ${scope.source} · Completed edits save immediately · Esc: back.`,
    }, [
      {
        id: 'command', label: 'Command', currentValue: rule.command, values: [''],
      },
      {
        id: 'action', label: 'Action', currentValue: rule.action, description: 'Global denials cannot be overridden locally. Stage runs the entire command outside the sandbox.', values: [''],
      },
      {
        id: 'arguments', label: 'Arguments', currentValue: rule.arguments?.join(', ') ?? 'Any additional arguments',
        description: 'Leading positional arguments after declared options and their values are removed.', values: [''],
      },
      {
        id: 'options', label: 'Recognized options…', currentValue: `${Object.keys(rule.options ?? {}).length} options`,
        description: 'Declare flags and options that take values. Unknown options can prevent a match; use an executable-only fallback rule.', values: [''],
      },
      {
        id: 'passthrough', label: 'Argument exceptions…', currentValue: `${rule.passthrough?.length ?? 0} exceptions`,
        description: 'Matching literal sequences or structured patterns skip only this rule.', values: [''],
      },
      {
        id: 'json', label: 'Edit rule JSON…', currentValue: '', description: 'Edit the complete rule as JSON.', values: [''],
      },
      {
        id: 'remove', label: 'Remove rule…', currentValue: '', values: [''],
      },
    ], selectedId);
    if (selection === undefined) {
      return;
    }

    selectedId = selection;
    if (selection === 'command' || selection === 'arguments') {
      let values = selection === 'command' ? [rule.command] : rule.arguments ?? [];
      while (true) {
        const input = await inputValues(ctx, selection === 'command' ? 'Command selector · One value' : 'Leading arguments · Blank removes this condition', values);
        if (input === undefined) {
          break;
        }

        values = input;
        const next = {...rule};
        if (selection === 'command') {
          if (input.length !== 1) {
            ctx.ui.notify('Enter one executable and optional literal subcommand.', 'warning');
            continue;
          }

          next.command = input[0]!;
        } else {
          delete next.arguments;
          const arguments_ = input.filter(Boolean);
          if (arguments_.length > 0) {
            next.arguments = arguments_;
          }
        }

        if (await saveRule(next)) {
          break;
        }
      }

      continue;
    }

    if (selection === 'action') {
      const action = await selectAction(ctx, permissionSelector(rule), rule.action);
      if (action !== undefined) {
        await saveRule({...rule, action});
      }

      continue;
    }

    if (selection === 'options') {
      await editOptions(ctx, rule.options ?? {}, saveOptions);
      continue;
    }

    if (selection === 'passthrough') {
      await editExceptions(ctx, rule.command, rule.passthrough ?? [], saveExceptions);
      continue;
    }

    if (selection === 'json') {
      const next = await editRuleJson(ctx, rule);
      if (next !== undefined) {
        await saveRule(next);
      }

      continue;
    }

    if (selection === 'remove' && await ctx.ui.confirm(`Remove ${permissionSelector(rule)} from ${scope.source}?`, 'Only this scope is removed. Another matching rule, or default allow, will apply.')
      && await savePermissionRule(ctx, scope, permissionSelector(rule), undefined)) {
      return;
    }
  }
}
