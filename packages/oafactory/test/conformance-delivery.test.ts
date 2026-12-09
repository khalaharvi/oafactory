/**
 * Conformance suite, level 5 "Delivered" (spec v0.2 proposal, section 12), run
 * against the in-memory host and the in-memory delivery system.
 * C5.5 to C5.9 are not implemented yet and have no tests here.
 */
import { describe, expect, it } from 'vitest';
import { gate } from '../src/gate.js';
import { ConfigError, parseFactoryConfig } from '../src/config.js';
import { FakeDelivery } from '../src/delivery/fake.js';
import { judgeSignal, type Signal } from '../src/delivery/index.js';
import { explainReceipt } from '../src/explain.js';
import { hasStanding, promote, promotionStatus } from '../src/standing.js';
import { watch } from '../src/watcher.js';
import { CONFIG, earned, propose, rig, type Rig } from './helpers.js';

const WEEK = 169;
const DELIVERY = `delivery:
  environments:
    - id: site
      kind: service
      observe: { use: fake }
      one_change_per_deployment: true
      signals:
        - { id: deploy, use: deployment_state }
        - { id: home, use: http, url: "https://example.com/", expect_status: 200 }
        - { id: errors, use: error_rate, max: 0.01, window_minutes: 30 }
      rollback: { automatic: true }
`;
const few = (c: string) => c.replace('0: { after_held: 20', '0: { after_held: 3');
const SHADOW = few(CONFIG) + DELIVERY;
const EARNED = few(earned()) + DELIVERY;

interface DRig extends Rig { delivery: FakeDelivery; now: () => Date }
function drig(config: string): DRig {
  const r = rig({ config });
  const delivery = new FakeDelivery(() => r.host.now());
  delivery.setSignal('site', 'home', 200);
  delivery.setSignal('site', 'errors', 0);
  delivery.deploy('site', r.host.head('main'));
  // The Watcher reads the simulated clock, so tests can sit inside the watch window.
  return Object.assign(r, { delivery, now: () => r.host.now() });
}
const outcome = (r: Rig, id: string) => r.ledger.outcome(id)?.record;

/** A would-merge change that a person merges and the pipeline deploys on its own. */
async function shadowMerge(r: DRig, name: string, deploy = true) {
  const p = propose(r, { [`docs/${name}.md`]: 'x\n' });
  expect((await gate(r.deps, p.change.number)).decision).toBe('would_merge');
  const sha = r.host.humanMerge(p.change.number);
  if (deploy) r.delivery.deploy('site', sha);
  return { ...p, sha };
}

/** Earn tier 0 standing on delivered, healthy changes. */
async function earn(r: DRig, config: string) {
  for (let i = 0; i < 3; i++) await shadowMerge(r, `earn-${i}`);
  r.host.advance(WEEK);
  await watch(r);
  promote(r.ledger, parseFactoryConfig(config), r.host.repo, 0, 'krishna', r.host.now());
  expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(true);
}

/** A change the factory merges itself. */
async function factoryMerge(r: DRig, name: string) {
  const p = propose(r, { [`docs/${name}.md`]: `${name}\n` });
  const res = await gate(r.deps, p.change.number);
  expect(res.merged).toBe(true);
  return { ...p, sha: res.mergeSha! };
}

