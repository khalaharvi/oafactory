import { afterEach, describe, expect, it } from 'vitest';
import { parseFactoryConfig } from '../src/config.js';
import { DASHBOARD_JS } from '../src/dashboard-page.js';
import { dashboardData, repoControl, serveDashboard, sourceFromDb } from '../src/dashboard.js';
import { FakeHost } from '../src/host/fake.js';
import { Ledger, openDb } from '../src/ledger.js';
import { authorizeSource, originate, revokeSource } from '../src/originate.js';
import { pause, resume } from '../src/pause.js';
import { CONFIG } from './helpers.js';

// The dashboard shows the records that are not about one change: pauses, source
// authorizations, work the factory raised itself, and rollback drills.

const SOURCES = `sources:
  - id: fix-checks
    on: check_failed
    scope: { paths: ["src/", "tests/"] }
    limits: { per_day: 1, usd_per_week: 5 }
  - id: redo
    on: revert_followup
    scope: { paths: ["src/"] }
    limits: { per_day: 1, usd_per_week: 5 }
`;
const TEXT = CONFIG + SOURCES;

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

function world() {
  const db = openDb(':memory:');
  const ledger = new Ledger(db);
  const host = new FakeHost('acme/widgets', { '.oafactory/factory.yaml': TEXT, 'src/a.py': 'x = 1\n' });
  return { db, ledger, host, config: parseFactoryConfig(TEXT) };
}
/** The head of main fails the required check `test`, so a `check_failed` source has something to raise. */
function breakMain(w: ReturnType<typeof world>, name: string) {
  const sha = w.host.push('main', { [`src/${name}.py`]: 'x = 1\n' }, `add ${name}`);
  w.host.setCheck(sha, 'test', 'failure');
}

describe('the dashboard shows self-raised work and control records', () => {
  it('a repository with none of them has an empty control section, and the page draws nothing for it', () => {
    const w = world();
    expect(repoControl(w.ledger, 'acme/widgets')).toEqual({ paused: null, sources: [], originations: [], drills: [] });
    expect(dashboardData(sourceFromDb(w.ledger, w.db)).repos).toEqual([]);
    expect(DASHBOARD_JS).toContain('control.length ?');
  });

  it('shows a pause until a person lifts it, and lists a repository that has only a pause', () => {
    const w = world();
    pause(w.ledger, w.host.repo, 'dana', 'two bad releases', w.host.now());
    const data = dashboardData(sourceFromDb(w.ledger, w.db));
    expect(data.repos.map((r) => r.repo)).toEqual(['acme/widgets']);
    expect(data.repos[0]!.control.paused).toEqual({ by: 'dana', reason: 'two bad releases', at: w.host.now().toISOString() });
    resume(w.ledger, w.config, w.host.repo, 'dana', 'looked into both', w.host.now());
    expect(repoControl(w.ledger, w.host.repo).paused).toBeNull();
  });

  it('shows the last authorization record of each source, and what each has raised and proposed', async () => {
    const w = world();
    authorizeSource(w.ledger, w.config, w.host.repo, 'fix-checks', 'krishna', w.host.head('main'), w.host.now());
    authorizeSource(w.ledger, w.config, w.host.repo, 'redo', 'krishna', w.host.head('main'), w.host.now());
    revokeSource(w.ledger, w.config, w.host.repo, 'redo', 'dana', w.host.head('main'), w.host.now(), 'not needed');
    breakMain(w, 'b');
    const first = await originate({ host: w.host, ledger: w.ledger, now: () => w.host.now() });
    const wo = first.find((e) => e.action === 'raised')!.work_order!;
    // A day later it is still red and the first work order has a receipt: the source is asked again, and is at its limit.
    w.host.advance(1);
    breakMain(w, 'c');
    w.ledger.writeOrigination({ repo: w.host.repo, source: 'fix-checks', trigger_key: 'k2', trigger: { check: 'lint', commit: 'abc1234' }, action: 'proposed', issue: 7, reason: 'source "fix-checks" has raised 1 work orders today (limit 1)', at: w.host.now().toISOString() });

    const c = repoControl(w.ledger, w.host.repo);
    expect(c.sources).toEqual([
      expect.objectContaining({ source: 'fix-checks', action: 'authorize', by: 'krishna', reason: null, raised: 1, proposed: 1 }),
      expect.objectContaining({ source: 'redo', action: 'revoke', by: 'dana', reason: 'not needed', raised: 0, proposed: 0 }),
    ]);
    // Newest first.
    expect(c.originations).toEqual([
      expect.objectContaining({ source: 'fix-checks', action: 'proposed', issue: 7, work_order: null, reason: expect.stringMatching(/limit 1/) }),
      expect.objectContaining({ source: 'fix-checks', action: 'raised', work_order: wo.id, issue: null }),
    ]);
  });

  it('keeps the last 10 originations and the last rollback record of each environment', () => {
    const w = world();
    for (let i = 0; i < 14; i++) w.ledger.writeOrigination({ repo: w.host.repo, source: null, trigger_key: `k${i}`, trigger: { check: 'test', commit: 'abc1234' }, action: 'proposed', issue: i, reason: 'no source is configured for check_failed', at: new Date(w.host.now().getTime() + i * 1000).toISOString() });
    const dep = (environment: string, deployment: string, event: 'drill' | 'drill_failed' | 'rollback_requested' | 'rollback_refused' | 'ready', by?: string) =>
      w.ledger.writeDeployment({ repo: w.host.repo, environment, deployment, commit: 'abc', event, receipt_id: 'r', ...(by ? { by } : {}), at: w.host.now().toISOString() });
    dep('site', 'd1', 'drill_failed', 'dana');
    dep('site', 'd2', 'drill', 'dana');
    dep('site', 'd3', 'ready');
    dep('packages', 'p1', 'rollback_refused');
    const c = repoControl(w.ledger, w.host.repo);
    expect(c.originations.map((o) => o.issue)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(c.drills).toEqual([
      { environment: 'packages', event: 'rollback_refused', by: null, at: w.host.now().toISOString() },
      { environment: 'site', event: 'drill', by: 'dana', at: w.host.now().toISOString() },
    ]);
  });

  it('serves them with the rest of the data, and Tier 2 standing is shown when there is some', async () => {
    const w = world();
    pause(w.ledger, w.host.repo, 'dana', 'checking', w.host.now());
    w.ledger.writeStanding({ repo: w.host.repo, tier: 2, standing: true, reason: 'promoted', confirmed_by: 'krishna', at: w.host.now().toISOString() });
    const server = await serveDashboard(sourceFromDb(w.ledger, w.db), { port: 0 });
    closers.push(() => server.close());
    const data = await (await fetch(`${server.url}/api/data`)).json() as ReturnType<typeof dashboardData>;
    expect(data.repos[0]).toMatchObject({ repo: 'acme/widgets', standing: [2], control: { paused: { by: 'dana' } } });
    // The page names the pause first, and offers the command that lifts it. It has no button that does.
    expect(DASHBOARD_JS).toContain('Paused: merges nothing, raises no work');
    expect(DASHBOARD_JS).toContain('oafactory resume --confirm <name>');
    expect(DASHBOARD_JS).not.toMatch(/method:\s*['"]POST/);
  });
});
