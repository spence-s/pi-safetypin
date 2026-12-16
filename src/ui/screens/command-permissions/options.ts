/* eslint-disable unicorn/no-break-in-nested-loop -- Each option stays open until its completed edits are saved or cancelled. */
/* eslint-disable unicorn/consistent-boolean-name -- Save callbacks report whether the scoped write succeeded. */
import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionRuleSchema, type PermissionRule} from '../../../config/permissions.ts';
import {showPermissionPage} from './utilities.ts';

type Options = NonNullable<PermissionRule['options']>;

/**
 * Uses the same option editor for rule definitions and required exception options without saving unfinished additions.
 */
export async function editOptions(ctx: ExtensionCommandContext, options: Options, save: (options: Options) => Promise<boolean>, title = 'Recognized options'): Promise<void> {
  let saved = structuredClone(options);
  while (true) {
    const selection = await showPermissionPage(ctx, {
      title,
      subtitle: 'Takes value consumes the next word · Completed edits save automatically · Esc: back.',
    }, [
      ...Object.entries(saved).map(([name, option]) => ({
        id: `option:${name}`, label: name, currentValue: option.takesValue ? 'Takes value' : 'Flag (no value)', values: [''],
      })),
      {
        id: 'add', label: 'Add option…', currentValue: '', values: [''],
      },
    ]);
    if (selection === undefined) {
      return;
    }

    let name = selection.slice(7);
    if (selection === 'add') {
      const input = await ctx.ui.input('Option name', 'For example -C or --no-pager');
      if (input === undefined) {
        continue;
      }

      name = input.trim();
      const result = permissionRuleSchema.safeParse({command: 'option', action: 'allow', options: {[name]: {takesValue: false}}});
      if (!result.success || Object.hasOwn(saved, name)) {
        ctx.ui.notify('Use a new short or long option name, such as -C or --no-pager.', 'warning');
        continue;
      }

      const kind = await ctx.ui.select(`Option ${name}`, ['Takes value', 'Flag (no value)']);
      if (kind === undefined) {
        continue;
      }

      const next = {...saved, [name]: {takesValue: kind === 'Takes value'}};
      if (!await save(next)) {
        continue;
      }

      saved = next;
    }

    while (true) {
      const option = saved[name];
      if (option === undefined) {
        break;
      }

      const field = await showPermissionPage(ctx, {
        title: `Option · ${name}`,
        subtitle: 'Completed edits save automatically · Esc: back.',
      }, [
        {
          id: 'name', label: 'Name', currentValue: name, values: [''],
        },
        {
          id: 'takesValue', label: 'Takes value', currentValue: option.takesValue ? 'Yes' : 'No',
          description: 'Yes: consume the next word as a value. No: treat this option as a flag.', values: [''],
        },
        {
          id: 'remove', label: 'Remove option', currentValue: '', values: [''],
        },
      ]);
      if (field === undefined) {
        break;
      }

      const currentName = name;
      const next = Object.fromEntries(Object.entries(saved).filter(([key]) => key !== currentName));
      if (field === 'remove') {
        if (await save(next)) {
          saved = next;
          break;
        }

        continue;
      }

      let nextName = name;
      if (field === 'name') {
        const input = await ctx.ui.input(`Rename ${name}`, name);
        if (input === undefined) {
          continue;
        }

        nextName = input.trim();
        const result = permissionRuleSchema.safeParse({command: 'option', action: 'allow', options: {[nextName]: option}});
        if (!result.success || (nextName !== name && Object.hasOwn(saved, nextName))) {
          ctx.ui.notify('Use a short or long option name that is not already in this list.', 'warning');
          continue;
        }

        next[nextName] = option;
      } else if (field === 'takesValue') {
        next[name] = {takesValue: !option.takesValue};
      } else {
        continue;
      }

      if (!await save(next)) {
        continue;
      }

      saved = next;
      name = nextName;
    }
  }
}
