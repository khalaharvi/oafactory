/**
 * Conformance suite, level 5 "Delivered", Tier 2 (spec v0.2 proposal, section
 * 8 and the Tier 2 points of section 9): C5.5 and C5.6. Run against the
 * in-memory host and delivery system.
 */
import { describe, expect, it } from 'vitest';
import { parseFactoryConfig } from '../src/config.js';
import { FakeDelivery } from '../src/delivery/fake.js';
import { runDrill } from '../src/drill.js';
import { decide, gate } from '../src/gate.js';
import { authorizeSource, originate } from '../src/originate.js';
import { hasStanding, promote, promotionStatus } from '../src/standing.js';
import { tier2Blockers } from '../src/tier2.js';
import { watch } from '../src/watcher.js';
import { earned, propose, rig, type Rig } from './helpers.js';

const WEEK = 169;
const DAY = 24;
const T2 = earned()
  .replace('holdout: []', 'holdout: [hidden]\n  behavior: [e2e]')
  .replace('0: { after_held: 20', '0: { after_held: 2')
  .replace('1: { after_held: 50, min_agreement: 0.95, max_reverts: 0 }', '1: { after_held: 2, min_agreement: 0.95, max_reverts: 0 }\n    2: { after_held: 2, min_agreement: 0.95, max_reverts: 0 }')
  .replace('    1: { max_lines: 150, max_files: 5 }', '    1: { max_lines: 150, max_files: 5 }\n    2: { max_lines: 40, max_files: 3 }')
  + `delivery:
  environments:
    - id: site
      kind: service
      observe: { use: fake }
      one_change_per_deployment: true
      signals: [{ id: deploy, use: deployment_state }]
      rollback: { automatic: true, drill_days: 60 }
`;
const cfg = (text = T2) => parseFactoryConfig(text);

interface DRig extends Rig { delivery: FakeDelivery; now: () => Date; config: string }
function drig(config = T2): DRig {
  const r = rig({ config });
  const delivery = new FakeDelivery(() => r.host.now());
  delivery.deploy('site', r.host.head('main'));
  return Object.assign(r, { delivery, now: () => r.host.now(), config });
}
const EDITS: Record<0 | 1 | 2, (n: string) => Record<string, string>> = {
  0: (n) => ({ [`docs/${n}.md`]: 'x\n' }),
  1: (n) => ({ [`src/${n}.py`]: 'x = 1\n', [`tests/test_${n}.py`]: 'def test(): pass\n' }),
  // `lib/` matches no rule, so it takes the default tier, 2.
  2: (n) => ({ [`lib/${n}.py`]: 'x = 1\n', [`tests/test_${n}.py`]: 'def test(): pass\n' }),
};
/** A change at a tier with every check green, including the holdout and behaviour checks. */
function change(r: DRig, tier: 0 | 1 | 2, name: string, opts: { holdout?: boolean; behavior?: boolean; edits?: Record<string, string> } = {}) {
  const p = propose(r, opts.edits ?? EDITS[tier](name), { scope: ['docs/', 'src/', 'lib/', 'tests/', 'Makefile'] });
  r.host.setCheck(p.change.headSha, 'hidden', opts.holdout === false ? 'failure' : 'success');
  if (opts.behavior !== false) r.host.setCheck(p.change.headSha, 'e2e', 'success');
  return p;
}
const predicate = (res: Awaited<ReturnType<typeof gate>>) => res.statement.predicate;

/** A person runs a rollback drill, then the pipeline puts the current version back. */
async function drill(r: DRig) {
  r.delivery.deploy('site', r.host.head('main'));
  expect((await runDrill(r, cfg(r.config), r.host.repo, 'site', 'krishna')).ok).toBe(true);
  r.delivery.deploy('site', r.host.head('main'));
}
/** Earn standing at a tier: would-merge changes a person merges, delivered one at a time, that hold. */
async function earn(r: DRig, tier: 0 | 1 | 2) {
  for (let i = 0; i < 2; i++) {
    const p = change(r, tier, `earn${tier}${i}`);
    const res = await gate(r.deps, p.change.number);
    expect([predicate(res).tier.value, res.decision]).toEqual([tier, 'would_merge']);
    r.delivery.deploy('site', r.host.humanMerge(p.change.number));
  }
  r.host.advance(WEEK);
  await watch(r);
  promote(r.ledger, cfg(r.config), r.host.repo, tier, 'krishna', r.host.now());
  expect(hasStanding(r.ledger, r.host.repo, tier)).toBe(true);
}
async function ready(config = T2): Promise<DRig> {
  const r = drig(config);
  await drill(r);
  await earn(r, 0);
  await earn(r, 1);
  await earn(r, 2);
  return r;
}
/** The config on the default branch changes; the Gate reads it from there. */
function reconfigure(r: DRig, from: string, to: string) {
  expect(r.config).toContain(from);
  r.config = r.config.replace(from, to);
  r.host.push('main', { '.oafactory/factory.yaml': r.config }, 'config');
  r.delivery.deploy('site', r.host.head('main'));
}

