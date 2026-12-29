/**
 * Conformance suite, level 5 "Delivered", the control part (spec v0.2 proposal,
 * sections 9 and 11): pause, automatic pause, the rollback drill's record, and
 * the change-control report. Run against the in-memory host and delivery system.
 * C5.5 and C5.6 (Tier 2) are not implemented and have no tests here.
 */
import { describe, expect, it } from 'vitest';
import { parseFactoryConfig } from '../src/config.js';
import { FakeDelivery } from '../src/delivery/fake.js';
import { drillStatus, runDrill } from '../src/drill.js';
import { decide, gate, recordAbandoned } from '../src/gate.js';
import { authorizeSource, originate } from '../src/originate.js';
import { autoPause, pause, pauseState, resume } from '../src/pause.js';
import { changeControlReport, renderReport, reportCsv } from '../src/report.js';
import { hasStanding, promote } from '../src/standing.js';
import { watch } from '../src/watcher.js';
import { CONFIG, earned, propose, rig, type Rig } from './helpers.js';

const WEEK = 169;
const DAY = 24;
const few = (c: string) => c.replace('0: { after_held: 20', '0: { after_held: 2').replace('1: { after_held: 50', '1: { after_held: 2');
const DELIVERY = `delivery:
  environments:
    - id: site
      kind: service
      observe: { use: fake }
      one_change_per_deployment: true
      signals: [{ id: deploy, use: deployment_state }]
      rollback: { automatic: true, drill_days: 30 }
`;
const SOURCES = `sources:
  - id: fix-checks
    on: check_failed
    scope: { paths: ["src/", "tests/"] }
    limits: { per_day: 5, usd_per_week: 50 }
`;
const FULL = few(earned()) + DELIVERY + SOURCES;
const cfg = (text: string) => parseFactoryConfig(text);

interface DRig extends Rig { delivery: FakeDelivery; now: () => Date }
function drig(config: string): DRig {
  const r = rig({ config });
  const delivery = new FakeDelivery(() => r.host.now());
  delivery.deploy('site', r.host.head('main'));
  return Object.assign(r, { delivery, now: () => r.host.now() });
}
const withDelivery = (config: string) => config.includes('delivery:');

/** Earn standing at a tier: would-merge changes that a person merges, that are delivered, and that hold. */
async function earn(r: Rig | DRig, tier: 0 | 1, config: string) {
  for (let i = 0; i < 2; i++) {
    const p = propose(r, tier === 0 ? { [`docs/e${tier}-${r.n}.md`]: 'x\n' } : { [`src/e${r.n}.py`]: 'x = 1\n', [`tests/test_e${r.n}.py`]: 'def test(): pass\n' });
    expect((await gate(r.deps, p.change.number)).decision).toBe('would_merge');
    const sha = r.host.humanMerge(p.change.number);
    if ('delivery' in r) r.delivery.deploy('site', sha);
  }
  r.host.advance(WEEK);
  await watch({ ...r, now: () => r.host.now() });
  promote(r.ledger, cfg(config), r.host.repo, tier, 'krishna', r.host.now());
  expect(hasStanding(r.ledger, r.host.repo, tier)).toBe(true);
}
const docChange = (r: Rig, name: string) => propose(r, { [`docs/${name}.md`]: `${name}\n` });

