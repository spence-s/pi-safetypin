import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {
  SessionManager,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEventResult,
} from '@earendil-works/pi-coding-agent';
import {
  ConfigStore,
  getConfigStores,
  loadConfig,
  mergeConfigs,
  parseConfig,
} from '../src/config/index.ts';
import {PermissionConfig} from '../src/permissions/config.ts';
import {Permissions} from '../src/permissions/index.ts';

/**
 * Exercises real scope files so validation, policy composition, and unrelated sandbox preservation stay aligned.
 */
void test('permission configuration validates both scopes and preserves global denials', async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-permission-config-'));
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
  globalStore.config = parseConfig({
    sandbox: {network: ['example.com']}, permissions: {
      commands: [
        {command: ' git   push ', action: 'deny'},
        {command: 'gh', action: 'ask', passthrough: ['--help', '--help']},
      ],
    },
  });
  await globalStore.save();
  projectStore.config = parseConfig({
    permissions: {
      commands: [
        {command: 'git push', action: 'allow'},
        {command: 'gh', action: 'stage'},
      ],
    },
  });
  await projectStore.save();
  const config = new PermissionConfig(root);
  await config.reload();
  assert.deepEqual(config.getEffectiveRules(), [{command: 'git push', action: 'deny'}, {command: 'gh', action: 'stage'}]);
  assert.deepEqual((await loadConfig(root)).permissions?.commands, config.getEffectiveRules());
  assert.deepEqual(mergeConfigs(await globalStore.load(), await projectStore.load()).permissions?.commands, config.getEffectiveRules());
  assert.deepEqual(config.getScopedRules('global')[1]?.passthrough, ['--help']);
  const stored = await globalStore.load();
  assert.equal(stored.sandbox?.network?.[0]?.destination, 'https://example.com');
  assert.deepEqual((await projectStore.load()).permissions?.commands?.[0], {command: 'git push', action: 'allow'});
  assert.equal((await readdir(join(root, 'agent'))).some(name => name.endsWith('.tmp')), false);

  const invalid = [
    null,
    {commands: 'allow'},
    {unknown: true},
    {commands: [{command: 'gh', action: 'other'}]},
    {commands: [{command: 'gh', action: 'ask', unknown: true}]},
    {commands: [{command: 'gh\nauth', action: 'ask'}]},
    {commands: [{command: '$CLI', action: 'ask'}]},
    {commands: [{command: '/bin/gh', action: 'ask'}]},
    {commands: [{command: 'gh', action: 'ask', passthrough: ['$(id)']}]},
    {commands: [{command: 'gh', action: 'ask'}, {command: ' gh ', action: 'deny'}]},
  ];
  for (const permissions of invalid) {
    await writeFile(projectStore.path, JSON.stringify({permissions}));
    await assert.rejects(config.reload(), Error);
    await assert.rejects(projectStore.load(), Error);
    const malformed: unknown = {permissions};
    projectStore.config = malformed as typeof projectStore.config;
    await assert.rejects(projectStore.save(), Error);
  }
});

/**
 * Runs the ported matching behavior through the gate and file stores, including unbash 6's changed AST shapes.
 */
