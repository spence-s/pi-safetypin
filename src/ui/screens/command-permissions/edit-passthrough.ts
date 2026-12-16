import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionRuleSchema} from '../../../config/permissions.ts';
import {inputValues} from '../shared/input-values.ts';

/**
 * Uses the shared comma-separated editor so existing exceptions and rejected edits remain editable without retyping the list.
 */
export async function editPassthrough(ctx: ExtensionCommandContext, command: string, current: string[] = []): Promise<string[] | undefined> {
  let values = current;
  while (true) {
    const input = await inputValues(ctx, `Exceptions for ${command}\nEdit the full list; blank removes all. Example: --help, -h`, values);
    if (input === undefined) {
      return;
    }

    values = input;
    const result = permissionRuleSchema.safeParse({command, action: 'allow', passthrough: values.filter(Boolean)});
    if (result.success) {
      return result.data.passthrough?.filter(entry => typeof entry === 'string') ?? [];
    }

    ctx.ui.notify(result.error.issues[0]?.message ?? 'Invalid argument exceptions.', 'warning');
  }
}
