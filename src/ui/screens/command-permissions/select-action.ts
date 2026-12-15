import type {ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {permissionActionSchema, type PermissionAction} from '../../../config/permissions.ts';
import {showPermissionPage} from './utilities.ts';

/**
 * Makes host execution explicit instead of presenting stage as another sandbox approval.
 */
export async function selectAction(ctx: ExtensionCommandContext, command: string, current?: PermissionAction): Promise<PermissionAction | undefined> {
  const action = await showPermissionPage(ctx, {
    title: `Action for ${command}`,
    subtitle: 'Allow and Ask never bypass the sandbox. Stage requires manual review before host execution.',
  }, [
    {
      id: 'allow', label: 'Allow', currentValue: '', description: 'Run without a command permission prompt, inside the existing sandbox.', values: [''],
    },
    {
      id: 'ask', label: 'Ask', currentValue: '', description: 'Ask before running; approve once or for this session. Sandbox policy still applies.', values: [''],
    },
    {
      id: 'deny', label: 'Deny', currentValue: '', description: 'Block matching calls. Global denials cannot be overridden by local rules.', values: [''],
    },
    {
      id: 'stage', label: 'Stage on host', currentValue: '',
      description: 'Block the call and stage the entire command as !command. Press Enter to run outside the sandbox; Pi resumes after its result is recorded.',
      values: [''],
    },
  ], current);
  return permissionActionSchema.safeParse(action).data;
}
