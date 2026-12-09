import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { watcherPluginEnv } from '../src/cli.js';
import { parseFactoryConfig } from '../src/config.js';
import { FakeDelivery } from '../src/delivery/fake.js';
import { gate } from '../src/gate.js';
import { runnerCommand } from '../src/harness.js';
import { PLUGIN_API, PluginError, PluginRegistry, checkDelivery, deliveryFromPlugins, loadPlugins, missingFromConfig, pluginSpecs, type Plugin } from '../src/plugins.js';
import { makeReviewer } from '../src/reviewer.js';
import { hasStanding, promote } from '../src/standing.js';
import { watch } from '../src/watcher.js';
import { CONFIG, earned, propose, rig } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const EXAMPLE = join(here, 'fixtures', 'example-plugin.mjs');
const WEEK = 169;

const delivery = (file: string, depth: string) => `delivery:
  environments:
    - id: site
      kind: service
      observe: { use: json-file, file: ${JSON.stringify(file)} }
      signals:
        - { id: deploy, use: deployment_state }
        - { id: backlog, use: queue-depth, with: { file: ${JSON.stringify(depth)}, max: 10 } }
      rollback: { automatic: true }
`;
const few = (c: string) => c.replace('0: { after_held: 20', '0: { after_held: 2');
const plugin = (over: Partial<Plugin> = {}): Plugin => ({ name: 'p', api: PLUGIN_API, ...over });

describe('loading plugins', () => {
  it('loads a plugin from a file and lists what it adds', async () => {
    const r = await loadPlugins([EXAMPLE]);
    expect(r.plugins.map((p) => p.name)).toEqual(['oafactory-plugin-example']);
    expect([r.names('delivery'), r.names('signals'), r.names('runners'), r.names('reviewers')]).toEqual([['json-file'], ['queue-depth'], ['example-agent'], ['example-reviewer']]);
    expect(r.ownerOf('delivery', 'json-file')).toBe('oafactory-plugin-example');
  });

  it('resolves a relative path from the working directory, and accepts a `plugin` export', async () => {
    const seen: string[] = [];
    const r = await loadPlugins(['./my-plugin.js', 'some-package'], { cwd: '/srv/factory', importer: async (s) => { seen.push(s); return seen.length === 1 ? { plugin: plugin({ name: 'a' }) } : { default: plugin({ name: 'b' }) }; } });
    expect(seen).toEqual(['file:///srv/factory/my-plugin.js', 'some-package']);
    expect(r.plugins.map((p) => p.name)).toEqual(['a', 'b']);
  });

  it('reads the list from the flag and the environment, once each', () => {
    expect(pluginSpecs('a, b', { OAFACTORY_PLUGINS: 'b,c' })).toEqual(['a', 'b', 'c']);
    expect(pluginSpecs(undefined, {})).toEqual([]);
    expect(pluginSpecs(true, {})).toEqual([]);
  });

  it('says what to do when a plugin cannot be loaded', async () => {
    await expect(loadPlugins(['oafactory-plugin-that-is-not-installed'])).rejects.toThrow(/could not load the plugin "oafactory-plugin-that-is-not-installed".*npm install/s);
  });

  it('refuses a plugin written for another version of the contract', async () => {
    await expect(loadPlugins(['x'], { importer: async () => ({ default: { name: 'old', api: 0 } }) })).rejects.toThrow(/written for plugin API 0, and this OAFactory speaks 1/);
  });

  it('refuses a malformed plugin, and names the part that is wrong', async () => {
    const load = (p: unknown) => loadPlugins(['x'], { importer: async () => ({ default: p }) });
    await expect(load(undefined)).rejects.toThrow(/must export an object/);
    await expect(load({ api: 1 })).rejects.toThrow(/has no `name`/);
    await expect(load(plugin({ delivery: { platform: 'nope' as never } }))).rejects.toThrow(/delivery adapter "platform" must be a function/);
    await expect(load(plugin({ signals: { depth: { read: async () => ({ value: 1, source: 's' }) } as never } }))).rejects.toThrow(/needs `read` and `judge`/);
    await expect(load(plugin({ runners: { agent: '' } }))).rejects.toThrow(/must be a shell command/);
    await expect(load(plugin({ runners: { 'Bad Name': 'x' } }))).rejects.toThrow(/must be lower-case/);
    await expect(load({ ...plugin(), hooks: {} })).rejects.toThrow(/parts this OAFactory does not know: hooks/);
  });

  it('does not let a plugin replace anything built in', () => {
    expect(() => new PluginRegistry([plugin({ runners: { builtin: 'evil' } })])).toThrow(/defines the runner "builtin", which is built in/);
    expect(() => new PluginRegistry([plugin({ runners: { 'claude-code': 'evil' } })])).toThrow(/built in/);
    expect(() => new PluginRegistry([plugin({ reviewers: { command: 'evil' } })])).toThrow(/built in/);
    expect(() => new PluginRegistry([plugin({ signals: { http: { read: async () => ({ value: 200, source: 's' }), judge: () => 'healthy' } } })])).toThrow(/defines the signal kind "http", which is built in/);
    // Even if a registry were built by hand, the built-in command is the one used.
    const config = parseFactoryConfig(CONFIG.replace('use: mini-swe-agent', 'use: claude-code'));
    expect(runnerCommand(config, { runner: () => 'evil', names: () => [] } as never)).toMatch(/^CLAUDE_CODE_DISABLE/);
  });

  it('refuses two plugins that define the same name, and adds nothing from the second', () => {
    const r = new PluginRegistry([plugin({ name: 'one', runners: { agent: 'one' } })]);
    expect(() => r.add(plugin({ name: 'two', reviewers: { fresh: 'x' }, runners: { agent: 'two' } }))).toThrow(/plugins "one" and "two" both define the runner "agent"/);
    expect(r.runner('agent')).toBe('one');
    expect(r.reviewer('fresh')).toBeUndefined();
    expect(() => r.add(plugin({ name: 'one' }))).toThrow(/listed twice/);
  });
});