describe('Level 5: Delivered', () => {
  it('C5.1 a failed deployment containing one factory-merged change is rolled back, the change reverted, and standing removed', async () => {
    const r = drig(EARNED);
    await earn(r, EARNED);
    const good = (await r.delivery.listDeployments('site'))[0]!;
    const a = await factoryMerge(r, 'breaks-the-site');
    const bad = r.delivery.deploy('site', a.sha, 'failed');

    const events = await watch({ ...r, gate: r.deps });
    const e = events.find((x) => x.change === a.change.number)!;
    expect(e).toMatchObject({ action: 'rolled_back', demoted: [0] });
    expect(e.detail).toMatch(/rolled back to dpl_\d+; opened revert #\d+ and merged it/);
    // Rolled back, to the last healthy deployment.
    expect(r.delivery.rollbacks).toEqual([expect.objectContaining({ environment: 'site', from: bad.id, to: good.id })]);
    expect((await r.delivery.getDeployment('site', bad.id)).state).toBe('rolled_back');
    // Reverted.
    expect(await r.host.readFile('docs/breaks-the-site.md', 'main')).toBeNull();
    // Standing removed, and it does not come back by itself.
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(false);
    expect((await gate(r.deps, propose(r, { 'docs/next.md': 'n\n' }).change.number)).merged).toBe(false);
    // The Ledger holds the outcome, what it was judged on, and the rollback.
    expect(outcome(r, a.run.id)).toMatchObject({ result: 'rolled_back', merged_by: 'factory', environments: [{ id: 'site', deployment: bad.id, state: 'failed', result: 'unhealthy', commits: 1 }] });
    expect(r.ledger.deployments().map((d) => d.record).filter((d) => d.deployment === bad.id).map((d) => d.event).sort()).toEqual(['failed', 'rollback_requested']);
  });

  it('C5.1b an unhealthy signal on a ready deployment is rolled back the same way', async () => {
    const r = drig(EARNED);
    await earn(r, EARNED);
    const a = await factoryMerge(r, 'slow-poison');
    r.delivery.deploy('site', a.sha);
    r.delivery.setSignal('site', 'errors', 0.4);
    const e = (await watch({ ...r, gate: r.deps })).find((x) => x.change === a.change.number)!;
    expect(e.action).toBe('rolled_back');
    expect(e.detail).toMatch(/signal errors read 0\.4/);
    expect(outcome(r, a.run.id)!.environments![0]!.signals.find((s) => s.id === 'errors')).toMatchObject({ value: 0.4, health: 'unhealthy' });
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(false);
  });

  it('C5.1c a second pass does not roll back or revert again', async () => {
    const r = drig(EARNED);
    await earn(r, EARNED);
    const a = await factoryMerge(r, 'once');
    r.delivery.deploy('site', a.sha, 'failed');
    await watch({ ...r, gate: r.deps });
    const records = r.ledger.deployments().length;
    expect((await watch({ ...r, gate: r.deps })).filter((x) => x.change === a.change.number)).toEqual([]);
    expect(r.delivery.rollbacks).toHaveLength(1);
    expect(r.ledger.deployments()).toHaveLength(records);
  });

  it('C5.2 a signal with no data never yields a `held` outcome', async () => {
    const r = drig(SHADOW);
    r.delivery.setSignal('site', 'errors', null);
    const a = await shadowMerge(r, 'no-data');
    // Inside the signal's window: no data is unknown, and the change is still being watched.
    r.host.advance(0.25);
    expect((await watch(r)).find((x) => x.change === a.change.number)!.action).toBe('watching');
    expect(outcome(r, a.run.id)).toBeUndefined();
    // After the whole watch window it still has no data. It is not held.
    r.host.advance(WEEK);
    const e = (await watch(r)).find((x) => x.change === a.change.number)!;
    expect(e.action).not.toBe('held');
    const o = outcome(r, a.run.id)!;
    expect(o.result).toBe('failed');
    expect(o.environments![0]!.signals.find((s) => s.id === 'errors')).toMatchObject({ value: null, health: 'unhealthy' });
    expect(o.environments![0]!.reason).toMatch(/errors had no data for its whole window/);
    expect(promotionStatus(r.ledger, parseFactoryConfig(SHADOW), r.host.repo, 0).held).toBe(0);
  });

  it('C5.2b no data that arrives late, or a source that cannot be read, is unknown and not healthy', async () => {
    const s = parseFactoryConfig(SHADOW).delivery!.environments[0]!.signals;
    const [http, rate] = [s.find((x) => x.use === 'http')!, s.find((x) => x.use === 'error_rate')!] as [Signal, Signal];
    expect(judgeSignal(http, { value: null, source: 'x' })).toBe('unknown');
    expect(judgeSignal(rate, { value: Number.NaN, source: 'x' })).toBe('unknown');
    expect([judgeSignal(http, { value: 200, source: 'x' }), judgeSignal(http, { value: 500, source: 'x' })]).toEqual(['healthy', 'unhealthy']);
    expect([judgeSignal(rate, { value: 0.01, source: 'x' }), judgeSignal(rate, { value: 0.011, source: 'x' })]).toEqual(['healthy', 'unhealthy']);

    const r = drig(SHADOW);
    r.delivery.readSignal = async () => { throw new Error('503 from the metrics API'); };
    const a = await shadowMerge(r, 'unreadable');
    r.host.advance(WEEK);
    await watch(r);
    expect(outcome(r, a.run.id)!.result).not.toBe('held');
    expect(outcome(r, a.run.id)!.environments![0]!.signals[1]!.source).toMatch(/could not be read: 503/);
  });

  it('C5.2c a factory-merged change whose signal stays silent is rolled back, not held', async () => {
    const r = drig(EARNED);
    await earn(r, EARNED);
    r.delivery.setSignal('site', 'errors', null);
    const a = await factoryMerge(r, 'silent');
    r.delivery.deploy('site', a.sha);
    r.host.advance(1);
    const e = (await watch({ ...r, gate: r.deps })).find((x) => x.change === a.change.number)!;
    expect(e.action).toBe('rolled_back');
  });

  it('C5.3 a rolled-back deployment containing several changes marks each `suspect` and removes no standing by itself', async () => {
    const r = drig(EARNED);
    await earn(r, EARNED);
    const a = await factoryMerge(r, 'one-of-two');
    const b = await factoryMerge(r, 'two-of-two');
    const changesBefore = r.host.opened.length;
    const bad = r.delivery.deploy('site', b.sha, 'failed'); // one deployment, both changes

    const events = await watch({ ...r, gate: r.deps });
    expect(events.filter((e) => e.action === 'suspect').map((e) => e.change).sort()).toEqual([a.change.number, b.change.number].sort());
    expect(events.some((e) => e.demoted)).toBe(false);
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(true);
    expect(outcome(r, a.run.id)).toMatchObject({ result: 'suspect', environments: [{ commits: 2 }] });
    expect(outcome(r, b.run.id)).toMatchObject({ result: 'suspect', environments: [{ commits: 2 }] });
    // The environment is still protected: one rollback, for the one deployment.
    expect(r.delivery.rollbacks).toHaveLength(1);
    expect((await r.delivery.getDeployment('site', bad.id)).state).toBe('rolled_back');
    // Nothing is reverted, because nobody knows which change to undo. A person is told, once.
    expect(await r.host.readFile('docs/one-of-two.md', 'main')).not.toBeNull();
    expect(await r.host.readFile('docs/two-of-two.md', 'main')).not.toBeNull();
    expect(r.host.opened.slice(changesBefore)).toHaveLength(1);
    expect(r.host.opened.at(-1)).toMatchObject({ labels: ['oafactory-proposal'] });
    expect(r.host.opened.at(-1)!.body).toMatch(/held 2 commits/);
    // A suspect change is not held, and does not count toward promotion either way.
    const status = promotionStatus(r.ledger, parseFactoryConfig(EARNED), r.host.repo, 0);
    expect(status.reverts).toBe(0);
  });

  it('C5.3b a deployment whose contents cannot be worked out is treated as several changes', async () => {
    const r = rig({ config: EARNED });
    const delivery = new FakeDelivery(() => r.host.now()); // no earlier deployment to compare against
    const d: DRig = Object.assign(r, { delivery, now: () => r.host.now() });
    delivery.setSignal('site', 'home', 200); delivery.setSignal('site', 'errors', 0);
    const a = await shadowMerge(d, 'first-ever', false);
    delivery.deploy('site', a.sha, 'rolled_back');
    await watch(d);
    expect(outcome(r, a.run.id)).toMatchObject({ result: 'suspect', environments: [{ commits: null }] });
  });

  it('C5.4 a change no environment received does not count toward promotion', async () => {
    const r = drig(SHADOW);
    const config = parseFactoryConfig(SHADOW);
    await shadowMerge(r, 'a');
    await shadowMerge(r, 'b');
    const c = await shadowMerge(r, 'never-deployed', false);
    r.host.advance(WEEK);
    const events = await watch(r);
    expect(events.find((e) => e.change === c.change.number)!.action).toBe('not_delivered');
    expect(outcome(r, c.run.id)).toMatchObject({ result: 'not_delivered', human: 'agree', environments: [{ id: 'site', deployment: null, result: 'not_delivered' }] });
    // Three changes merged and stayed merged, but only two were delivered.
    const status = promotionStatus(r.ledger, config, r.host.repo, 0);
    expect(status).toMatchObject({ watched: 2, held: 2, eligible: false });
    expect(status.blockers.join()).toMatch(/2 of 3/);
    expect(() => promote(r.ledger, config, r.host.repo, 0, 'krishna', r.host.now())).toThrow(/not eligible/);
    // A third delivered change is what makes it eligible.
    await shadowMerge(r, 'd');
    r.host.advance(WEEK);
    await watch(r);
    expect(promotionStatus(r.ledger, config, r.host.repo, 0)).toMatchObject({ watched: 3, held: 3, eligible: true });
  });

  it('C5.4b a deployment that appears after the watch window does not make the change delivered', async () => {
    const r = drig(SHADOW);
    const c = await shadowMerge(r, 'late', false);
    r.host.advance(WEEK);
    r.delivery.deploy('site', c.sha);
    await watch(r);
    expect(outcome(r, c.run.id)!.result).toBe('not_delivered');
  });
});

describe('delivery outcomes', () => {
  it('records `held` with the environments and signals it was judged on', async () => {
    const r = drig(SHADOW);
    const a = await shadowMerge(r, 'fine');
    r.host.advance(1);
    expect((await watch(r)).find((e) => e.change === a.change.number)!.action).toBe('watching');
    r.host.advance(WEEK);
    expect((await watch(r)).find((e) => e.change === a.change.number)).toMatchObject({ action: 'held', detail: 'healthy in site' });
    const o = outcome(r, a.run.id)!;
    expect(o).toMatchObject({ result: 'held', environments: [{ id: 'site', state: 'ready', result: 'healthy', commits: 1 }] });
    expect(o.environments![0]!.signals.map((s) => [s.id, s.health])).toEqual([['deploy', 'healthy'], ['home', 'healthy'], ['errors', 'healthy']]);
  });

  it('opens an urgent proposal and rolls nothing back where the config does not allow an automatic rollback', async () => {
    const manual = EARNED.replace('rollback: { automatic: true }', 'rollback: { automatic: false }');
    const r = drig(manual);
    await earn(r, manual);
    const a = await factoryMerge(r, 'manual');
    r.delivery.deploy('site', a.sha, 'failed');
    const e = (await watch({ ...r, gate: r.deps })).find((x) => x.change === a.change.number)!;
    expect(e.action).toBe('watching');
    expect(r.delivery.rollbacks).toEqual([]);
    expect(r.host.opened.at(-1)).toMatchObject({ labels: ['oafactory-proposal', 'urgent'] });
    // Asking again does not open a second issue.
    const issues = r.host.opened.length;
    await watch({ ...r, gate: r.deps });
    expect(r.host.opened).toHaveLength(issues);
    // A person rolls it back: the change is rolled_back and standing goes.
    r.delivery.setState('site', (await r.delivery.listDeployments('site'))[0]!.id, 'rolled_back');
    expect((await watch({ ...r, gate: r.deps })).find((x) => x.change === a.change.number)).toMatchObject({ action: 'rolled_back', demoted: [0] });
  });

  it('opens an urgent proposal when the delivery system refuses the rollback', async () => {
    const r = drig(EARNED);
    await earn(r, EARNED);
    const a = await factoryMerge(r, 'stuck');
    r.delivery.deploy('site', a.sha, 'failed');
    r.delivery.refuseRollback = true;
    const e = (await watch({ ...r, gate: r.deps })).find((x) => x.change === a.change.number)!;
    expect(e.action).toBe('watching');
    expect(e.detail).toMatch(/was refused/);
    expect(r.ledger.deployments().some((d) => d.record.event === 'rollback_refused')).toBe(true);
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(true);
  });

  it('does not roll back a change a person merged', async () => {
    const r = drig(SHADOW);
    const a = await shadowMerge(r, 'person', false);
    r.delivery.deploy('site', a.sha, 'failed');
    expect((await watch(r)).find((x) => x.change === a.change.number)!.action).toBe('failed');
    expect(r.delivery.rollbacks).toEqual([]);
  });

  it('refuses to watch a config with delivery when it has no adapter, instead of calling changes held', async () => {
    const r = drig(SHADOW);
    await shadowMerge(r, 'x');
    r.host.advance(WEEK);
    await expect(watch({ host: r.host, ledger: r.ledger, store: r.store })).rejects.toThrow(/no Delivery adapter was given/);
    expect(r.ledger.outcomes()).toEqual([]);
  });

  it('changes nothing for a config without delivery', async () => {
    const r = rig({ config: few(CONFIG) });
    const p = propose(r, { 'docs/plain.md': 'x\n' });
    await gate(r.deps, p.change.number);
    r.host.humanMerge(p.change.number);
    r.host.advance(WEEK);
    await watch(r);
    const o = outcome(r, p.run.id)!;
    expect(o.result).toBe('held');
    expect(o.environments).toBeUndefined();
    expect(r.ledger.deployments()).toEqual([]);
  });

  it('validates the delivery config', () => {
    expect(() => parseFactoryConfig(CONFIG + DELIVERY.replace(', url: "https://example.com/"', ''))).toThrow(ConfigError);
    expect(() => parseFactoryConfig(CONFIG + DELIVERY.replace('max: 0.01, ', ''))).toThrow(/error_rate signal needs max/);
    expect(() => parseFactoryConfig(CONFIG + DELIVERY + DELIVERY.split('\n').slice(2).join('\n'))).toThrow(/environment ids must be unique/);
    expect(parseFactoryConfig(CONFIG + 'delivery:\n  environments:\n    - { id: pkg, kind: package, observe: { use: npm, package: oafactory } }\n').delivery!.environments[0])
      .toMatchObject({ one_change_per_deployment: false, signals: [], rollback: { automatic: false, drill_days: 90 } });
  });

  it('explains each delivery outcome in plain words', async () => {
    const r = drig(SHADOW);
    const a = await shadowMerge(r, 'explained', false);
    r.host.advance(WEEK);
    await watch(r);
    const text = explainReceipt(r.ledger.receipt(a.run.id)!.record.statement, outcome(r, a.run.id));
    expect(text).toMatch(/was not delivered anywhere during the watch period/);
  });
});
