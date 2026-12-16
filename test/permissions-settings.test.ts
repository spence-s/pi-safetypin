import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {stripVTControlCharacters} from 'node:util';
import {getKeybindings} from '@earendil-works/pi-tui';
import {initTheme, type ExtensionAPI, type ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {ConfigStore, getConfigStores, parseConfig} from '../src/config/index.ts';
import {registerSafetyPinUiCommand} from '../src/ui/index.ts';
import {showCommandPermissions} from '../src/ui/screens/command-permissions/index.ts';
import {editPassthrough} from '../src/ui/screens/command-permissions/edit-passthrough.ts';

/**
 * Drives the actual screen coordinators and stores so cancelling or changing scopes cannot broaden policy.
 */
void test('command permission screens add, edit, and remove only completed scoped rules under /safetypin', async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-permission-settings-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(() => {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
  });
  const {globalStore, projectStore} = getConfigStores(root);
  globalStore.config = parseConfig({permissions: {commands: [{command: 'git push', action: 'deny'}]}, sandbox: {network: ['example.com']}});
  projectStore.config = parseConfig({sandbox: {filesystem: {allowWrite: [root]}}});
  await globalStore.save();
  await projectStore.save();
  const globalBytes = await readFile(globalStore.path, 'utf8');
  const originalProject = await readFile(projectStore.path, 'utf8');
  const pages: Array<string | undefined> = [];
  const inputs: Array<string | undefined> = [];
  const confirmations: boolean[] = [];
  const edits: Array<string | undefined> = [];
  const notices: string[] = [];
  const ctx = {
    cwd: root, mode: 'tui', ui: {
      /**
       * Enters the permission editor through the existing landing screen.
       */
      async select() {
        return 'Command Permissions';
      },
      async custom() {
        assert.ok(pages.length > 0, 'unexpected screen');
        return pages.shift();
      },
      async input() {
        assert.ok(inputs.length > 0, 'unexpected input');
        return inputs.shift();
      },
      /**
       * Drives JSON edits through the same interactive entrypoint used for structured rules.
       */
      async editor() {
        assert.ok(edits.length > 0, 'unexpected JSON editor');
        return edits.shift();
      },
      async confirm() {
        assert.ok(confirmations.length > 0, 'unexpected confirmation');
        return confirmations.shift();
      },
      /**
       * Captures validation and persistence feedback without terminal output.
       */
      notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionCommandContext;
  const commands = new Map<string, {handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>}>();
  registerSafetyPinUiCommand({
    registerCommand(name: string, command: {handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>}) {
      commands.set(name, command);
    },
  } as unknown as ExtensionAPI);
  assert.deepEqual(commands.keys().toArray(), ['safetypin']);

  // Cancel at each creation boundary; no partially-created rule is written.
  for (const step of ['command', 'scope', 'action', 'exceptions']) {
    pages.push('add');
    inputs.push(step === 'command' ? undefined : 'terraform');
    if (step !== 'command') {
      pages.push(step === 'scope' ? undefined : 'Local');
    }

    if (step === 'action' || step === 'exceptions') {
      pages.push(step === 'action' ? undefined : 'stage');
    }

    if (step === 'exceptions') {
      pages.push(undefined);
    }

    pages.push(undefined);
    await commands.get('safetypin')!.handler('', ctx);
    assert.equal(await readFile(projectStore.path, 'utf8'), originalProject, step);
  }

  pages.push('add', 'Local', 'stage', '$(bad)', '--help, -h, --help', undefined);
  inputs.push('$CLI', ' terraform ');
  await showCommandPermissions(ctx);
  assert.equal(notices.filter(message => message.includes('no shell syntax')).length, 2);
  assert.deepEqual((await projectStore.load()).permissions?.commands, [{command: 'terraform', action: 'stage', passthrough: ['--help', '-h']}]);
  assert.deepEqual(projectStore.config.sandbox?.filesystem?.allowWrite, [root]);
  assert.equal(await readFile(globalStore.path, 'utf8'), globalBytes);

  const saved = await readFile(projectStore.path, 'utf8');
  pages.push('add', 'Local', 'allow', '', undefined);
  inputs.push('terraform');
  await showCommandPermissions(ctx);
  assert.equal(await readFile(projectStore.path, 'utf8'), saved, 'duplicate does not replace an existing rule');
  assert.ok(notices.some(message => message.includes('Duplicate permission command')));

  pages.push('Local:terraform', 'action', 'ask', 'passthrough', '0', '', '0', '', undefined, undefined, undefined);
  await showCommandPermissions(ctx);
  assert.deepEqual((await projectStore.load()).permissions?.commands, [{command: 'terraform', action: 'ask'}]);

  const beforeFailure = await readFile(projectStore.path, 'utf8');
  const failure = t.mock.method(ConfigStore.prototype, 'save', async () => {
    throw new Error('synthetic save failure');
  });
  pages.push('Local:terraform', 'action', 'deny', undefined, undefined);
  await showCommandPermissions(ctx);
  failure.mock.restore();
  assert.equal(await readFile(projectStore.path, 'utf8'), beforeFailure);
  assert.ok(notices.some(message => message.includes('Could not save command permissions')));

  pages.push('Local:terraform', 'remove', 'remove', undefined);
  confirmations.push(false, true);
  await showCommandPermissions(ctx);
  assert.deepEqual((await projectStore.load()).permissions?.commands, []);
  assert.deepEqual(projectStore.config.sandbox?.filesystem?.allowWrite, [root]);
  assert.equal(await readFile(globalStore.path, 'utf8'), globalBytes);

  pages.push('add', 'Global', 'ask', '', undefined);
  inputs.push('gh auth');
  await showCommandPermissions(ctx);
  assert.equal((await globalStore.load()).permissions?.commands?.length, 2);
  assert.equal(globalStore.config.sandbox?.network?.[0]?.destination, 'https://example.com');
  assert.equal((await projectStore.load()).permissions?.commands?.length, 0);
  const structured = {
    command: 'terraform', arguments: ['plan'], action: 'stage',
    options: {'--directory': {takesValue: true}},
    passthrough: [{options: {'--help': {takesValue: false}}}],
  };
  pages.push('add', 'Local', 'stage', '', 'Local:terraform', 'json', 'action', 'ask', undefined, undefined);
  inputs.push('terraform');
  edits.push('{', JSON.stringify(structured));
  await showCommandPermissions(ctx);
  assert.deepEqual((await projectStore.load()).permissions?.commands, [{...structured, action: 'ask'}]);
  assert.deepEqual(projectStore.config.sandbox?.filesystem?.allowWrite, [root]);

  // Cancelling JSON edits preserves the rule; editing exceptions retains its structured selector.
  pages.push('Local:terraform plan', 'json', 'passthrough', '0', 'remove', undefined, undefined, undefined);
  edits.push(undefined);
  await showCommandPermissions(ctx);
  const {passthrough, ...withoutExceptions} = structured;
  assert.ok(passthrough.length > 0);
  assert.deepEqual((await projectStore.load()).permissions?.commands, [{...withoutExceptions, action: 'ask'}]);

  // A broad fallback and a structured selector coexist; removing one cannot remove the other.
  pages.push('add', 'Local', 'ask', '', 'Local:terraform plan', 'remove', undefined);
  inputs.push('terraform');
  confirmations.push(true);
  await showCommandPermissions(ctx);
  assert.deepEqual((await projectStore.load()).permissions?.commands, [{command: 'terraform', action: 'ask'}]);
  assert.equal(edits.length, 0);
  assert.equal(pages.length, 0);
  assert.equal(inputs.length, 0);
  assert.equal(confirmations.length, 0);

  await showCommandPermissions({...ctx, mode: 'rpc'});
});

/**
 * Renders and drives Pi's real input component so instructions, prefilled lists, quoting, and retries are visible behavior.
 */
void test('exception input uses the shared comma-separated editor with visible instructions and existing values', async () => {
  initTheme('dark');
  const screens = [
    {initial: '--help, -h', keys: ['\r']},
    {initial: '"--format=csv,json", schema list', keys: ['\r']},
    {initial: '--help', keys: ['; -h', '\r']},
    {initial: '--help; -h', keys: ['\u{15}', '--help, -h', '\r']},
    {initial: '--help, -h', keys: ['\u{15}', '\r']},
    {initial: '--help', keys: ['\u{1B}']},
  ];
  const notices: string[] = [];
  const ctx = {
    ui: {
      /**
       * Exercises rendering and key handling instead of accepting an unrendered scripted result.
       */
      async custom(factory: Parameters<ExtensionCommandContext['ui']['custom']>[0]) {
        const screen = screens.shift();
        assert.ok(screen, 'unexpected exception screen');
        let submitted: unknown;
        const component = await factory({} as never, {} as never, getKeybindings() as never, value => {
          submitted = value;
        });
        const rendered = stripVTControlCharacters(component.render(180).join('\n'));
        assert.match(rendered, /Comma-separated values/v);
        assert.match(rendered, /Quote literal commas/v);
        assert.match(rendered, /Edit the full list; blank removes all/v);
        assert.match(rendered, /Example: --help, -h/v);
        assert.ok(rendered.includes(screen.initial), 'existing or rejected values are prefilled');
        assert.ok(component.handleInput);
        for (const key of screen.keys) {
          component.handleInput(key);
        }

        return submitted;
      },
      /**
       * Verifies invalid semicolon syntax produces feedback and retries without losing the draft.
       */
      notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionCommandContext;
  assert.deepEqual(await editPassthrough(ctx, 'terraform', ['--help', '-h']), ['--help', '-h']);
  assert.deepEqual(await editPassthrough(ctx, 'terraform', ['--format=csv,json', 'schema list']), ['--format=csv,json', 'schema list']);
  assert.deepEqual(await editPassthrough(ctx, 'terraform', ['--help']), ['--help', '-h']);
  assert.equal(notices.length, 1);
  assert.deepEqual(await editPassthrough(ctx, 'terraform', ['--help', '-h']), []);
  assert.equal(await editPassthrough(ctx, 'terraform', ['--help']), undefined);
  assert.equal(screens.length, 0);
});

/**
 * Edits real scoped files through rendered field screens, including cancellation, validation, and failed nested saves.
 */
void test('permission field screens edit arguments, option definitions, and structured exceptions without JSON', {timeout: 15_000}, async t => {
  initTheme('dark');
  const root = await mkdtemp(join(tmpdir(), 'safetypin-permission-fields-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(() => {
    if (previous === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previous;
    }
  });
  const {globalStore, projectStore} = getConfigStores(root);
  globalStore.config = parseConfig({permissions: {commands: [{command: 'terraform', action: 'ask'}]}, sandbox: {network: ['example.com']}});
  projectStore.config = parseConfig({
    sandbox: {filesystem: {allowWrite: [root]}}, permissions: {
      commands: [
        {command: 'git', action: 'ask'},
        {
          command: 'git', arguments: ['push'], action: 'deny',
          options: {'-C': {takesValue: true}, '--help': {takesValue: false}},
          passthrough: ['--version', {options: {'--help': {takesValue: false}}}],
        },
      ],
    },
  });
  await globalStore.save();
  await projectStore.save();
  const globalBytes = await readFile(globalStore.path, 'utf8');
  const pages: Array<string | undefined> = [];
  const inputs: Array<string | undefined> = [];
  const choices: Array<string | undefined> = [];
  const notices: string[] = [];
  const rendered: string[] = [];
  const theme = {fg: (_color: string, text: string) => text, bold: (text: string) => text};
  const ctx = {
    cwd: root, mode: 'tui', ui: {
      /**
       * Renders the actual settings and input components before supplying scripted selections.
       */
      async custom(factory: Parameters<ExtensionCommandContext['ui']['custom']>[0]) {
        assert.ok(pages.length > 0, 'unexpected page');
        const component = await factory({} as never, theme as never, getKeybindings() as never, () => undefined);
        rendered.push(stripVTControlCharacters(component.render(200).join('\n')));
        return pages.shift();
      },
      /**
       * Supplies option names separately from page navigation.
       */
      async input() {
        assert.ok(inputs.length > 0, 'unexpected option input');
        return inputs.shift();
      },
      /**
       * Cancelling the option kind must leave the new definition unsaved.
       */
      async select() {
        assert.ok(choices.length > 0, 'unexpected option choice');
        return choices.shift();
      },
      /**
       * JSON remains optional, never required for these field workflows.
       */
      async editor() {
        assert.fail('field editors must not require JSON');
      },
      /**
       * Makes failed validation and persistence observable without terminal notifications.
       */
      notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionCommandContext;

  pages.push('Local:git push', 'command', '$CLI', 'tool', 'arguments', 'two words', 'push, origin', undefined, undefined);
  await showCommandPermissions(ctx);
  let rule = (await projectStore.load()).permissions!.commands!.find(candidate => candidate.command === 'tool')!;
  assert.deepEqual(rule.arguments, ['push', 'origin']);
  assert.deepEqual(rule.options, {'-C': {takesValue: true}, '--help': {takesValue: false}});
  assert.equal(rule.passthrough?.length, 2);
  assert.ok(notices.some(message => message.includes('Each argument must be one literal word')));

  const beforeCancellation = await readFile(projectStore.path, 'utf8');
  pages.push('Local:tool push origin', 'options', 'add', 'add', 'add', undefined, 'command', undefined, 'arguments', undefined, undefined, undefined);
  inputs.push(undefined, '-abc', '--directory');
  choices.push(undefined);
  await showCommandPermissions(ctx);
  assert.equal(await readFile(projectStore.path, 'utf8'), beforeCancellation);

  pages.push('Local:tool push origin', 'options', 'add', 'takesValue', 'name', 'name', 'takesValue', undefined, 'add', undefined, 'option:-C', 'remove', undefined, undefined, undefined);
  inputs.push('--no-pager', '-abc', '--pager', '--profile');
  choices.push('Flag (no value)', 'Takes value');
  await showCommandPermissions(ctx);
  rule = (await projectStore.load()).permissions!.commands!.find(candidate => candidate.command === 'tool')!;
  assert.deepEqual(rule.options, {'--help': {takesValue: false}, '--pager': {takesValue: false}, '--profile': {takesValue: true}});
  assert.deepEqual(rule.arguments, ['push', 'origin']);

  // Neither abandoning an empty pattern nor clearing its only condition can broaden the exception.
  const beforeEmptyPattern = await readFile(projectStore.path, 'utf8');
  pages.push('Local:tool push origin', 'passthrough', 'add-pattern', 'arguments', '', undefined, undefined, undefined, undefined, undefined);
  await showCommandPermissions(ctx);
  assert.equal(await readFile(projectStore.path, 'utf8'), beforeEmptyPattern);
  assert.ok(notices.some(message => message.includes('Keep at least one valid')));

  // A conflicting takesValue toggle is rejected by the complete parent rule, not saved partially.
  pages.push(
    'Local:tool push origin',
    'passthrough',
    '1',
    'options',
    'option:--help',
    'takesValue',
    'remove',
    undefined,
    undefined,
    'arguments',
    'push',
    'options',
    'option:--help',
    'remove',
    undefined,
    'arguments',
    '',
    undefined,
    'remove',
    undefined,
    undefined,
    undefined,
  );
  await showCommandPermissions(ctx);
  rule = (await projectStore.load()).permissions!.commands!.find(candidate => candidate.command === 'tool')!;
  assert.deepEqual(rule.passthrough, ['--version']);
  assert.ok(notices.some(message => message.includes('Conflicting takesValue')));

  pages.push(
    'Local:tool push origin',
    'passthrough',
    '0',
    '--version, --help',
    '0',
    '',
    'add-pattern',
    'arguments',
    'status',
    'options',
    'add',
    undefined,
    undefined,
    undefined,
    'add-pattern',
    'arguments',
    'status',
    'options',
    'add',
    undefined,
    'remove',
    undefined,
    undefined,
    undefined,
  );
  inputs.push('--format', '--format');
  choices.push('Takes value', 'Takes value');
  await showCommandPermissions(ctx);
  rule = (await projectStore.load()).permissions!.commands!.find(candidate => candidate.command === 'tool')!;
  assert.deepEqual(rule.passthrough, ['--help', {arguments: ['status'], options: {'--format': {takesValue: true}}}]);
  assert.ok(notices.some(message => message.includes('already exists')));

  const beforeFailure = await readFile(projectStore.path, 'utf8');
  const failedSave = t.mock.method(ConfigStore.prototype, 'save', async () => {
    throw new Error('synthetic field save failure');
  });
  pages.push('Local:tool push origin', 'options', 'option:--profile', 'takesValue', undefined, undefined, undefined, undefined);
  await showCommandPermissions(ctx);
  failedSave.mock.restore();
  assert.equal(await readFile(projectStore.path, 'utf8'), beforeFailure);
  assert.ok(notices.some(message => message.includes('synthetic field save failure')));

  // Clearing arguments cannot overwrite an existing executable-only fallback.
  pages.push('Local:tool push origin', 'command', 'git', 'arguments', '', undefined, undefined, undefined);
  await showCommandPermissions(ctx);
  rule = (await projectStore.load()).permissions!.commands!.find(candidate => candidate.arguments?.length === 2)!;
  assert.equal(rule.command, 'git');
  assert.deepEqual(rule.arguments, ['push', 'origin']);
  assert.ok(notices.some(message => message.includes('Duplicate permission command')));

  pages.push(
    'Local:git push origin',
    'command',
    'tool',
    'arguments',
    '',
    'options',
    'option:--help',
    'remove',
    'option:--pager',
    'remove',
    'option:--profile',
    'remove',
    undefined,
    undefined,
    undefined,
  );
  await showCommandPermissions(ctx);
  rule = (await projectStore.load()).permissions!.commands!.find(candidate => candidate.command === 'tool')!;
  assert.equal(rule.arguments, undefined);
  assert.equal(rule.options, undefined);
  assert.equal(rule.action, 'deny');
  assert.equal(rule.passthrough?.length, 2);
  assert.deepEqual(projectStore.config.permissions?.commands?.find(candidate => candidate.command === 'git'), {command: 'git', action: 'ask'});
  assert.deepEqual(projectStore.config.sandbox?.filesystem?.allowWrite, [root]);
  assert.equal(await readFile(globalStore.path, 'utf8'), globalBytes);
  assert.ok(rendered.some(page => page.includes('Takes value') && page.includes('Yes')));
  assert.ok(rendered.some(page => page.includes('Required exception options')));
  assert.ok(rendered.some(page => page.includes('Edit rule JSON…')));
  assert.equal(pages.length, 0);
  assert.equal(inputs.length, 0);
  assert.equal(choices.length, 0);
});