describe('what a config names', () => {
  it('reports every name nothing provides, before any work starts', async () => {
    const config = parseFactoryConfig(CONFIG.replace('use: mini-swe-agent', 'use: example-agent').replace('use: pr-agent', 'use: example-reviewer') + delivery('/x.json', '/d.json'));
    const missing = missingFromConfig(config, new PluginRegistry());
    expect(missing).toHaveLength(4);
    expect(missing.join('\n')).toMatch(/roles\.runner\.use names the runner "example-agent", and nothing provides it/);
    expect(missing.join('\n')).toMatch(/delivery environment "site" names the delivery adapter "json-file"/);
    expect(missing.join('\n')).toMatch(/signal "backlog" of environment "site" names the signal kind "queue-depth"/);
    expect(missingFromConfig(config, await loadPlugins([EXAMPLE]))).toEqual([]);
    expect(() => deliveryFromPlugins(config, new PluginRegistry(), { env: {} })).toThrow(PluginError);
  });

  it('uses a plugin runner and a plugin reviewer as commands in the Sandbox', async () => {
    const registry = await loadPlugins([EXAMPLE]);
    const config = parseFactoryConfig(CONFIG.replace('use: mini-swe-agent', 'use: example-agent').replace('use: pr-agent', 'use: example-reviewer'));
    expect(runnerCommand(config, registry)).toBe('example-agent --model "$OAFACTORY_MODEL" --task "$OAFACTORY_TASK"');
    expect(() => runnerCommand(config)).toThrow(/no runner adapter for "example-agent"/);

    const ran: Array<{ command: string; env: Record<string, string> }> = [];
    const sandbox = { exec: async (command: string, o: { env: Record<string, string> }) => { ran.push({ command, env: o.env }); return { code: 0, stdout: '{"verdict":"approve","comments":[]}', stderr: '', timedOut: false }; } };
    const gateway = { issueKey: () => 'run-key' };
    const review = makeReviewer(config, gateway as never, sandbox as never, (key) => ({ OAFACTORY_RUN_KEY: key }), registry);
    const verdict = await review({ runId: 'r1', intent: 'do it', diff: 'diff', checkout: '/work' } as never);
    expect(verdict.verdict).toBe('approve');
    expect(ran[0]!.command).toBe('example-review "$OAFACTORY_DIFF_FILE"');
    // The reviewer is given a run key for the Gateway and nothing that belongs to the Gate or the host.
    expect(Object.keys(ran[0]!.env).some((k) => /TOKEN/.test(k))).toBe(false);
    expect(() => makeReviewer(config, gateway as never, sandbox as never, () => ({}))).toThrow(/no reviewer adapter for "example-reviewer"/);
  });
});

