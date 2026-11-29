import process from 'node:process';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {
  ConfigStore,
  getConfigStores,
  getDefaultConfig,
  loadConfig,
  mergeConfigs,
  networkRuleSchema,
  parseConfig,
  requestSchema,
} from '../src/config/index.ts';
/**
 * Uses disposable stores so configuration discovery never touches user settings.
 */
void test('configuration discovery, scoped saves, defaults, and additive policy', {timeout: 15_000}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'safetypin-config-')));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const cwd = join(root, 'project');
  const agent = join(root, 'agent');
  await mkdir(cwd);
  await mkdir(agent);
  const previousEnv = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  t.after(() => {
    if (previousEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousEnv;
    }
  });
  const {globalStore, projectStore} = getConfigStores(cwd);
  assert.equal(globalStore.path, join(agent, 'safetypin.json'));
  assert.equal(projectStore.path, join(cwd, '.pi', 'safetypin.json'));
  assert.deepEqual(await globalStore.load(), {});
  assert.deepEqual(await projectStore.load(), {});
  const skills = join(root, 'actual skills');
  await mkdir(skills);
  await symlink(skills, join(agent, 'skills'));
  const defaults = await getDefaultConfig(cwd);
  assert.deepEqual(defaults.sandbox?.filesystem?.allowWrite, [cwd]);
  assert.deepEqual(defaults.sandbox?.filesystem?.denyRead, [homedir()]);
  assert.equal(defaults.sandbox?.isolatedHome, false);
  for (const path of [cwd, skills, join(agent, 'skills'), join(agent, 'git'), join(agent, 'npm'), join(homedir(), '.agents', 'skills')]) {
    assert.ok(defaults.sandbox?.filesystem?.allowRead?.includes(path), path);
  }

  const runtimeVendor = fileURLToPath(new URL('../vendor', import.meta.resolve('@anthropic-ai/sandbox-runtime')));
  assert.equal(defaults.sandbox?.filesystem?.allowRead?.includes(runtimeVendor), process.platform === 'linux');
  assert.ok(!defaults.sandbox?.filesystem?.allowWrite?.includes(runtimeVendor));

  globalStore.config = parseConfig({sandbox: {network: [{destination: 'example.com', access: 'allow', requests: [{methods: ['get']}]}, {destination: 'blocked.example', access: 'block'}]}});
  await globalStore.save();
  const globalBytes = await readFile(globalStore.path, 'utf8');
  projectStore.config = parseConfig({sandbox: {isolatedHome: true, network: ['example.com', 'blocked.example']}});
  await projectStore.save();
  assert.equal(await readFile(globalStore.path, 'utf8'), globalBytes);
  const projectBytes = await readFile(projectStore.path, 'utf8');
  const loaded = await loadConfig(cwd);
  assert.equal(loaded.sandbox?.isolatedHome, true);
  assert.equal(loaded.sandbox?.network?.length, 4);
  assert.deepEqual((loaded.sandbox?.network?.[0] as {
    requests?: unknown;
  })?.requests, [{methods: ['GET']}]);
  assert.equal(loaded.sandbox?.network?.[1]?.access, 'block');
  assert.deepEqual(loaded.sandbox?.filesystem, defaults.sandbox?.filesystem);
  assert.ok(!projectBytes.includes('filesystem'));
  globalStore.config = {sandbox: {isolatedHome: false}};
  await globalStore.save();
  assert.equal(await readFile(projectStore.path, 'utf8'), projectBytes);
  assert.deepEqual(await projectStore.load(), projectStore.config);
  assert.equal(mergeConfigs(defaults, {sandbox: {isolatedHome: true}}).sandbox?.isolatedHome, true);
  assert.deepEqual((await getDefaultConfig(homedir())).sandbox?.filesystem?.denyRead, []);
  delete process.env.PI_CODING_AGENT_DIR;
  assert.equal(getConfigStores(cwd).globalStore.path, join(homedir(), '.pi', 'agent', 'safetypin.json'));
});
/**
 * Invalid files must fail closed instead of being treated like missing configuration.
 */
void test('stores reject invalid JSON, fields, and duplicate canonical origins before saving', {timeout: 10_000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'safetypin-invalid-'));
  t.after(async () => rm(root, {recursive: true, force: true}));
  const store = new ConfigStore(join(root, 'config.json'));
  for (const text of ['{', 'null', '{"sandbox":{"isolatedHome":"yes"}}', '{"sandbox":{"network":["EXAMPLE.com:443/","https://example.com."]}}', '{"sandbox":{"filesystem":{"allowWrite":42}}}']) {
    await writeFile(store.path, text);
    await assert.rejects(store.load(), Error);
    assert.equal(await readFile(store.path, 'utf8'), text);
  }

  store.config = {sandbox: {network: [{destination: 'https://example.com', access: 'allow'}, {destination: 'https://example.com', access: 'block'}]}};
  const before = await readFile(store.path, 'utf8');
  await assert.rejects(store.save(), /Duplicate network destinations/v);
  assert.equal(await readFile(store.path, 'utf8'), before);
});
/**
 * Canonical origins must not silently widen a lossy destination or an empty filter.
 */
void test('destination and request validation at the configuration boundary', () => {
  for (const [input, expected] of [
    ['EXAMPLE.com:443/', 'https://example.com'],
    ['localhost:8080/', 'http://localhost:8080'],
    ['http://Example.com.:80', 'http://example.com'],
    ['https://example.com:8443', 'https://example.com:8443'],
    ['http://[::1]:8080', 'http://[::1]:8080'],
    ['http://[::ffff:127.0.0.1]:8080', 'http://127.0.0.1:8080'],
  ]) {
    assert.equal(networkRuleSchema.parse(input).destination, expected);
  }

  for (const input of ['', 'https://user:secret@example.com', '*.example.com', 'https://example.com/path', 'example.com?x=1', 'example.com#fragment', 'https://', 'ftp://example.com', 'example.com:0', 'example.com:65536', String.raw`example.com\evil`, 'exa mple.com']) {
    assert.equal(networkRuleSchema.safeParse(input).success, false, input);
  }

  for (const input of [
    {},
    {headers: {}},
    {methods: []},
    {paths: []},
    {paths: ['relative']},
    {pathPrefixes: ['/bad?query']},
    {headers: {'x-token': []}},
    JSON.parse('{"headers":{"__proto__":["secret"]}}'),
  ]) {
    assert.equal(requestSchema.safeParse(input).success, false, JSON.stringify(input));
  }

  assert.equal(networkRuleSchema.safeParse({destination: 'example.com', access: 'allow', requests: []}).success, false);
  assert.deepEqual(requestSchema.parse({methods: ['get'], headers: {'x-token': ['synthetic-secret']}}), {methods: ['GET'], headers: {'x-token': ['synthetic-secret']}});
});