describe('Level 5: Delivered, Tier 2', () => {
  it('C5.5 a Tier 2 change merges only with Tier 2 standing, a holdout check, and a current rollback drill in every environment it delivers to', async () => {
    const r = drig();
    await drill(r);
    await earn(r, 0);
    await earn(r, 1);

    // Standing at Tiers 0 and 1 is not standing at Tier 2: the bar is met, and a person still decides.
    const before = await gate(r.deps, change(r, 2, 'before').change.number);
    expect(before).toMatchObject({ decision: 'would_merge', merged: false });
    expect(predicate(before)).toMatchObject({ tier: { value: 2 }, decision: { reason: 'Tier 2 bar met; the repository has not earned standing at this tier.' } });
    r.host.humanMerge(predicate(before).change.number!);
    r.delivery.deploy('site', r.host.head('main'));

    await earn(r, 2);
    // With all of it, the factory merges a Tier 2 change on its own, with a signed receipt.
    const ok = await gate(r.deps, change(r, 2, 'ok').change.number);
    expect(ok).toMatchObject({ decision: 'merge', merged: true });
    expect(predicate(ok)).toMatchObject({ tier: { value: 2 }, decision: { reason: 'Tier 2 bar met; standing held.' } });
    expect(ok.signed).toBeDefined();
    expect(predicate(ok).evidence.filter((e) => e.met).map((e) => e.kind).sort()).toEqual(['behavior', 'budget', 'checks', 'holdout', 'new_test', 'review', 'test_integrity']);
    r.delivery.deploy('site', ok.mergeSha!);

    // The holdout check fails, and fails again when the Gate reruns it: not merged.
    r.host.onRerun = () => 'failure';
    const noHoldout = await gate(r.deps, change(r, 2, 'holdout', { holdout: false }).change.number);
    r.host.onRerun = () => 'success';
    expect(noHoldout).toMatchObject({ decision: 'escalate', merged: false });
    expect(predicate(noHoldout).decision.reason).toMatch(/Tier 2 bar not met; missing evidence: holdout/);

    // The rollback drill goes out of date: not merged, until a drill works again.
    r.host.advance(61 * DAY);
    const stale = await gate(r.deps, change(r, 2, 'stale').change.number);
    expect(stale).toMatchObject({ decision: 'escalate', merged: false });
    expect(predicate(stale).decision.reason).toMatch(/Tier 2 bar met, but a Tier 2 change cannot be accepted without a person here: environment site has no rollback that worked in the last 60 days \(last: \d{4}-\d\d-\d\d\)\./);
    await drill(r);
    expect((await gate(r.deps, change(r, 2, 'fresh').change.number)).merged).toBe(true);
  });

  it('C5.5b each of the other conditions stops a Tier 2 merge on its own', async () => {
    const cases: Array<[string, (r: DRig) => void | Record<string, unknown>, RegExp]> = [
      ['no holdout check configured', (r) => reconfigure(r, 'holdout: [hidden]', 'holdout: []'), /no holdout check is configured/],
      ['no automatic rollback', (r) => reconfigure(r, 'rollback: { automatic: true,', 'rollback: { automatic: false,'), /environment site does not allow an automatic rollback/],
      ['several changes per deployment', (r) => reconfigure(r, 'one_change_per_deployment: true', 'one_change_per_deployment: false'), /environment site does not deploy one change at a time/],
      ['no Tier 2 size limit', (r) => reconfigure(r, '\n    2: { max_lines: 40, max_files: 3 }', ''), /^Tier 2 always goes to a person/],
      ['no delivery at all', (r) => reconfigure(r, r.config.slice(r.config.indexOf('delivery:')), ''), /no delivery environment is configured/],
      ['a second environment that has never rolled back', (r) => reconfigure(r, 'delivery:\n  environments:\n', 'delivery:\n  environments:\n    - { id: packages, kind: package, observe: { use: fake }, one_change_per_deployment: true, rollback: { automatic: true } }\n'), /environment packages has no rollback that worked in the last 90 days/],
    ];
    for (const [name, alter, why] of cases) {
      const r = await ready();
      alter(r);
      const res = await gate(r.deps, change(r, 2, 'x').change.number);
      expect([name, res.decision, res.merged]).toEqual([name, 'escalate', false]);
      expect(predicate(res).decision.reason, name).toMatch(why);
    }

    const r = await ready();
    // Over the size limit: 3 files allowed, 4 changed.
    const big = await gate(r.deps, change(r, 2, 'big', { edits: { 'lib/a.py': 'a\n', 'lib/b.py': 'b\n', 'lib/c.py': 'c\n', 'tests/test_big.py': 'def test(): pass\n' } }).change.number);
    expect(big).toMatchObject({ decision: 'escalate', merged: false });
    expect(predicate(big).decision.reason).toMatch(/4 files changed, over the Tier 2 limit of 3/);
    const long = await gate(r.deps, change(r, 2, 'long', { edits: { 'lib/long.py': 'x\n'.repeat(41), 'tests/test_long.py': 'def test(): pass\n' } }).change.number);
    expect(predicate(long).decision.reason).toMatch(/lines changed, over the Tier 2 limit of 40/);
    // No behaviour evidence: the v0.1 Tier 2 bar is not met.
    const quiet = await gate(r.deps, change(r, 2, 'quiet', { behavior: false }).change.number);
    expect(predicate(quiet).decision.reason).toMatch(/Tier 2 bar not met; missing evidence: behavior/);
    // And with none of that wrong, it merges.
    expect((await gate(r.deps, change(r, 2, 'fine').change.number)).merged).toBe(true);
  });

  it('C5.5c without a Tier 2 size limit, Tier 2 behaves exactly as in v0.1', async () => {
    const v1 = T2.replace('\n    2: { max_lines: 40, max_files: 3 }', '');
    const r = drig(v1);
    const res = await gate(r.deps, change(r, 2, 'x').change.number);
    expect(res.decision).toBe('escalate');
    expect(predicate(res).decision.reason).toMatch(/^Tier 2 always goes to a person \(lib\/x\.py matched no rule; default tier 2\)\. Evidence bar met:/);
    expect(promotionStatus(r.ledger, cfg(v1), r.host.repo, 2).blockers).toContain('the config sets no Tier 2 size limit (tiers.limits.2)');
    expect(() => promote(r.ledger, cfg(v1), r.host.repo, 2, 'krishna', r.host.now())).toThrow(/not eligible/);
  });

  it('C5.5d promotion to Tier 2 needs Tier 1 standing, a person, and changes delivered one at a time', async () => {
    const r = drig();
    await drill(r);
    await earn(r, 0);
    // Two Tier 2 would-merges that held, before Tier 1 has standing.
    for (const n of ['a', 'b']) {
      const p = change(r, 2, n);
      expect((await gate(r.deps, p.change.number)).decision).toBe('would_merge');
      r.delivery.deploy('site', r.host.humanMerge(p.change.number));
    }
    r.host.advance(WEEK);
    await watch(r);
    const s = promotionStatus(r.ledger, cfg(), r.host.repo, 2);
    expect(s).toMatchObject({ held: 2, needed: 2, eligible: false });
    expect(s.blockers).toEqual(['tier 2 requires standing at tier 1']);
    expect(() => promote(r.ledger, cfg(), r.host.repo, 2, 'krishna', r.host.now())).toThrow(/tier 2 requires standing at tier 1/);
    await earn(r, 1);
    expect(() => promote(r.ledger, cfg(), r.host.repo, 2, ' ', r.host.now())).toThrow(/a person must confirm/);
    expect(hasStanding(r.ledger, r.host.repo, 2)).toBe(false);

    // "Evidence toward Tier 2 standing counts only from environments with one_change_per_deployment."
    const batch = r.config.replace('one_change_per_deployment: true', 'one_change_per_deployment: false');
    const b = promotionStatus(r.ledger, cfg(batch), r.host.repo, 2);
    expect(b).toMatchObject({ watched: 0, eligible: false });
    expect(b.blockers).toContain('no delivery environment deploys one change at a time, so no outcome counts toward tier 2');
    // The same history counts in full for the tiers below, as before.
    expect(promotionStatus(r.ledger, cfg(batch), r.host.repo, 1).standing).toBe(true);

    promote(r.ledger, cfg(), r.host.repo, 2, 'krishna', r.host.now());
    expect(r.ledger.standings().at(-1)!.record).toMatchObject({ tier: 2, standing: true, confirmed_by: 'krishna' });
  });

  it('C5.5e a rolled-back Tier 2 change removes Tier 2 standing and leaves the tiers below', async () => {
    const r = await ready();
    const res = await gate(r.deps, change(r, 2, 'breaks').change.number);
    expect(res.merged).toBe(true);
    r.delivery.deploy('site', res.mergeSha!, 'failed');
    const e = (await watch({ ...r, gate: r.deps })).find((x) => x.change === predicate(res).change.number)!;
    expect(e).toMatchObject({ action: 'rolled_back', demoted: [2] });
    expect([0, 1, 2].map((t) => hasStanding(r.ledger, r.host.repo, t as 0 | 1 | 2))).toEqual([true, true, false]);
    const next = await gate(r.deps, change(r, 2, 'next').change.number);
    expect(next).toMatchObject({ decision: 'would_merge', merged: false });
    // Tier 1 still merges.
    r.delivery.deploy('site', r.host.head('main'));
    expect((await gate(r.deps, change(r, 1, 'small').change.number)).merged).toBe(true);
  });

  it('C5.5f the audit rate for a tier can raise the audit rate and never lower it', async () => {
    const audited = T2.replace('audit_rate: 0.10', 'audit_rate: 0.10\n  audit_rate_by_tier: { 2: 0.50, 1: 0.01 }');
    const r = await ready(audited);
    // A draw of 0.30: above the general rate of 0.10, below Tier 2's 0.50.
    r.deps.random = () => 0.30;
    const t2 = await gate(r.deps, change(r, 2, 'audited').change.number);
    expect(t2).toMatchObject({ decision: 'would_merge', merged: false });
    expect(predicate(t2)).toMatchObject({ run: { audit: true }, decision: { reason: 'Tier 2 bar met; selected for audit, so a person decides.' } });
    expect((await gate(r.deps, change(r, 1, 'not-audited').change.number)).merged).toBe(true);
    // A draw of 0.05: Tier 1's entry of 0.01 does not lower the general 0.10.
    r.deps.random = () => 0.05;
    expect(predicate(await gate(r.deps, change(r, 1, 'still-audited').change.number)).run.audit).toBe(true);
    expect(() => cfg(T2.replace('audit_rate: 0.10', 'audit_rate: 0.10\n  audit_rate_by_tier: { 3: 0.5 }'))).toThrow();
  });

  it('C5.6 a Tier 3 change is never merged by the factory, whatever its origin', async () => {
    const withSource = T2 + `sources:\n  - id: fix-checks\n    on: check_failed\n    scope: { paths: ["src/", "tests/"] }\n    limits: { per_day: 5, usd_per_week: 50 }\n`;
    const r = await ready(withSource);
    // Even with a standing record at Tier 3, which nothing in the factory can write.
    r.ledger.writeStanding({ repo: r.host.repo, tier: 3, standing: true, reason: 'forced by hand', confirmed_by: 'someone', at: r.host.now().toISOString() });
    expect(hasStanding(r.ledger, r.host.repo, 3)).toBe(true);
    expect(() => promote(r.ledger, cfg(withSource), r.host.repo, 3 as never, 'krishna', r.host.now())).toThrow();

    // From a person: a protected file, every check green, an approving review.
    const person = await gate(r.deps, change(r, 2, 'make', { edits: { Makefile: 'test:\n\tpytest -q\n', 'tests/test_make.py': 'def test(): pass\n' } }).change.number);
    expect(person).toMatchObject({ decision: 'escalate', merged: false });
    expect(predicate(person)).toMatchObject({ tier: { value: 3 }, decision: { reason: expect.stringMatching(/^Tier 3 always goes to a person/) } });

    // From a source: a self-raised work order whose change reaches a protected path is out of scope and Tier 3.
    authorizeSource(r.ledger, cfg(withSource), r.host.repo, 'fix-checks', 'krishna', r.host.head('main'), r.host.now());
    const sha = r.host.push('main', { 'src/a.py': 'x = 1\n' });
    r.host.setCheck(sha, 'test', 'failure');
    const wo = (await originate({ host: r.host, ledger: r.ledger, now: r.now })).find((e) => e.work_order)!.work_order!;
    const p = change(r, 2, 'self', { edits: { 'src/a.py': 'x = 2\n', 'tests/test_a.py': 'def test(): pass\n', 'install/run.sh': 'echo hi\n' } });
    r.store.putRun({ ...p.run, work_order: wo });
    const self = await gate(r.deps, p.change.number);
    expect(self).toMatchObject({ decision: 'escalate', merged: false });
    expect(predicate(self)).toMatchObject({ tier: { value: 3 }, origin: { kind: 'source', source: 'fix-checks' } });
    // The same, with the work order's scope widened by hand to cover it.
    const q = change(r, 2, 'self2', { edits: { 'install/run2.sh': 'echo hi\n', 'tests/test_b.py': 'def test(): pass\n' } });
    r.store.putRun({ ...q.run, work_order: { ...wo, scope: { paths: ['install/', 'tests/'] } } });
    expect(await gate(r.deps, q.change.number)).toMatchObject({ decision: 'escalate', merged: false });

    // Nothing was merged at Tier 3, and the default branch has none of it.
    expect(r.ledger.receipts().filter((x) => x.record.statement.predicate.tier.value === 3).map((x) => x.record.statement.predicate.decision.value)).toEqual(['escalate', 'escalate', 'escalate']);
    expect(await r.host.readFile('install/run.sh', 'main')).toBeNull();
    expect(await r.host.readFile('Makefile', 'main')).toBe('test:\n\tpytest\n');
  });

  it('C5.6b the decision procedure escalates Tier 3 whatever else it is told', () => {
    const all = { mode: 'earned' as const, outOfScope: [], hasWorkOrder: true, required: ['checks' as const], evidence: [{ kind: 'checks' as const, met: true, source: 'host' }], standing: true, auditRate: 0, draw: () => 0.99, canSign: true };
    expect(decide({ ...all, tier: 3 }).value).toBe('escalate');
    expect(decide({ ...all, tier: 3, tier2: { blockers: [] } }).value).toBe('escalate');
    // Tier 2 with no opt-in escalates; with it and nothing in the way it merges; with a blocker it escalates.
    expect(decide({ ...all, tier: 2 }).value).toBe('escalate');
    expect(decide({ ...all, tier: 2, tier2: { blockers: [] } }).value).toBe('merge');
    expect(decide({ ...all, tier: 2, tier2: { blockers: ['x'] } }).value).toBe('escalate');
    expect(decide({ ...all, tier: 2, tier2: { blockers: [] }, standing: false }).value).toBe('would_merge');
    expect(decide({ ...all, tier: 2, tier2: { blockers: [] }, mode: 'shadow' }).value).toBe('would_merge');
    expect(decide({ ...all, tier: 2, tier2: { blockers: [] }, paused: 'by dana' }).value).toBe('would_merge');
    // The opt-in changes nothing at Tiers 0 and 1.
    for (const tier of [0, 1] as const) expect(decide({ ...all, tier, tier2: { blockers: ['x'] } })).toEqual(decide({ ...all, tier }));
  });

  it('the Tier 2 conditions are listed in full, so a person sees everything that is missing at once', () => {
    const r = drig();
    const bare = T2.replace('holdout: [hidden]', 'holdout: []').replace('rollback: { automatic: true,', 'rollback: { automatic: false,').replace('one_change_per_deployment: true', 'one_change_per_deployment: false');
    expect(tier2Blockers(cfg(bare), r.ledger, r.host.repo, { lines: 500, files: 9 }, [], r.host.now())).toEqual([
      'no holdout check is configured',
      '500 lines changed, over the Tier 2 limit of 40',
      '9 files changed, over the Tier 2 limit of 3',
      'environment site does not allow an automatic rollback',
      'environment site does not deploy one change at a time',
      'environment site has no rollback that worked in the last 60 days',
    ]);
  });
});