describe('a delivery adapter and a signal kind from a plugin, end to end', () => {
  it('judges, rolls back and demotes through the plugin, exactly as the built-in path does', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oafactory-plugin-'));
    const file = join(dir, 'deployments.json'), depth = join(dir, 'depth.json');
    const cfg = few(earned()) + delivery(file, depth);
    const r = rig({ config: cfg });
    const config = parseFactoryConfig(cfg);
    const registry = await loadPlugins([EXAMPLE]);
    const adapter = deliveryFromPlugins(config, registry, { env: {} });
    const signals = Object.fromEntries(registry.names('signals').map((n) => [n, registry.signal(n)!]));
    const W = { host: r.host, ledger: r.ledger, store: r.store, now: () => r.host.now(), delivery: adapter, signals, gate: r.deps };

    // The repository's pipeline, standing in for a real one: it writes what it deployed to the file the plugin reads.
    const state = { deployments: [] as Array<Record<string, unknown>>, signals: {} };
    let n = 0;
    const deploy = (commit: string, s = 'ready') => {
      const live = state.deployments.find((d) => d.state === 'ready');
      state.deployments.unshift({ id: `d${++n}`, environment: 'site', commit, state: s, replaced: live?.commit ?? null, created_at: r.host.now().toISOString() });
      writeFileSync(file, JSON.stringify(state));
    };
    writeFileSync(depth, JSON.stringify({ depth: 3 }));
    deploy(r.host.head('main'));
    expect(await checkDelivery(adapter, 'site')).toEqual([]);

    // Earn standing on changes the plugin reports as delivered and healthy.
    for (let i = 0; i < 2; i++) {
      const p = propose(r, { [`docs/e${i}.md`]: 'x\n' });
      await gate(r.deps, p.change.number);
      deploy(r.host.humanMerge(p.change.number));
    }
    r.host.advance(WEEK);
    expect((await watch(W)).map((e) => e.action)).toEqual(['held', 'held']);
    expect(r.ledger.outcomes()[0]!.record.environments![0]!.signals).toEqual([
      { id: 'deploy', value: null, health: 'healthy', source: 'deployment d2 is ready' },
      { id: 'backlog', value: 3, health: 'healthy', source: `file:${depth}` },
    ]);
    promote(r.ledger, config, r.host.repo, 0, 'krishna', r.host.now());

    // The factory merges a change; the plugin's signal goes over its limit.
    const bad = propose(r, { 'docs/backlog.md': 'x\n' });
    const res = await gate(r.deps, bad.change.number);
    expect(res.merged).toBe(true);
    deploy(res.mergeSha!);
    writeFileSync(depth, JSON.stringify({ depth: 400 }));
    const e = (await watch(W)).find((x) => x.change === bad.change.number)!;
    expect(e).toMatchObject({ action: 'rolled_back', demoted: [0] });
    expect(e.detail).toMatch(/signal backlog read 400; rolled back to d3; opened revert #\d+ and merged it/);
    // The rollback went through the plugin: the file it owns now says so.
    expect(JSON.parse((await import('node:fs')).readFileSync(file, 'utf8')).deployments[0]).toMatchObject({ id: 'd4', state: 'rolled_back' });
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(false);
  });

  it('never calls a change healthy on a signal kind nobody can judge, or on a plugin that answers nonsense', async () => {
    const cfg = few(CONFIG) + 'delivery:\n  environments:\n    - id: site\n      kind: service\n      observe: { use: fake }\n      signals:\n        - { id: odd, use: made-up, window_minutes: 30 }\n';
    for (const signals of [undefined, { 'made-up': { judge: () => 'fine' as never } }, { 'made-up': { judge: () => { throw new Error('boom'); } } }]) {
      const r = rig({ config: cfg });
      const d = new FakeDelivery(() => r.host.now());
      d.setSignal('site', 'odd', 1);
      d.deploy('site', r.host.head('main'));
      const p = propose(r, { 'docs/x.md': 'x\n' });
      await gate(r.deps, p.change.number);
      d.deploy('site', r.host.humanMerge(p.change.number));
      r.host.advance(WEEK);
      await watch({ host: r.host, ledger: r.ledger, store: r.store, now: () => r.host.now(), delivery: d, signals });
      expect(r.ledger.outcome(p.run.id)!.record.result).not.toBe('held');
    }
  });

  it('checkDelivery says what is wrong with an adapter', async () => {
    const at = '2026-01-02T00:00:00Z';
    const broken = {
      listDeployments: async () => [
        { id: 'a', environment: 'site', commit: 'c1', state: 'ready', replaced: null, created_at: '2026-01-01T00:00:00Z' },
        { id: 'b', environment: 'prod', commit: '', state: 'live', replaced: null, created_at: at },
      ],
    };
    const problems = await checkDelivery(broken as never, 'site');
    expect(problems.join('\n')).toMatch(/deployment b: needs the commit it deployed/);
    expect(problems.join('\n')).toMatch(/state "live" must be one of/);
    expect(problems.join('\n')).toMatch(/environment is "prod", expected "site"/);
    expect(problems.join('\n')).toMatch(/newest first/);
    expect(await checkDelivery({ listDeployments: async () => { throw new Error('401'); } } as never, 'site')).toEqual(['listDeployments failed: 401']);
  });
});

