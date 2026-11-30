import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, parseFactoryConfig, parseGatewayConfig } from '../src/config.js';
import { Gateway } from '../src/gateway.js';
import { expectedTier, runWorkOrder, runnerModel } from '../src/harness.js';
import { LocalSandbox } from '../src/sandbox.js';
import { FakeTransport } from '../src/workspace.js';
import { CONFIG, rig, workOrder } from './helpers.js';

// From Anthropic's "Building effective agents": routing sends easy work to a smaller model and
// hard work to a larger one. Here the route is the tier the work order's scope points to.

const withRunner = (runner: string) => CONFIG.replace('runner:   { use: mini-swe-agent, model: oafactory/coder }', `runner: ${runner}`);
const ROUTED = withRunner('{ use: command, command: "echo routed=$OAFACTORY_MODEL >> docs/guide.md", model: oafactory/coder, by_tier: { "0": oafactory/small } }');

describe('the tier a work order\'s scope points to', () => {
  const config = parseFactoryConfig(CONFIG);
  it('is the highest tier a new file anywhere in the scope would get', () => {
    expect(expectedTier(config, ['docs/'])).toBe(0);
    expect(expectedTier(config, ['README.md'])).toBe(0);
    expect(expectedTier(config, ['docs/', '*.md'])).toBe(0);
    expect(expectedTier(config, ['src/'])).toBe(1);
    expect(expectedTier(config, ['docs/', 'src/'])).toBe(1);
    expect(expectedTier(config, ['src/**/*.py'])).toBe(1);
    expect(expectedTier(config, ['.github/'])).toBe(3);
    expect(expectedTier(config, ['install/'])).toBe(3);
    expect(expectedTier(config, ['lib/'])).toBe(2);
  });

  it('is the default tier for the whole repository', () => {
    for (const whole of [['*'], ['**'], [], ['.']]) expect(expectedTier(config, whole)).toBe(2);
  });
});

describe('roles.runner.by_tier', () => {
  it('picks the alias for the expected tier, and falls back to roles.runner.model', () => {
    const config = parseFactoryConfig(withRunner('{ use: builtin, model: oafactory/coder, by_tier: { "0": oafactory/small, "1": oafactory/coder } }'));
    expect(runnerModel(config, workOrder('1', ['docs/']))).toEqual({ alias: 'oafactory/small', tier: 0 });
    expect(runnerModel(config, workOrder('2', ['src/']))).toEqual({ alias: 'oafactory/coder', tier: 1 });
    expect(runnerModel(config, workOrder('3', ['lib/']))).toEqual({ alias: 'oafactory/coder', tier: null });
    expect(runnerModel(parseFactoryConfig(CONFIG), workOrder('4', ['docs/']))).toEqual({ alias: 'oafactory/coder', tier: null });
  });

  it('is rejected on the Reviewer and when a tier key is not 0 to 3', () => {
    expect(() => parseFactoryConfig(CONFIG.replace('reviewer: { use: pr-agent, model: oafactory/reviewer }', 'reviewer: { use: pr-agent, model: oafactory/reviewer, by_tier: { "0": x } }'))).toThrow(ConfigError);
    expect(() => parseFactoryConfig(withRunner('{ use: builtin, model: oafactory/coder, by_tier: { "5": x } }'))).toThrow(ConfigError);
  });
});

describe('a run with by_tier', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const c of closers.splice(0)) await c(); });

  it('gives the Runner the routed alias and records the resolved model on the run', async () => {
    const r = rig({ config: ROUTED });
    const gw = new Gateway(parseGatewayConfig(`
models:
  oafactory/coder: { provider: anthropic, model: big-model, key_env: K, usd_per_mtok: { input: 1, output: 1 } }
  oafactory/small: { provider: anthropic, model: small-model, key_env: K, usd_per_mtok: { input: 1, output: 1 } }
  oafactory/reviewer: { provider: openai, model: rev, key_env: K, usd_per_mtok: { input: 1, output: 1 } }
`), r.store, { env: { K: 'k' }, fetch: (async () => new Response('{}')) as typeof fetch });
    const server = await gw.listen('127.0.0.1:0');
    closers.push(server.close);
    const logs: string[] = [];
    const [res] = await runWorkOrder({
      host: r.host, gate: r.deps, gateway: gw, gatewayUrl: server.url, sandbox: new LocalSandbox(), transport: new FakeTransport(r.host),
      reviewer: async () => ({ verdict: 'approve', comments: [] }), now: () => new Date(), log: (m) => logs.push(m),
    }, workOrder('0001', ['docs/']));
    expect(await r.host.readFile('docs/guide.md', (await r.host.getChange(res!.change!)).headSha)).toContain('routed=oafactory/small');
    expect(r.store.getRun('0001-1')!.runner_model).toBe('anthropic/small-model');
    expect(logs.join('\n')).toContain('(chosen for tier 0, from the work order\'s scope)');
  });
});
