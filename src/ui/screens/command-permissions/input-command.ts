import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionCommandSchema} from '../../../config/permissions.ts';

/**
 * Validates before moving forward so a malformed selector never becomes a partially saved rule.
 */
export async function inputCommand(ctx: ExtensionCommandContext): Promise<string | undefined> {
  while (true) {
    const input = await ctx.ui.input('Command selector', 'Executable and optional literal subcommand, e.g. git push');
    if (input === undefined) {
      return;
    }

    const result = permissionCommandSchema.safeParse(input);
    if (result.success) {
      return result.data;
    }

    ctx.ui.notify(result.error.issues[0]?.message ?? 'Invalid command selector.', 'warning');
  }
}