describe('Level 5: Delivered, control', () => {
  it('C5.7 while paused, the factory raises no work and merges nothing, and the Watcher still rolls back', async () => {
    const r = drig(FULL);
    expect(withDelivery(FULL)).toBe(true);
    await earn(r, 0, FULL);
    authorizeSource(r.ledger, cfg(FULL), r.host.repo, 'fix-checks', 'krishna', r.host.head('main'), r.host.now());
    // Before the pause the factory merges on its own.
    const before = await gate(r.deps, docChange(r, 'before').change.number);
    expect(before.merged).toBe(true);
    const bad = r.delivery.deploy('site', before.mergeSha!);

    expect(pause(r.ledger, r.host.repo, 'dana', 'release freeze', r.host.now())).toMatch(/#pause#0$/);
    expect(pauseState(r.ledger, cfg(FULL), r.host.repo)).toMatchObject({ paused: true, by_config: false, why: expect.stringMatching(/by dana on \d{4}-\d\d-\d\d: release freeze/) });

    // Merges nothing: the same kind of change is now recorded as would_merge, and says why.
    const during = await gate(r.deps, docChange(r, 'during').change.number);
    expect(during).toMatchObject({ decision: 'would_merge', merged: false });
    expect(during.statement.predicate.decision.reason).toMatch(/standing held, but the factory is paused \(by dana .*release freeze\), so a person decides/);
    expect(during.statement.predicate.run.audit).toBe(false);

    // The Watcher still rolls back, and still reverts what the factory merged.
    r.delivery.setState('site', bad.id, 'failed');
    const e = (await watch({ ...r, gate: r.deps })).find((x) => x.change === before.statement.predicate.change.number)!;
    expect(e).toMatchObject({ action: 'rolled_back', demoted: [0] });
    expect(r.delivery.rollbacks).toEqual([expect.objectContaining({ environment: 'site', from: bad.id })]);
    expect(await r.host.readFile('docs/before.md', 'main')).toBeNull();
    // One demotion does not turn the person's pause into anything else.
    expect(r.ledger.pauses().map((p) => p.record.action)).toEqual(['pause']);

    // Raises no work: an authorized source with a live trigger raises nothing and proposes nothing.
    const sha = r.host.push('main', { 'src/a.py': 'x = 1\n' });
    r.host.setCheck(sha, 'test', 'failure');
    const raised = await originate({ host: r.host, ledger: r.ledger, now: r.now });
    expect(raised).toEqual([expect.objectContaining({ action: 'skipped', detail: expect.stringMatching(/the factory is paused/) })]);
    expect(r.ledger.originations()).toEqual([]);
    expect(r.host.opened).toEqual([]);
  });

  it('C5.7b only a person resumes, and merging starts again', async () => {
    const config = few(earned());
    const r = rig({ config });
    await earn(r, 0, config);
    pause(r.ledger, r.host.repo, 'dana', '', r.host.now());
    // Pausing twice records nothing new.
    expect(pause(r.ledger, r.host.repo, 'someone else', '', r.host.now())).toBeNull();
    expect((await gate(r.deps, docChange(r, 'a').change.number)).merged).toBe(false);

    expect(() => resume(r.ledger, cfg(config), r.host.repo, 'factory', '', r.host.now())).toThrow(/only a person can resume/);
    expect(() => resume(r.ledger, cfg(config), r.host.repo, ' ', '', r.host.now())).toThrow(/a person must resume/);
    expect(() => pause(r.ledger, r.host.repo, '', '', r.host.now())).toThrow(/say who is pausing/);
    expect(pauseState(r.ledger, cfg(config), r.host.repo).paused).toBe(true);

    resume(r.ledger, cfg(config), r.host.repo, 'krishna', 'freeze over', r.host.now());
    expect(pauseState(r.ledger, cfg(config), r.host.repo)).toEqual({ paused: false, by_config: false });
    expect((await gate(r.deps, docChange(r, 'b').change.number)).merged).toBe(true);
    expect(r.ledger.pauses().map((p) => [p.record.action, p.record.by])).toEqual([['pause', 'dana'], ['resume', 'krishna']]);
    // The first change was decided while paused. Its receipt is immutable; resuming does not merge it.
    expect(resume(r.ledger, cfg(config), r.host.repo, 'krishna', '', r.host.now())).toBeNull();
  });

  it('C5.7c autonomy.pause in the config pauses too, and no command lifts it', async () => {
    const config = few(earned());
    const r = rig({ config });
    await earn(r, 0, config);
    const paused = config.replace('autonomy:\n', 'autonomy:\n  pause: true\n');
    expect(cfg(paused).autonomy.pause).toBe(true);
    expect(cfg(config).autonomy.pause).toBe(false);
    r.host.push('main', { '.oafactory/factory.yaml': paused }, 'pause');
    const res = await gate(r.deps, docChange(r, 'a').change.number);
    expect(res).toMatchObject({ decision: 'would_merge', merged: false });
    expect(res.statement.predicate.decision.reason).toMatch(/autonomy\.pause is true in the config/);
    expect(() => resume(r.ledger, cfg(paused), r.host.repo, 'krishna', '', r.host.now())).toThrow(/autonomy\.pause is true in the factory config, so the factory stays paused/);
    expect(r.ledger.pauses()).toEqual([]);
  });

  it('C5.7d a pause never turns a decision into a merge, and changes nothing below the merge', () => {
    const base = { mode: 'earned' as const, tier: 0 as const, outOfScope: [], hasWorkOrder: true, required: ['checks' as const], evidence: [{ kind: 'checks' as const, met: true, source: 'host' }], standing: true, auditRate: 0, draw: () => 0.5, canSign: true };
    expect(decide(base).value).toBe('merge');
    expect(decide({ ...base, paused: 'by dana' }).value).toBe('would_merge');
    // What would have escalated still escalates, with its own reason.
    for (const other of [{ tier: 3 as const }, { evidence: [] }, { hasWorkOrder: false }, { outOfScope: ['x'] }]) {
      expect(decide({ ...base, ...other, paused: 'by dana' })).toEqual(decide({ ...base, ...other }));
    }
    // Without standing or in shadow mode the reason is the usual one, not the pause.
    expect(decide({ ...base, standing: false, paused: 'x' })).toEqual(decide({ ...base, standing: false }));
    expect(decide({ ...base, mode: 'shadow', paused: 'x' })).toEqual(decide({ ...base, mode: 'shadow' }));
  });

  it('C5.8 two demotions within one watch window pause the factory', async () => {
    const config = few(earned());
    const r = rig({ config });
    await earn(r, 0, config);
    await earn(r, 1, config);
    // A tier 1 change is reverted: tier 1 loses standing, tier 0 keeps it. One demotion; no pause.
    const one = await gate(r.deps, propose(r, { 'src/bad.py': 'bad = 1\n', 'tests/test_bad.py': 'x\n' }).change.number);
    expect(one.merged).toBe(true);
    r.host.humanRevert(one.mergeSha!);
    await watch(r);
    expect([hasStanding(r.ledger, r.host.repo, 0), hasStanding(r.ledger, r.host.repo, 1)]).toEqual([true, false]);
    expect(pauseState(r.ledger, cfg(config), r.host.repo).paused).toBe(false);
    expect((await gate(r.deps, docChange(r, 'still-merging').change.number)).merged).toBe(true);

    // Two days later a tier 0 change is reverted as well: the second demotion in the window.
    r.host.advance(2 * DAY);
    const two = await gate(r.deps, docChange(r, 'oops').change.number);
    expect(two.merged).toBe(true);
    r.host.humanRevert(two.mergeSha!);
    await watch(r);
    const state = pauseState(r.ledger, cfg(config), r.host.repo);
    expect(state).toMatchObject({ paused: true, why: expect.stringMatching(/by factory on .*: 2 demotions within 168 hours/) });
    expect(r.ledger.pauses().map((p) => p.record)).toEqual([expect.objectContaining({ action: 'pause', by: 'factory' })]);
    // It is written once, and only a person lifts it.
    await watch(r);
    expect(r.ledger.pauses().length).toBe(1);
    resume(r.ledger, cfg(config), r.host.repo, 'krishna', 'looked into both', r.host.now());
    // The demotions a person has answered do not pause it again.
    await watch(r);
    expect(pauseState(r.ledger, cfg(config), r.host.repo).paused).toBe(false);
  });

  it('C5.8b one revert that removes standing at two tiers is one demotion, and old demotions do not count', async () => {
    const config = few(earned());
    const r = rig({ config });
    await earn(r, 0, config);
    await earn(r, 1, config);
    const res = await gate(r.deps, docChange(r, 'oops').change.number);
    r.host.humanRevert(res.mergeSha!);
    // The Watcher reads the simulated clock here, so the demotion's time can be compared with later ones.
    expect((await watch({ ...r, now: () => r.host.now() })).find((e) => e.action === 'reverted')).toMatchObject({ demoted: [0, 1] });
    expect(r.ledger.standings().filter((s) => !s.record.standing).length).toBe(2);
    expect(pauseState(r.ledger, cfg(config), r.host.repo).paused).toBe(false);

    // A second, separate demotion outside the watch window does not pause.
    const at = (h: number) => new Date(r.host.now().getTime() + h * 3_600_000);
    r.ledger.writeStanding({ repo: r.host.repo, tier: 0, standing: false, reason: 'demoted: another change was reverted', at: at(WEEK + 1).toISOString() });
    expect(autoPause(r.ledger, cfg(config), r.host.repo, at(WEEK + 2))).toBeNull();
    // Inside it, it does.
    expect(autoPause(r.ledger, cfg(config), r.host.repo, at(WEEK - 1))).toMatch(/#pause#0$/);
  });

  it('C5.9 the change-control report for a period lists every change in it, with origin, authorization, author, evidence, decision and outcome', async () => {
    const r = drig(FULL);
    await earn(r, 0, FULL);                                             // two would-merge changes a person merged
    r.host.advance(1);                                                  // the period starts after the promotion
    const start = r.host.now();
    const record = authorizeSource(r.ledger, cfg(FULL), r.host.repo, 'fix-checks', 'krishna', r.host.head('main'), r.host.now());

    // 1. Asked for by a person, merged by the factory, delivered and held.
    const merged = await gate(r.deps, docChange(r, 'merged').change.number);
    r.delivery.deploy('site', merged.mergeSha!);
    // 2. Asked for by a person, Tier 3: escalated.
    const escalated = await gate(r.deps, propose(r, { Makefile: 'x\n' }).change.number);
    // 3. Abandoned before it produced a change.
    const dead = propose(r, { 'docs/never.md': 'x\n' });
    recordAbandoned(r.deps, dead.run, cfg(FULL), 'Run exceeded its budget.', 'base');
    // 4. Raised by a source.
    const sha = r.host.push('main', { 'src/a.py': 'x = 1\n' });
    r.host.setCheck(sha, 'test', 'failure');
    r.delivery.deploy('site', sha);
    const wo = (await originate({ host: r.host, ledger: r.ledger, now: r.now })).find((e) => e.work_order)!.work_order!;
    const self = propose(r, { 'src/fix.py': 'y = 2\n', 'tests/test_fix.py': 'def test(): pass\n' });
    r.store.putRun({ ...self.run, work_order: wo });
    const raised = await gate(r.deps, self.change.number);
    // 5. Merged by the factory, then its deployment failed: rolled back.
    const broke = await gate(r.deps, docChange(r, 'broke').change.number);
    r.delivery.deploy('site', broke.mergeSha!, 'failed');
    await watch({ ...r, gate: r.deps });
    pause(r.ledger, r.host.repo, 'dana', 'after the rollback', r.host.now());
    r.host.advance(WEEK);
    await watch({ ...r, gate: r.deps });
    const end = r.host.now();

    const report = changeControlReport(r.ledger, r.host.repo, { from: start, to: new Date(end.getTime() + 1) }, end);
    const ids = (x: { statement: { predicate: { id: string } } }) => x.statement.predicate.id;
    // The population: every receipt in the period, including the abandoned and the escalated one. The two before it are not in it.
    expect(report.population).toBe(5);
    expect(report.changes.map((c) => c.receipt).sort()).toEqual([ids(merged), ids(escalated), dead.run.id, ids(raised), ids(broke)].sort());
    expect(r.ledger.receipts().length).toBe(7);
    const of = (id: string) => report.changes.find((c) => c.receipt === id)!;

    // Origin and authorization.
    expect(of(ids(merged)).origin).toEqual({ kind: 'person', requested_by: 'krishna' });
    expect(of(ids(merged)).authorization).toBeNull();
    expect(of(ids(raised)).origin).toEqual({ kind: 'source', source: 'fix-checks', trigger: { check: 'test', commit: sha } });
    expect(of(ids(raised)).authorization).toMatchObject({ record, by: 'krishna' });
    // Author, and the reviewer's independence.
    expect(of(ids(merged)).author).toEqual({ runner: 'mini-swe-agent', model: 'anthropic/model-a' });
    expect(of(ids(merged)).reviewer).toEqual({ reviewer: 'pr-agent', model: 'openai/model-b', independent: true });
    // What was changed.
    expect(of(ids(merged))).toMatchObject({ change: merged.statement.predicate.change.number, commit: merged.statement.subject[0]!.digest.gitCommit, tier: 0 });
    // Evidence, each with its source.
    expect(of(ids(merged)).evidence).toEqual(merged.statement.predicate.evidence.map((e) => ({ kind: e.kind, met: e.met, source: e.source })));
    expect(of(ids(merged)).evidence.length).toBeGreaterThan(0);
    // Decision, and who looked.
    expect(of(ids(merged))).toMatchObject({ decision: { value: 'merge', mode: 'earned' }, person: { decided: false, merged_by: 'factory' } });
    expect(of(ids(escalated))).toMatchObject({ tier: 3, decision: { value: 'escalate' }, person: { decided: true } });
    expect(of(dead.run.id)).toMatchObject({ decision: { value: 'abandon', reason: 'Run exceeded its budget.' }, outcome: null, unverified: [expect.stringMatching(/abandoned/)] });
    // Outcome, and what happened when it did not work.
    expect(of(ids(merged)).outcome).toMatchObject({ result: 'held', environments: [{ id: 'site', result: 'healthy' }] });
    expect(of(ids(broke)).outcome).toMatchObject({ result: 'rolled_back' });
    expect(of(ids(broke)).deployments.map((d) => d.event).sort()).toEqual(['failed', 'rollback_requested']);
    expect(report.events.standing).toEqual([expect.objectContaining({ tier: 0, standing: false, reason: expect.stringMatching(/rolled back/) })]);
    expect(report.events.authorizations).toEqual([expect.objectContaining({ record, source: 'fix-checks', action: 'authorize', by: 'krishna' })]);
    expect(report.events.pauses).toEqual([{ action: 'pause', by: 'dana', reason: 'after the rollback', at: expect.any(String) }]);
    expect(report.counts).toMatchObject({ factory_merged: 2, by_decision: { merge: 2, escalate: 1, abandon: 1, would_merge: 1 }, by_origin: { person: 4, 'source:fix-checks': 1 }, by_outcome: { held: 1, rolled_back: 1 } });
    expect(report.separation_of_duties.length).toBe(4);

    // From the Ledger alone: the same report from a copy of the records, with no host, config or run store.
    expect(changeControlReport(r.ledger, r.host.repo, { from: start, to: new Date(end.getTime() + 1) }, end)).toEqual(report);
    // A period with nothing in it is an empty population, not an error.
    expect(changeControlReport(r.ledger, r.host.repo, { from: new Date(0), to: new Date(1) }).population).toBe(0);

    // The two renderings carry one row per change.
    const csv = reportCsv(report).trimEnd().split('\n');
    expect(csv.length).toBe(1 + report.population);
    expect(csv[0]).toMatch(/^receipt,issued_at,change,commit,origin,authorized_by,/);
    expect(csv.find((l) => l.startsWith(`${ids(raised)},`))).toMatch(/source:fix-checks,krishna,/);
    const text = renderReport(report);
    for (const c of report.changes) expect(text).toContain(c.receipt);
    expect(text).toMatch(/asked for by: source fix-checks, authorized by krishna/);
    expect(text).toMatch(/Whether they satisfy a control is for an auditor to decide/);
  });

  it('C5.9b a value that a spreadsheet would run as a formula is not written as one', () => {
    const r = rig();
    const p = propose(r, { 'docs/a.md': 'a\n' });
    r.store.putRun({ ...p.run, work_order: { ...p.run.work_order, requested_by: '=HYPERLINK("http://evil","x")' } });
    return gate(r.deps, p.change.number).then(() => {
      const csv = reportCsv(changeControlReport(r.ledger, r.host.repo, { from: new Date(0), to: new Date(r.host.now().getTime() + 1) }));
      expect(csv).toContain('"person:=HYPERLINK(""http://evil"",""x"")"');
      expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
    });
  });

  it('a rollback drill returns the environment to its previous deployment and records whether it worked', async () => {
    const r = drig(FULL);
    const config = cfg(FULL);
    const first = (await r.delivery.listDeployments('site'))[0]!;
    expect(drillStatus(r.ledger, config, r.host.repo, r.host.now())).toEqual([{ environment: 'site', drill_days: 30, current: false }]);
    // Nothing to go back to yet: nothing is changed and nothing recorded.
    expect(await runDrill(r, config, r.host.repo, 'site', 'krishna')).toMatchObject({ ok: false, detail: expect.stringMatching(/no earlier ready deployment/) });
    expect(r.ledger.deployments()).toEqual([]);

    const second = r.delivery.deploy('site', r.host.push('main', { 'docs/x.md': 'x\n' }));
    // A refusal is recorded as a failed drill and does not count.
    r.delivery.refuseRollback = true;
    expect(await runDrill(r, config, r.host.repo, 'site', 'krishna')).toMatchObject({ ok: false, detail: expect.stringMatching(/refused/) });
    expect(drillStatus(r.ledger, config, r.host.repo, r.host.now())[0]!.current).toBe(false);
    r.delivery.refuseRollback = false;

    expect(await runDrill(r, config, r.host.repo, 'site', 'krishna')).toEqual({ ok: true, environment: 'site', from: second.id, to: first.id, detail: `rolled back from ${second.id} to ${first.id}` });
    expect(r.delivery.rollbacks).toEqual([expect.objectContaining({ from: second.id, to: first.id, reason: 'rollback drill by krishna' })]);
    expect(r.ledger.deployments().map((d) => [d.record.event, d.record.by])).toEqual([['drill_failed', 'krishna'], ['drill', 'krishna']]);
    expect(drillStatus(r.ledger, config, r.host.repo, r.host.now())).toEqual([{ environment: 'site', drill_days: 30, last: expect.any(String), how: 'drill', current: true }]);
    // It goes out of date after drill_days.
    r.host.advance(31 * DAY);
    expect(drillStatus(r.ledger, config, r.host.repo, r.host.now())[0]!.current).toBe(false);

    await expect(runDrill(r, config, r.host.repo, 'site', '')).rejects.toThrow(/a person runs a drill/);
    await expect(runDrill(r, config, r.host.repo, 'nope', 'krishna')).rejects.toThrow(/no delivery environment "nope"/);
    // The report shows drills.
    expect(changeControlReport(r.ledger, r.host.repo, { from: new Date(0), to: new Date(r.host.now().getTime() + 1) }).events.drills.map((d) => d.event)).toEqual(['drill_failed', 'drill']);
  });

  it('a drill the delivery system accepted but did not carry out is a failed drill', async () => {
    const r = drig(FULL);
    r.delivery.deploy('site', r.host.push('main', { 'docs/x.md': 'x\n' }));
    // Says yes, does nothing.
    const lazy = { listDeployments: (e: string) => r.delivery.listDeployments(e), getDeployment: (e: string, id: string) => r.delivery.getDeployment(e, id), readSignal: r.delivery.readSignal.bind(r.delivery), requestRollback: async () => {} };
    const res = await runDrill({ delivery: lazy, ledger: r.ledger, now: r.now }, cfg(FULL), r.host.repo, 'site', 'krishna');
    expect(res).toMatchObject({ ok: false, detail: expect.stringMatching(/accepted, but dpl_\d+ is still "ready"/) });
    expect(r.ledger.deployments().map((d) => d.record.event)).toEqual(['drill_failed']);
    expect(drillStatus(r.ledger, cfg(FULL), r.host.repo, r.host.now())[0]!.current).toBe(false);
  });

  it('a rollback the Watcher made for real counts as an exercised rollback', async () => {
    const r = drig(FULL);
    await earn(r as DRig, 0, FULL);
    const a = await gate(r.deps, docChange(r, 'breaks').change.number);
    r.delivery.deploy('site', a.mergeSha!, 'failed');
    await watch({ ...r, gate: r.deps });
    expect(drillStatus(r.ledger, cfg(FULL), r.host.repo, r.host.now())[0]).toMatchObject({ how: 'rollback', current: true });
  });

  it('C5.8c two factory-merged changes undone in one window pause the factory, though the first left no standing for the second to remove', async () => {
    const config = few(earned());
    const r = rig({ config });
    await earn(r, 0, config);
    // Both are merged while the factory has standing. Then both are reverted. The Watcher reads the simulated clock, so the second change is still being watched.
    const one = await gate(r.deps, docChange(r, 'first').change.number);
    const two = await gate(r.deps, docChange(r, 'second').change.number);
    expect([one.merged, two.merged]).toEqual([true, true]);
    r.host.humanRevert(one.mergeSha!);
    await watch({ ...r, now: () => r.host.now() });
    expect(hasStanding(r.ledger, r.host.repo, 0)).toBe(false);
    expect(pauseState(r.ledger, cfg(config), r.host.repo).paused).toBe(false);
    r.host.humanRevert(two.mergeSha!);
    await watch({ ...r, now: () => r.host.now() });
    // The second revert wrote no standing record: there was nothing left to remove. It is still the second demotion.
    expect(new Set(r.ledger.standings().filter((s) => !s.record.standing).map((s) => s.record.reason)).size).toBe(1);
    expect(pauseState(r.ledger, cfg(config), r.host.repo)).toMatchObject({ paused: true, why: expect.stringMatching(/2 demotions within 168 hours/) });
  });

  it('C5.8d demotions at two tiers for the same stated reason are two demotions, and a change a person merged is none', () => {
    const config = few(earned());
    const r = rig({ config });
    const at = r.host.now();
    const why = 'demoted: audit agreement 0.94 fell below 0.95';
    r.ledger.writeStanding({ repo: r.host.repo, tier: 0, standing: false, reason: why, at: at.toISOString() });
    // A change a person merged and then reverted removes no standing and is not a demotion.
    r.ledger.writeOutcome({ repo: r.host.repo, receipt_id: 'r-person', change: 9, tier: 0, merged_by: 'person', human: 'agree', result: 'reverted', flaky: [], at: at.toISOString() });
    expect(autoPause(r.ledger, cfg(config), r.host.repo, at)).toBeNull();
    r.ledger.writeStanding({ repo: r.host.repo, tier: 1, standing: false, reason: why, at: at.toISOString() });
    expect(autoPause(r.ledger, cfg(config), r.host.repo, at)).not.toBeNull();
  });

  it('C5.9c the report lists work the factory raised or proposed, and a change from before the period that was undone in it', async () => {
    const r = drig(FULL);
    await earn(r, 0, FULL);
    const before = await gate(r.deps, docChange(r, 'before').change.number);
    expect(before.merged).toBe(true);
    r.host.advance(1);
    const start = r.host.now();
    authorizeSource(r.ledger, cfg(FULL), r.host.repo, 'fix-checks', 'krishna', r.host.head('main'), r.host.now());
    const sha = r.host.push('main', { 'src/a.py': 'x = 1\n' });
    r.host.setCheck(sha, 'test', 'failure');
    const wo = (await originate({ host: r.host, ledger: r.ledger, now: r.now })).find((e) => e.work_order)!.work_order!;
    // The change merged before the period is reverted inside it.
    r.host.humanRevert(before.mergeSha!);
    await watch({ ...r, gate: r.deps, now: r.now });
    const end = new Date(r.host.now().getTime() + 1);

    const report = changeControlReport(r.ledger, r.host.repo, { from: start, to: end }, end);
    expect(report.changes.map((c) => c.receipt)).not.toContain(before.statement.predicate.id);
    expect(report.events.earlier_changes).toEqual([expect.objectContaining({ receipt: before.statement.predicate.id, result: 'reverted', merged_by: 'factory' })]);
    // The work order was raised and never run: it has no receipt, and the report still shows it.
    expect(report.events.originations).toEqual([expect.objectContaining({ source: 'fix-checks', action: 'raised', work_order: wo.id })]);
    const text = renderReport(report);
    expect(text).toMatch(new RegExp(`source fix-checks raised work order ${wo.id}`));
    expect(text).toMatch(/from before the period, ended reverted/);
    // A period with none of either says so by leaving them out.
    const quiet = changeControlReport(r.ledger, r.host.repo, { from: new Date(end.getTime() + 1000), to: new Date(end.getTime() + 2000) }, end);
    expect([quiet.events.originations, quiet.events.earlier_changes]).toEqual([[], []]);
  });
});

// The plain config has no delivery; say so once so a reader does not assume the helper covers it.
expect(withDelivery(CONFIG)).toBe(false);