void test('command gate resolves literal invocations, exceptions, and action precedence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-permission-gate-'));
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
  globalStore.config = parseConfig({
    permissions: {
      commands: [
        {command: 'gh auth', action: 'deny'},
        {command: 'cloud', action: 'deny', passthrough: ['--help', 'schema list']},
      ],
    },
  });
  await globalStore.save();
  projectStore.config = parseConfig({
    permissions: {
      commands: [
        {command: 'gh auth status', action: 'allow'},
        {command: 'git', action: 'ask'},
        {command: 'git status', action: 'allow'},
        {command: 'terraform', action: 'stage'},
        {command: 'rm', action: 'deny'},
      ],
    },
  });
  await projectStore.save();
  let choice: string | undefined = 'Deny';
  const steering = ' inspect first ';
  const sent: string[] = [];
  const gate = new Permissions({
    /**
     * Captures steering without starting another model run.
     */
    sendUserMessage(message: string) {
      sent.push(message);
    },
  } as unknown as ExtensionAPI, new PermissionConfig(root));
  const ctx = {
    cwd: root, mode: 'tui', hasUI: true, ui: {
      /**
       * Supplies the selected approval outcome without terminal interaction.
       */
      async select() {
        return choice;
      },
      /**
       * Supplies steering only when the gate requests it.
       */
      async input() {
        return steering;
      },
    },
  } as unknown as ExtensionContext;
  const denied = [
    'gh auth status',
    '/opt/bin/gh auth status',
    'FOO=bar gh auth status',
    'gh auth status | cat',
    'echo "$(gh auth status)"',
    'echo `gh auth status`',
    'cat <(gh auth status)',
    'if false; then true; elif gh auth status; then true; fi',
    'time ! gh auth status',
    '[[ x && $(gh auth status) ]]',
    '[[ ! x || $(gh auth status) ]]',
    'echo [$(gh auth status)]',
    '(( x = $(gh auth status) ))',
    'x[$(gh auth status)]=value',
    'echo >$(gh auth status)',
    // eslint-disable-next-line no-template-curly-in-string -- This is Bash parameter expansion, not a JavaScript template.
    'echo ${x:-$(gh auth status)}',
    'for x in $(gh auth status); do true; done',
    'f() { gh auth status; }; f',
    'cloud -- --help',
    'cloud schema other list',
  ];
  for (const command of denied) {
    assert.equal((await gate.check(command, ctx))?.block, true, command);
  }

  const allowed = [
    'git status',
    'cloud --help',
    'cloud schema list',
    'echo "gh auth status"',
    '$CLI auth status',
    'env gh auth status',
    'bash -c \'gh auth status\'',
    'gh repo view',
    '# gh auth status',
    'gh auth\nstatus',
    'gh auth status &&',
    `gh auth ${'x'.repeat(64 * 1024)}`,
  ];
  for (const command of allowed) {
    assert.equal(await gate.check(command, ctx), undefined, command);
  }

  assert.equal((await gate.check('terraform plan && rm file', ctx))?.terminate, undefined);
  assert.match((await gate.check('terraform plan && rm file', ctx))?.reason ?? '', /Denied/v);
  assert.equal((await gate.check('terraform plan && git push', ctx))?.terminate, true);
  assert.equal((await gate.check('terraform plan', {...ctx, mode: 'rpc'}))?.block, true);
  assert.equal((await gate.check('git push', {...ctx, hasUI: false}))?.block, true);
  choice = 'Allow once';
  assert.equal(await gate.check('git push', ctx), undefined);
  choice = undefined;
  assert.equal((await gate.check('git push', ctx))?.block, true);
  choice = 'Allow for this session';
  assert.equal(await gate.check('git push', ctx), undefined);
  choice = 'Deny';
  assert.equal(await gate.check('git push', ctx), undefined);
  assert.equal((await gate.check('git push origin other', ctx))?.block, true);
  choice = 'Deny and steer…';
  assert.equal((await gate.check('git reset', ctx))?.block, true);
  assert.deepEqual(sent, ['inspect first']);

  globalStore.config.permissions!.commands!.push({command: 'git push', action: 'deny'});
  await globalStore.save();
  assert.equal((await gate.check('git push', ctx))?.block, true, 'live denials override cached approvals');
  await writeFile(projectStore.path, '{');
  await assert.rejects(gate.check('git status', ctx), Error);
  await mkdir(join(root, 'other'));
  const isolated = new ConfigStore(join(root, 'other', 'safetypin.json'));
  assert.deepEqual(await isolated.load(), {});
});

/**
 * Uses Pi's real session tree to ensure continuation sees a new recorded result, never merely process completion.
 */
