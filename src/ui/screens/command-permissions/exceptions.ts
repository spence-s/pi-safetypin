/* eslint-disable unicorn/no-break-in-nested-loop -- Invalid argument drafts stay editable until accepted or cancelled. */
/* eslint-disable unicorn/consistent-boolean-name -- Save callbacks report whether the scoped write succeeded. */
import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionRuleSchema, type PermissionRule} from '../../../config/permissions.ts';
import {inputValues} from '../shared/input-values.ts';
import {editPassthrough} from './edit-passthrough.ts';
import {editOptions} from './options.ts';
import {showPermissionPage} from './utilities.ts';

type Exceptions = NonNullable<PermissionRule['passthrough']>;
type ArgumentMatch = Exclude<Exceptions[number], string>;

/**
 * Retains the other conditions while editing a pattern, and never saves an empty exception that would skip every command.
 */
async function editException(ctx: ExtensionCommandContext, current: ArgumentMatch | undefined, save: (pattern: ArgumentMatch | 'remove') => Promise<boolean>): Promise<void> {
  let pattern = structuredClone(current ?? {});

  /**
   * Validates the complete exception before letting nested field editors persist it.
   */
  async function savePattern(next: ArgumentMatch): Promise<boolean> {
    const result = permissionRuleSchema.safeParse({command: 'pattern', action: 'allow', passthrough: [next]});
    if (!result.success) {
      ctx.ui.notify('Keep at least one valid argument or option condition. Remove the exception to clear its final condition.', 'warning');
      return false;
    }

    if (!await save(next)) {
      return false;
    }

    pattern = next;
    return true;
  }

  /**
   * Removing the last option must retain any argument condition, not an empty options object.
   */
  async function saveOptions(options: NonNullable<PermissionRule['options']>): Promise<boolean> {
    const next = {...pattern};
    delete next.options;
    if (Object.keys(options).length > 0) {
      next.options = options;
    }

    return savePattern(next);
  }

  while (true) {
    const field = await showPermissionPage(ctx, {
      title: 'Exception pattern',
      subtitle: 'Arguments AND all listed options must match · Completed edits save automatically · Esc: back.',
    }, [
      {
        id: 'arguments', label: 'Arguments', currentValue: pattern.arguments?.join(', ') ?? 'Any', values: [''],
      },
      {
        id: 'options', label: 'Required options…', currentValue: `${Object.keys(pattern.options ?? {}).length} options`, values: [''],
      },
      {
        id: 'remove', label: 'Remove exception', currentValue: '', values: [''],
      },
    ]);
    if (field === undefined) {
      return;
    }

    if (field === 'remove') {
      if (await save('remove')) {
        return;
      }

      continue;
    }

    if (field === 'options') {
      await editOptions(ctx, pattern.options ?? {}, saveOptions, 'Required exception options');
      continue;
    }

    if (field !== 'arguments') {
      continue;
    }

    let values = pattern.arguments ?? [];
    while (true) {
      const input = await inputValues(ctx, 'Leading arguments · Blank removes this condition', values);
      if (input === undefined) {
        break;
      }

      values = input;
      const next = {...pattern};
      delete next.arguments;
      const arguments_ = values.filter(Boolean);
      if (arguments_.length > 0) {
        next.arguments = arguments_;
      }

      if (await savePattern(next)) {
        break;
      }
    }
  }
}

/**
 * Mirrors network request filters: each completed exception edit saves the full list, while cancelled additions save nothing.
 */
export async function editExceptions(ctx: ExtensionCommandContext, command: string, exceptions: Exceptions, save: (exceptions: Exceptions) => Promise<boolean>): Promise<void> {
  const saved = structuredClone(exceptions);

  /**
   * Reject duplicates rather than letting normalization silently shift the pattern being edited.
   */
  async function saveList(next: Exceptions): Promise<boolean> {
    const result = permissionRuleSchema.safeParse({command, action: 'allow', passthrough: next});
    if (!result.success) {
      ctx.ui.notify(result.error.issues[0]?.message ?? 'Invalid exception.', 'warning');
      return false;
    }

    const normalized = result.data.passthrough ?? [];
    if (normalized.length !== next.length) {
      ctx.ui.notify('That exception already exists.', 'warning');
      return false;
    }

    if (!await save(normalized)) {
      return false;
    }

    saved.splice(0, saved.length, ...normalized);
    return true;
  }

  while (true) {
    const selection = await showPermissionPage(ctx, {
      title: 'Argument exceptions',
      subtitle: 'Any exception skips only this rule · Completed edits save automatically · Esc: back.',
    }, [
      ...saved.map((exception, index) => ({
        id: String(index), label: typeof exception === 'string' ? exception : `Pattern ${index + 1}`,
        currentValue: typeof exception === 'string' ? 'Literal sequence' : JSON.stringify(exception), values: [''],
      })),
      {
        id: 'add-literal', label: 'Add literal exceptions…', currentValue: '', values: [''],
      },
      {
        id: 'add-pattern', label: 'Add exception pattern…', currentValue: '', values: [''],
      },
    ]);
    if (selection === undefined) {
      return;
    }

    const index = selection.startsWith('add-') ? saved.length : Number(selection);
    const exception = saved[index];
    if (selection === 'add-literal' || typeof exception === 'string') {
      const input = await editPassthrough(ctx, command, typeof exception === 'string' ? [exception] : []);
      if (input === undefined) {
        continue;
      }

      const next = [...saved];
      next.splice(index, exception === undefined ? 0 : 1, ...input);
      await saveList(next);

      continue;
    }

    /**
     * Updates the saved list only after the complete parent rule accepts the changed pattern.
     */
    async function saveException(pattern: ArgumentMatch | 'remove'): Promise<boolean> {
      if (pattern === 'remove' && saved[index] === undefined) {
        return true;
      }

      const next = [...saved];
      if (pattern === 'remove') {
        next.splice(index, 1);
      } else {
        next[index] = pattern;
      }

      return saveList(next);
    }

    await editException(ctx, exception, saveException);
  }
}
