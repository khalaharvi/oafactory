import { describe, expect, it } from 'vitest';
import { parseFactoryConfig } from '../src/config.js';
import { compareVersions, npmDelivery, npmInstallSignal, type NpmDeps } from '../src/delivery/npm.js';
import type { Environment } from '../src/delivery/index.js';
import { gate } from '../src/gate.js';
import { PluginRegistry, checkDelivery, deliveryFromPlugins, missingFromConfig } from '../src/plugins.js';
import { hasStanding, promote } from '../src/standing.js';
import { watch } from '../src/watcher.js';
import { CONFIG, earned, propose, rig } from './helpers.js';

const DELIVERY = `delivery:
  environments:
    - id: packages
      kind: package
      observe: { use: npm, package: widgets }
      one_change_per_deployment: true
      signals:
        - { id: installs, use: npm-install, with: { package: widgets, run: [widgets, --version] } }
      rollback: { automatic: true }
`;
const environment = (over: Record<string, unknown> = {}): Environment =>
  ({ ...parseFactoryConfig(CONFIG + DELIVERY).delivery!.environments[0]!, observe: { use: 'npm', package: 'widgets', ...over } });

/** A registry and an `npm` that live in memory. */
function world(versions: Record<string, { gitHead?: string; at: string; deprecated?: string }>) {
  const state = { versions: { ...versions }, tags: { latest: Object.keys(versions).at(-1) ?? '' } as Record<string, string>, broken: new Set<string>() };
  const calls: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  const urls: string[] = [];
  const deps: NpmDeps = {
    fetch: async (url) => {
      urls.push(url);
      if (!url.includes('registry')) return { status: 200, json: async () => ({}) };
      return { status: 200, json: async () => ({
        'dist-tags': state.tags,
        time: Object.fromEntries(Object.entries(state.versions).map(([v, m]) => [v, m.at])),
        versions: Object.fromEntries(Object.entries(state.versions).map(([v, m]) => [v, { gitHead: m.gitHead, ...(m.deprecated ? { deprecated: m.deprecated } : {}) }])),
      }) };
    },
    exec: async (file, args, opts) => {
      calls.push({ file, args, env: opts.env });
      if (file === 'npm' && args[0] === 'dist-tag') { const [, version] = args[2]!.split('@'); state.tags[args[3]!] = version!; }
      else if (file === 'npm' && args[0] === 'deprecate') { const [, version] = args[1]!.split('@'); state.versions[version!]!.deprecated = args[2]!; }
      else if (file === 'npm' && args[0] === 'install') { if (state.broken.has(args.at(-1)!.split('@')[1]!)) return { code: 1, stdout: '', stderr: 'npm error ETARGET\nnpm error notarget No matching version' }; }
      else if (state.broken.has('run')) return { code: 2, stdout: '', stderr: 'boom' };
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  return { state, calls, urls, deps };
}

describe('npm delivery adapter', () => {
  it('reads published versions as deployments, newest first, each replacing the one before', async () => {
    const w = world({
      '1.0.0': { gitHead: 'aaa', at: '2026-01-01T00:00:00Z' },
      '1.1.0-beta.1': { gitHead: 'bbb', at: '2026-01-02T00:00:00Z' },
      '1.1.0': { gitHead: 'ccc', at: '2026-01-03T00:00:00Z', deprecated: 'broken' },
      '1.2.0': { at: '2026-01-04T00:00:00Z' },                  // no recorded commit
      '1.3.0': { gitHead: 'eee', at: '2026-01-05T00:00:00Z' },
    });
    const d = npmDelivery(environment(), { env: {} }, w.deps);
    expect(await d.listDeployments('packages')).toEqual([
      { id: '1.3.0', environment: 'packages', commit: 'eee', state: 'ready', replaced: 'ccc', created_at: '2026-01-05T00:00:00Z' },
      { id: '1.1.0', environment: 'packages', commit: 'ccc', state: 'rolled_back', replaced: 'aaa', created_at: '2026-01-03T00:00:00Z' },
      { id: '1.0.0', environment: 'packages', commit: 'aaa', state: 'ready', replaced: null, created_at: '2026-01-01T00:00:00Z' },
    ]);
    expect(await checkDelivery(d, 'packages')).toEqual([]);
    expect((await d.getDeployment('packages', '1.0.0')).commit).toBe('aaa');
    await expect(d.getDeployment('packages', '1.2.0')).rejects.toThrow(/no published version 1\.2\.0 with a recorded commit/);
    expect(w.urls[0]).toBe('https://registry.npmjs.org/widgets');
    // Prereleases are deployments only when asked for.
    expect((await npmDelivery(environment({ prereleases: true }), { env: {} }, w.deps).listDeployments('packages')).map((x) => x.id)).toContain('1.1.0-beta.1');
  });

  it('asks a scoped package and a private registry for the right address, and treats an unpublished package as no deployments', async () => {
    const w = world({});
    await npmDelivery(environment({ package: '@acme/widgets', registry: 'https://npm.acme.example/' }), { env: {} }, w.deps).listDeployments('packages');
    expect(w.urls).toEqual(['https://npm.acme.example/@acme%2fwidgets']);
    const missing = npmDelivery(environment(), { env: {} }, { fetch: async () => ({ status: 404, json: async () => ({}) }) });
    expect(await missing.listDeployments('packages')).toEqual([]);
    const down = npmDelivery(environment(), { env: {} }, { fetch: async () => ({ status: 503, json: async () => ({}) }) });
    await expect(down.listDeployments('packages')).rejects.toThrow(/the registry answered 503/);
  });

  it('refuses a config it cannot act on', () => {
    expect(() => npmDelivery(environment({ package: undefined }), { env: {} })).toThrow(/needs observe\.package/);
    expect(() => npmDelivery(environment({ package: 'widgets; rm -rf /' }), { env: {} })).toThrow(/needs observe\.package/);
    expect(() => npmDelivery(environment({ registry: 'http://insecure.example' }), { env: {} })).toThrow(/must be an https URL/);
  });

  it('rolls back by moving the tag first, then deprecating every newer version', async () => {
    const w = world({
      '1.0.0': { gitHead: 'aaa', at: '2026-01-01T00:00:00Z' },
      '1.1.0': { gitHead: 'bbb', at: '2026-01-02T00:00:00Z' },
      '1.2.0': { gitHead: 'ccc', at: '2026-01-03T00:00:00Z' },
    });
    const d = npmDelivery(environment(), { env: { NPM_TOKEN: 'secret-token', PATH: '/usr/bin', OAFACTORY_GATE_TOKEN: 'gate', AWS_SECRET: 'x' } }, w.deps);
    await d.requestRollback('packages', '1.0.0', 'signal installs read 0; change #7');
    expect(w.calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['dist-tag add', 'deprecate widgets@1.2.0', 'deprecate widgets@1.1.0']);
    expect(w.calls[0]!.args).toEqual(['dist-tag', 'add', 'widgets@1.0.0', 'latest']);
    expect(w.calls[1]!.args[2]).toMatch(/^Withdrawn by OAFactory; install 1\.0\.0\. signal installs read 0; change #7$/);
    expect(w.state.tags.latest).toBe('1.0.0');
    expect((await d.listDeployments('packages')).map((x) => [x.id, x.state])).toEqual([['1.2.0', 'rolled_back'], ['1.1.0', 'rolled_back'], ['1.0.0', 'ready']]);
    // The token reaches npm through the environment only, and npm gets nothing else of the Watcher's.
    for (const c of w.calls) {
      expect(c.args.join(' ')).not.toContain('secret-token');
      expect(c.env.NPM_TOKEN).toBe('secret-token');
      expect(Object.keys(c.env).sort()).toEqual(['HOME', 'NPM_CONFIG_USERCONFIG', 'NPM_TOKEN', 'PATH']);
    }
  });

  it('will not try a rollback without a token, to an unknown version, or past a failing npm', async () => {
    const versions = { '1.0.0': { gitHead: 'aaa', at: '2026-01-01T00:00:00Z' }, '1.1.0': { gitHead: 'bbb', at: '2026-01-02T00:00:00Z' } };
    const w = world(versions);
    await expect(npmDelivery(environment(), { env: {} }, w.deps).requestRollback('packages', '1.0.0', 'r')).rejects.toThrow(/NPM_TOKEN is not set/);
    await expect(npmDelivery(environment(), { env: { NPM_TOKEN: 't' } }, w.deps).requestRollback('packages', '9.9.9', 'r')).rejects.toThrow(/no published version 9\.9\.9/);
    expect(w.calls).toEqual([]);
    const failing = npmDelivery(environment(), { env: { NPM_TOKEN: 't' } }, { ...w.deps, exec: async () => ({ code: 1, stdout: '', stderr: 'npm error code E403\nnpm error 403 Forbidden' }) });
    await expect(failing.requestRollback('packages', '1.0.0', 'r')).rejects.toThrow(/npm dist-tag add failed: npm error 403 Forbidden/);
  });

  it('reads an http signal and has no data for anything else', async () => {
    const w = world({ '1.0.0': { gitHead: 'aaa', at: '2026-01-01T00:00:00Z' } });
    const d = npmDelivery(environment(), { env: {} }, w.deps);
    const dep = (await d.listDeployments('packages'))[0]!;
    expect(await d.readSignal('packages', { id: 'home', use: 'http', url: 'https://example.com/', expect_status: 200 }, dep)).toEqual({ value: 200, source: 'GET https://example.com/' });
    expect((await d.readSignal('packages', { id: 'errors', use: 'error_rate', max: 0.1, expect_status: 200 }, dep)).value).toBeNull();
  });
});

describe('npm-install signal', () => {
  const dep = { id: '1.2.0', environment: 'packages', commit: 'ccc', state: 'ready' as const, replaced: null, created_at: '2026-01-03T00:00:00Z' };
  const signal = (w: Record<string, unknown>) => ({ id: 'installs', use: 'npm-install', expect_status: 200, with: w });

  it('is healthy when the version installs and its command runs', async () => {
    const w = world({});
    const kind = npmInstallSignal(w.deps);
    const reading = await kind.read(signal({ package: 'widgets', run: ['widgets', '--version'] }), dep, { env: { PATH: '/usr/bin', NPM_TOKEN: 'secret', OAFACTORY_WATCHER_TOKEN: 'w' } });
    expect(reading).toEqual({ value: 1, source: 'widgets@1.2.0: `widgets --version` exited 0' });
    expect(kind.judge(signal({}), reading)).toBe('healthy');
    expect(w.calls[0]!.args).toEqual(['install', '--ignore-scripts', '--no-audit', '--no-fund', 'widgets@1.2.0']);
    expect(w.calls[1]!.file).toMatch(/node_modules[\\/]\.bin[\\/]widgets$/);
    expect(w.calls[1]!.args).toEqual(['--version']);
    // Published code is run with none of the Watcher's credentials.
    for (const c of w.calls) expect(Object.keys(c.env).sort()).toEqual(['HOME', 'PATH', 'npm_config_update_notifier']);
  });

  it('is unhealthy when the install or the command fails, and says which', async () => {
    const w = world({});
    const kind = npmInstallSignal(w.deps);
    w.state.broken.add('1.2.0');
    const a = await kind.read(signal({ package: 'widgets' }), dep, { env: {} });
    expect(a.value).toBe(0);
    expect(a.source).toMatch(/npm install widgets@1\.2\.0 failed: npm error notarget/);
    expect(kind.judge(signal({}), a)).toBe('unhealthy');
    w.state.broken = new Set(['run']);
    const b = await kind.read(signal({ package: 'widgets', run: ['widgets', 'demo'] }), dep, { env: {} });
    expect(b).toEqual({ value: 0, source: 'widgets@1.2.0: `widgets demo` exited 2' });
  });

  it('runs only a command the package installs', async () => {
    const kind = npmInstallSignal(world({}).deps);
    await expect(kind.read(signal({ package: 'widgets', run: ['../../bin/sh', '-c', 'id'] }), dep, { env: {} })).rejects.toThrow(/must start with the name of a command the package installs/);
    await expect(kind.read(signal({}), dep, { env: {} })).rejects.toThrow(/needs with\.package/);
  });
});

describe('a bad release, end to end', () => {
  it('C5.1 a release that will not install is withdrawn, the change reverted, and standing removed', async () => {
    const cfg = earned().replace('0: { after_held: 20', '0: { after_held: 2') + DELIVERY;
    const r = rig({ config: cfg });
    const config = parseFactoryConfig(cfg);
    const w = world({ '1.0.0': { gitHead: r.host.head('main'), at: r.host.now().toISOString() } });
    // npm ships with OAFactory: nothing has to be loaded for the config to name it.
    const registry = new PluginRegistry();
    expect(missingFromConfig(config, registry, ['delivery', 'signals'])).toEqual([]);
    expect(deliveryFromPlugins(config, registry, { env: {} })).toBeDefined();
    const adapter = npmDelivery(config.delivery!.environments[0]!, { env: { NPM_TOKEN: 't' } }, w.deps);
    const delivery = { ...adapter, readSignal: (_e: string, s: Parameters<typeof adapter.readSignal>[1], d: Parameters<typeof adapter.readSignal>[2]) => npmInstallSignal(w.deps).read(s, d, { env: {} }) };
    const W = { host: r.host, ledger: r.ledger, store: r.store, now: () => r.host.now(), delivery, signals: { 'npm-install': npmInstallSignal(w.deps) }, gate: r.deps };
    let minor = 0;
    const publish = (sha: string) => { const v = `1.${++minor}.0`; w.state.versions[v] = { gitHead: sha, at: r.host.now().toISOString() }; w.state.tags.latest = v; return v; };

    for (let i = 0; i < 2; i++) { const p = propose(r, { [`docs/e${i}.md`]: 'x\n' }); await gate(r.deps, p.change.number); publish(r.host.humanMerge(p.change.number)); }
    r.host.advance(169);
    expect((await watch(W)).map((e) => e.action)).toEqual(['held', 'held']);
    promote(r.ledger, config, r.host.repo, 0, 'krishna', r.host.now());

    const bad = propose(r, { 'docs/breaks-install.md': 'x\n' });
    const res = await gate(r.deps, bad.change.number);
    expect(res.merged).toBe(true);
    const version = publish(res.mergeSha!);
    w.state.broken.add(version);

    const e = (await watch(W)).find((x) => x.change === bad.change.number)!;
    expect(e).toMatchObject({ action: 'rolled_back', demoted: [0] });
    expect(e.detail).toMatch(/signal installs read 0; rolled back to 1\.2\.0; opened revert #\d+ and merged it/);
    expect(w.state.tags.latest).toBe('1.2.0');
    expect(w.state.versions[version]!.deprecated).toMatch(/Withdrawn by OAFactory; install 1\.2\.0/);
    expect(await r.host.readFile('docs/breaks-install.md', 'main')).toBeNull();
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(false);
  });
});

describe('npm adapter, found in review', () => {
  it('does not count a backport to an older line as a deployment, and never rolls back to one', async () => {
    const w = world({
      '2.0.0': { gitHead: 'aaa', at: '2026-01-01T00:00:00Z' },
      '1.9.5': { gitHead: 'lts', at: '2026-01-02T00:00:00Z' },
      '2.0.1': { gitHead: 'bbb', at: '2026-01-03T00:00:00Z' },
    });
    const d = npmDelivery(environment(), { env: { NPM_TOKEN: 't' } }, w.deps);
    const all = await d.listDeployments('packages');
    expect(all.map((x) => x.id)).toEqual(['2.0.1', '2.0.0']);
    // What 2.0.1 replaced is 2.0.0, not the backport published between them.
    expect(all[0]!.replaced).toBe('aaa');
    await d.requestRollback('packages', '2.0.0', 'will not install');
    expect(w.state.tags.latest).toBe('2.0.0');
    expect(w.state.versions['1.9.5']!.deprecated).toBeUndefined();
    await expect(d.requestRollback('packages', '1.9.5', 'x')).rejects.toThrow(/no published version 1\.9\.5/);
  });

  it('orders versions as semver does', () => {
    const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-rc.2', '1.0.0-rc.10', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0.0'];
    for (let i = 1; i < order.length; i++) {
      expect(compareVersions(order[i]!, order[i - 1]!)).toBeGreaterThan(0);
      expect(compareVersions(order[i - 1]!, order[i]!)).toBeLessThan(0);
    }
    expect(compareVersions('1.2.3+build.5', '1.2.3')).toBe(0);
  });

  it('has no reading when the registry cannot be reached, so an outage is not taken for a bad release', async () => {
    const dep = { id: '1.2.0', environment: 'packages', commit: 'ccc', state: 'ready' as const, replaced: null, created_at: '2026-01-03T00:00:00Z' };
    const signal = { id: 'installs', use: 'npm-install', expect_status: 200, with: { package: 'widgets' } };
    const failing = (r: { code: number; stdout: string; stderr: string; timedOut?: boolean }) => npmInstallSignal({ exec: async () => r });
    const outage = await failing({ code: 1, stdout: '', stderr: 'npm error code ETIMEDOUT\nnpm error network request to https://registry.npmjs.org/widgets failed' }).read(signal, dep, { env: {} });
    expect(outage.value).toBeNull();
    expect(outage.source).toMatch(/could not reach the registry/);
    expect((await failing({ code: 1, stdout: '', stderr: '', timedOut: true }).read(signal, dep, { env: {} })).value).toBeNull();
    expect((await failing({ code: 1, stdout: '', stderr: 'npm error code E503' }).read(signal, dep, { env: {} })).value).toBeNull();
    // A release that asks for a dependency that does not exist is a bad release.
    expect((await failing({ code: 1, stdout: '', stderr: 'npm error code ETARGET\nnpm error notarget No matching version found for left-pad@99' }).read(signal, dep, { env: {} })).value).toBe(0);
  });

  it('refuses a tag that npm would read as an option', () => {
    expect(() => npmDelivery(environment({ tag: '--otp=1' }), { env: {} })).toThrow(/observe\.tag must be a tag name/);
    expect(() => npmDelivery(environment({ tag: 'next' }), { env: {} })).not.toThrow();
  });
});