void test('staged commands resume once after recorded host output without replacing user Bash', async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-permission-stage-'));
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
  const {projectStore} = getConfigStores(root);
  projectStore.config = parseConfig({permissions: {commands: [{command: 'terraform', action: 'stage'}]}});
  await projectStore.save();
  const handlers = new Map<string, (event: never, ctx: ExtensionContext) => unknown>();
  const messages: Array<{customType: string; content: string; display: boolean}> = [];
  const sessionManager = SessionManager.inMemory(root);
  const pi = {
    /**
     * Captures the same handlers Pi dispatches at runtime.
     */
    on(name: string, handler: (event: never, ctx: ExtensionContext) => unknown) {
      handlers.set(name, handler);
    },
    sendMessage(message: {customType: string; content: string; display: boolean}, options: {triggerTurn: boolean}) {
      assert.equal(options.triggerTurn, true);
      assert.equal(sessionManager.getBranch().at(-1)?.type, 'message');
      messages.push(message);
    },
  } as unknown as ExtensionAPI;
  let editor = '';
  const notices: string[] = [];
  const ctx = {
    cwd: root, mode: 'tui', hasUI: true, sessionManager, ui: {
      /**
       * Models the user's editor without replacing Pi's terminal.
       */
      getEditorText() {
        return editor;
      },
      /**
       * Makes staged text observable before any execution result exists.
       */
      setEditorText(text: string) {
        editor = text;
      },
      /**
       * Captures warnings about user text and additional blocked commands.
       */
      notify(message: string) {
        notices.push(message);
      },
    },
  } as unknown as ExtensionContext;
  const permissions = new Permissions(pi);
  permissions.register();
  t.after(() => {
    permissions.staging.clear();
  });
  t.mock.timers.enable({apis: ['setInterval']});
  await handlers.get('session_start')!({} as never, ctx);
  assert.equal(handlers.has('user_bash'), false, 'no shell interception or Sloppi-specific event bus');
  assert.equal(handlers.has('permissions'), false);
  sessionManager.appendMessage({
    role: 'bashExecution', command: 'terraform plan', output: 'old result', exitCode: 0, cancelled: false, truncated: false, timestamp: 1,
  });
  const result = await handlers.get('tool_call')!({toolName: 'bash', input: {command: 'terraform plan'}} as never, ctx) as ToolCallEventResult;
  assert.equal(result.block, true);
  assert.equal(result.terminate, true);
  await handlers.get('tool_call')!({toolName: 'bash', input: {command: 'terraform apply'}} as never, ctx);
  assert.equal(editor, '');
  handlers.get('agent_settled')!({aborted: false} as never, ctx);
  assert.equal(editor, '!terraform plan');
  assert.ok(notices.some(message => message.includes('additional host-routed')));
  t.mock.timers.tick(1000);
  assert.equal(messages.length, 0, 'old results cannot trigger continuation');
  sessionManager.appendMessage({
    role: 'bashExecution', command: 'terraform plan', output: 'reviewed output', exitCode: 1, cancelled: false, truncated: false, timestamp: 2,
  });
  t.mock.timers.tick(100);
  assert.equal(messages.length, 1, 'nonzero exits are still useful results');
  assert.equal(messages[0]?.customType, 'safetypin-permissions-stage-continue');
  t.mock.timers.tick(1000);
  assert.equal(messages.length, 1);

  editor = 'user draft';
  await permissions.check('terraform plan', ctx);
  handlers.get('agent_settled')!({aborted: false} as never, ctx);
  assert.equal(editor, 'user draft');
  assert.ok(notices.some(message => message.includes('editor contains user text')));

  for (const outcome of ['cancelled', 'excluded', 'different', 'shutdown', 'aborted', 'tree', 'new-run']) {
    editor = '';
    await permissions.check('terraform plan', ctx);
    handlers.get('agent_settled')!({aborted: outcome === 'aborted'} as never, ctx);
    // eslint-disable-next-line unicorn/prefer-switch -- Keep lifecycle steps inline without switch breaks inside the scenario loop.
    if (outcome === 'shutdown') {
      handlers.get('session_shutdown')!({} as never, ctx);
    } else if (outcome === 'tree') {
      handlers.get('session_tree')!({} as never, ctx);
    } else if (outcome === 'new-run') {
      await handlers.get('before_agent_start')!({} as never, ctx);
    }

    sessionManager.appendMessage({
      role: 'bashExecution', command: outcome === 'different' ? 'echo unrelated' : 'terraform plan', output: 'output', exitCode: 0,
      cancelled: outcome === 'cancelled', excludeFromContext: outcome === 'excluded', truncated: false, timestamp: 3,
    });
    t.mock.timers.tick(100);
    assert.equal(messages.length, 1, outcome);
  }
});

/**
 * Checks actual replacement failures and symlinks so atomic policy saves cannot destroy an existing configuration link.
 */
void test('atomic configuration saves retain symlinks and clean up failed replacements', async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-permission-atomic-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const target = new ConfigStore(join(root, 'actual.json'));
  target.config = parseConfig({sandbox: {network: ['example.com']}});
  await target.save();
  const linked = new ConfigStore(join(root, 'linked.json'));
  await symlink('actual.json', linked.path);
  await linked.load();
  linked.config.permissions = {commands: [{command: 'gh', action: 'ask'}]};
  await linked.save();
  assert.equal(await readlink(linked.path), 'actual.json');
  assert.deepEqual((await target.load()).permissions?.commands, [{command: 'gh', action: 'ask'}]);
  assert.equal(target.config.sandbox?.network?.[0]?.destination, 'https://example.com');
  const original = await readFile(target.path, 'utf8');
  linked.path = join(root, 'directory');
  await mkdir(linked.path);
  await assert.rejects(linked.save(), Error);
  assert.equal((await readdir(root)).some(name => name.endsWith('.tmp')), false);
  assert.equal(await readFile(target.path, 'utf8'), original);
  linked.path = join(root, 'dangling.json');
  await symlink('missing.json', linked.path);
  await assert.rejects(linked.save(), /ENOENT/v);
  assert.equal(await readlink(linked.path), 'missing.json');
});

/**
 * Exercises structured matching through real configuration files and the gate, not just parser internals.
 */
