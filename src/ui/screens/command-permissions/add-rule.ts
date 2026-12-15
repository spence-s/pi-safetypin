import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {inputCommand} from './input-command.ts';
import {selectScope} from './select-scope.ts';
import {selectAction} from './select-action.ts';
import {editPassthrough} from './edit-passthrough.ts';
import {savePermissionRule, type PermissionScope} from './utilities.ts';

/**
 * Saves only after every creation step finishes, so cancellation never introduces an allow rule.
 */
export async function addRule(ctx: ExtensionCommandContext, scopes: PermissionScope[]): Promise<string | undefined> {
  const command = await inputCommand(ctx);
  if (command === undefined) {
    return;
  }

  const scope = await selectScope(ctx, scopes);
  if (scope === undefined) {
    return;
  }

  const action = await selectAction(ctx, command);
  if (action === undefined) {
    return;
  }

  const passthrough = await editPassthrough(ctx, command);
  if (passthrough === undefined) {
    return;
  }

  if (await savePermissionRule(ctx, scope, undefined, {command, action, ...(passthrough.length > 0 && {passthrough})})) {
    return `${scope.source}:${command}`;
  }
}
