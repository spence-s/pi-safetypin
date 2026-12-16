import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionRuleSchema, type PermissionRule} from '../../../config/permissions.ts';

/**
 * Keeps structured rules editable without flattening option definitions or exceptions into strings.
 */
export async function editRuleJson(ctx: ExtensionCommandContext, rule: PermissionRule): Promise<PermissionRule | undefined> {
  let draft = JSON.stringify(rule, undefined, 2);
  while (true) {
    const input = await ctx.ui.editor('Command permission JSON', draft);
    if (input === undefined) {
      return;
    }

    draft = input;
    try {
      return permissionRuleSchema.parse(JSON.parse(input) as unknown);
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : String(error), 'warning');
    }
  }
}