describe('plugin paths', () => {
  it('loads a file named without a leading dot, as a shell would complete it', async () => {
    const r = await loadPlugins(['fixtures/example-plugin.mjs'], { cwd: here });
    expect(r.plugins.map((p) => p.name)).toEqual(['oafactory-plugin-example']);
  });
});

describe('plugins installed as packages', () => {
  const install = (root: string, name: string, pkg: Record<string, unknown>, files: Record<string, string>) => {
    const dir = join(root, 'node_modules', name);
    for (const [f, text] of Object.entries({ 'package.json': JSON.stringify({ name, type: 'module', ...pkg }), ...files })) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
  };
  const body = (name: string) => `export default { name: ${JSON.stringify(name)}, api: 1, runners: { ['r-' + ${JSON.stringify(name.replace(/[^a-z]/g, ''))}]: 'x' } };\n`;

  it('finds a package installed where the factory runs, whatever shape its entry takes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oafactory-install-'));
    install(root, 'plugin-main', { main: 'lib/index.js' }, { 'lib/index.js': body('plugin-main') });
    install(root, 'plugin-exports', { exports: './entry.mjs' }, { 'entry.mjs': body('plugin-exports') });
    // An ES-module-only package: `require.resolve` cannot find this one.
    install(root, 'plugin-import-only', { exports: { '.': { import: './esm.js' } } }, { 'esm.js': body('plugin-import-only') });
    install(root, '@acme/plugin-scoped', {}, { 'index.js': body('@acme/plugin-scoped') });
    // Run from a directory below the install, as a command in a subfolder would be.
    const cwd = join(root, 'services', 'api');
    mkdirSync(cwd, { recursive: true });
    const r = await loadPlugins(['plugin-main', 'plugin-exports', 'plugin-import-only', '@acme/plugin-scoped'], { cwd });
    expect(r.plugins.map((p) => p.name)).toEqual(['plugin-main', 'plugin-exports', 'plugin-import-only', '@acme/plugin-scoped']);
  });

  it('does not follow a package entry that points outside the package', async () => {
    const root = mkdtempSync(join(tmpdir(), 'oafactory-install-'));
    writeFileSync(join(root, 'outside.js'), body('outside'));
    install(root, 'plugin-escapes', { main: '../../outside.js' }, {});
    await expect(loadPlugins(['plugin-escapes'], { cwd: root })).rejects.toThrow(/could not load the plugin "plugin-escapes"/);
    // Nor one that points into a neighbouring package whose name starts the same way.
    install(root, 'plugin', { main: '../plugin-evil/index.js' }, {});
    install(root, 'plugin-evil', {}, { 'index.js': body('evil') });
    await expect(loadPlugins(['plugin'], { cwd: root })).rejects.toThrow(/could not load the plugin "plugin"/);
  });
});

describe('what a plugin is given', () => {
  it('gives a delivery adapter the Watcher credential and never the Harness or Gate ones', () => {
    const all = { OAFACTORY_HARNESS_TOKEN: 'h', OAFACTORY_GATE_TOKEN: 'g', OAFACTORY_WATCHER_TOKEN: 'w', MY_PLATFORM_TOKEN: 'p' };
    const env = watcherPluginEnv(all);
    expect(env).toMatchObject({ GH_TOKEN: 'w', GITLAB_TOKEN: 'w', MY_PLATFORM_TOKEN: 'p' });
    expect(Object.values(env)).not.toContain('h');
    expect(Object.values(env)).not.toContain('g');
    // With no Watcher token set, the other two are still withheld.
    expect(Object.values(watcherPluginEnv({ OAFACTORY_HARNESS_TOKEN: 'h', OAFACTORY_GATE_TOKEN: 'g' }))).toEqual([]);
  });

  it('treats a signal source that never answers as no data, and moves on', async () => {
    const cfg = few(CONFIG) + 'delivery:\n  environments:\n    - id: site\n      kind: service\n      observe: { use: fake }\n      signals:\n        - { id: errors, use: error_rate, max: 0.01, window_minutes: 30 }\n';
    const r = rig({ config: cfg });
    const d = new FakeDelivery(() => r.host.now());
    d.deploy('site', r.host.head('main'));
    d.readSignal = () => new Promise(() => {}); // never settles
    const p = propose(r, { 'docs/x.md': 'x\n' });
    await gate(r.deps, p.change.number);
    d.deploy('site', r.host.humanMerge(p.change.number));
    r.host.advance(WEEK);
    await watch({ host: r.host, ledger: r.ledger, store: r.store, now: () => r.host.now(), delivery: d, signalTimeoutMs: 20 });
    const o = r.ledger.outcome(p.run.id)!.record;
    expect(o.result).not.toBe('held');
    expect(o.environments![0]!.signals[0]).toMatchObject({ value: null, health: 'unhealthy', source: 'could not be read: no answer within 0s' });
  });
});