void test('structured permissions consume declared options and apply exceptions before their own rule', async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-structured-permissions-'));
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
  globalStore.config = parseConfig({
    permissions: {
      commands: [{
        command: 'git', arguments: ['push'], action: 'deny',
        options: {
          '-C': {takesValue: true}, '-c': {takesValue: true}, '--directory': {takesValue: true}, '--no-pager': {takesValue: false},
        },
        passthrough: [
          {options: {'--help': {takesValue: false}}},
          {arguments: ['push'], options: {'--dry-run': {takesValue: false}}},
        ],
      }],
    },
  });
  projectStore.config = parseConfig({
    permissions: {
      commands: [
        {command: 'git', action: 'ask'},
        {command: 'git status', action: 'allow'},
        {command: 'git push', action: 'allow'},
        {
          command: 'deploy', arguments: ['release'], options: {'--profile': {takesValue: true}}, action: 'stage',
        },
        {
          command: 'deploy', arguments: ['release', 'preview'], options: {'--profile': {takesValue: true}}, action: 'allow',
        },
      ],
    },
  });
  await globalStore.save();
  await projectStore.save();
  const gate = new Permissions({} as ExtensionAPI, new PermissionConfig(root));
  let choice = 'Deny';
  const ctx = {
    cwd: root, mode: 'tui', hasUI: true, ui: {
      /**
       * Distinguishes the executable fallback prompt from a global denial.
       */
      async select() {
        return choice;
      },
    },
  } as unknown as ExtensionContext;
  for (const command of [
    'git push origin main',
    'git -C repo push',
    '/usr/bin/git -C repo -c key=value --no-pager push',
    'git --directory=repo push',
    'git --directory= push',
    'git -C first -C second push',
    'git --directory repo push',
    'git push -C repo',
    'git -- push',
    'git -C --help push',
    'git --directory=--help push',
    'git push -- --help',
    'git push -- --dry-run',
    'git push && git -C repo status',
    'echo "$(git -C repo push)"',
    'cat <(git --no-pager push)',
  ]) {
    assert.match((await gate.check(command, ctx))?.reason ?? '', /Denied by global/v, command);
  }

  for (const command of [
    'git -C push status',
    'git --unknown repo push',
    'git -Crepo push',
    'git -abc push',
    'git -C',
    'git -C -- push',
    'git --no-pager=yes push',
    'git push -C',
    'git --unknown --help push',
    'git -C "$REPO" push',
    'git --help',
    'git -C repo push --help',
    'git push --dry-run',
    'git --dry-run push',
    'git -C --dry-run status',
  ]) {
    assert.equal((await gate.check(command, ctx))?.reason, 'Command blocked by user.', command);
  }

  assert.equal(await gate.check('git status push', ctx), undefined);
  assert.equal(await gate.check('git status --dry-run', ctx), undefined);
  assert.equal(await gate.check('echo "git -C repo push"', ctx), undefined);
  assert.equal((await gate.check('deploy --profile prod release', ctx))?.terminate, true);
  assert.equal(await gate.check('deploy --profile prod release preview', ctx), undefined, 'the longer structured selector wins');
  assert.equal(await gate.check('deploy --profile release status', ctx), undefined);
  choice = 'Allow once';
  assert.equal(await gate.check('git --unknown repo push', ctx), undefined);
  assert.match((await gate.check('git -C repo push', ctx))?.reason ?? '', /Denied by global/v);

  // A passthrough skips one rule, not another command in the same submitted call.
  assert.match((await gate.check('git push --dry-run && git push', ctx))?.reason ?? '', /Denied by global/v);
  const effective = (await loadConfig(root)).permissions!.commands!;
  assert.equal(effective.filter(rule => rule.command === 'git' && rule.arguments?.[0] === 'push').length, 1);
  assert.equal(effective.some(rule => rule.command === 'git push'), false, 'a literal selector cannot replace an equivalent global structured denial');

  for (const rule of [
    {arguments: []},
    {arguments: ['two words']},
    {options: {'-C': {takesValue: 'yes'}}},
    {options: {'-C': {}}},
    {options: {'-C': {takesValue: true, unknown: true}}},
    {passthrough: [{options: {'--help': {takesValue: false}}, unknown: true}]},
    {options: {'-abc': {takesValue: false}}},
    {options: {'--x=y': {takesValue: true}}},
    {passthrough: [{}]},
    {passthrough: [{options: {}}]},
    {passthrough: [{arguments: []}]},
    {options: {'-C': {takesValue: true}}, passthrough: [{options: {'-C': {takesValue: false}}}]},
  ]) {
    assert.throws(() => parseConfig({permissions: {commands: [{command: 'git', action: 'ask', ...rule}]}}), Error);
  }

  assert.throws(() => parseConfig({
    permissions: {
      commands: [
        {command: 'git push', action: 'ask'},
        {command: 'git', arguments: ['push'], action: 'deny'},
      ],
    },
  }), /Duplicate permission command/v);
});
