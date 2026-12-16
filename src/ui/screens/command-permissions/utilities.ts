import {getSettingsListTheme, type ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {
  Container,
  SettingsList,
  Text,
  type SettingItem,
} from '@earendil-works/pi-tui';
import type {ConfigStore} from '../../../config/store.ts';
import {permissionSelector, permissionRuleSchema, type PermissionRule} from '../../../config/permissions.ts';

export type PermissionScope = {source: 'Global' | 'Local'; label: string; store: ConfigStore};
export type ScopedPermission = {scope: PermissionScope; rule: PermissionRule};
let writeQueue = Promise.resolve();

/**
 * Uses the existing settings-screen presentation without coupling permissions to another editor's scope.
 */
export async function showPermissionPage(
  {ui}: ExtensionCommandContext,
  {title, subtitle}: {title: string; subtitle: string},
  items: SettingItem[],
  selectedId?: string,
): Promise<string | undefined> {
  return ui.custom<string | undefined>((tui, theme, _keybindings, done) => {
    const container = new Container();
    const heading = theme.fg('accent', theme.bold(title));
    container.addChild(new Text(heading, 0, 0));
    container.addChild(new Text(theme.fg('muted', subtitle), 0, 1));
    const list = new SettingsList(items, 15, getSettingsListTheme(), done, () => {
      done(undefined);
    });
    if (selectedId !== undefined) {
      list.selectItem(selectedId);
    }

    container.addChild(list);
    return Object.assign(container, {
      /**
       * Leaves navigation and search to Pi's component and active keybindings.
       */
      handleInput(data: string) {
        list.handleInput(data);
        tui.requestRender();
      },
    });
  });
}

/**
 * Serializes permission edits and reloads the selected file so saves retain unrelated sandbox settings.
 */
// eslint-disable-next-line unicorn/consistent-boolean-name -- Returns whether persistence succeeded so failed edits keep the screen open.
export async function savePermissionRule(ctx: ExtensionCommandContext, scope: PermissionScope, command: string | undefined, rule: PermissionRule | undefined): Promise<boolean> {
  const write = writeQueue.then(async () => {
    const validated = rule === undefined ? undefined : permissionRuleSchema.parse(rule);
    const config = await scope.store.load();
    const commands = config.permissions?.commands ?? [];
    if (validated !== undefined && commands.some(candidate => permissionSelector(candidate) === permissionSelector(validated) && permissionSelector(candidate) !== command)) {
      throw new Error(`Duplicate permission command: ${permissionSelector(validated)}`);
    }

    const next = commands.filter(candidate => permissionSelector(candidate) !== command);
    if (validated !== undefined) {
      next.push(validated);
    }

    scope.store.config = {...config, permissions: {...config.permissions, commands: next}};
    await scope.store.save();
  });
  writeQueue = write.catch(() => undefined);
  try {
    await write;
    ctx.ui.notify(`${rule === undefined ? 'Removed from' : 'Saved to'} ${scope.source}. Command permission changes apply to the next check.`, 'info');
    return true;
  } catch (error) {
    ctx.ui.notify(`Could not save command permissions: ${error instanceof Error ? error.message : String(error)}`, 'error');
    return false;
  }
}
