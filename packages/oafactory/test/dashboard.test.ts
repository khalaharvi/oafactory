import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { DASHBOARD_HTML, DASHBOARD_JS } from '../src/dashboard-page.js';
import { dashboardData, receiptDetail, serveDashboard, sourceFromDb, type DashboardSource } from '../src/dashboard.js';
import { gate } from '../src/gate.js';
import { Ledger, openDb } from '../src/ledger.js';
import { watch } from '../src/watcher.js';
import { DOC_EDIT, SRC_EDIT, propose, rig, type Rig } from './helpers.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

const source = (r: Rig): DashboardSource => ({
  ledger: r.ledger,
  runs: () => ['0001-1', '0002-1', '0003-1'].map((id) => r.store.getRun(id)).filter((x) => x !== undefined),
  usage: (id) => r.store.usage(id),
  now: () => new Date('2026-11-29T12:00:00Z'),
});

/** A merged would-merge that was watched to the end, plus an escalation. */
async function history(): Promise<Rig> {
  const r = rig();
  const a = propose(r, DOC_EDIT);
  await gate(r.deps, a.change.number);
  r.host.humanMerge(a.change.number);
  r.host.advance(169);
  await watch(r);
  await gate(r.deps, propose(r, SRC_EDIT, { review: false }).change.number);
  return r;
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('dashboard data', () => {
  it('summarises receipts, outcomes, standing and spending from the Ledger', async () => {
    const r = await history();
    const d = dashboardData(source(r));
    expect(d.generated_at).toBe('2026-11-29T12:00:00.000Z');
    expect(d.receipts).toHaveLength(2);
    const [latest, first] = d.receipts;
    // Newest first.
    expect(latest!.decision).toBe('escalate');
    expect(latest!.outcome).toBeNull();
    expect(first!.decision).toBe('would_merge');
    expect(first!.outcome).toMatchObject({ result: 'held', merged_by: 'person', human: 'agree' });
    expect(first!.host).toBe(r.host.kind);
    expect(d.repos).toHaveLength(1);
    expect(d.repos[0]).toMatchObject({ repo: 'acme/widgets', standing: [], watching: 0 });
    expect(d.repos[0]!.scoreboard.by_tier[0]!.held).toBe(1);
    expect(d.totals.runs).toBe(2);
    expect(d.totals.cost_usd).toBeCloseTo(d.receipts.reduce((n, x) => n + x.cost_usd, 0));
  });

  it('counts would-merge changes the Watcher has not settled yet', async () => {
    const r = rig();
    await gate(r.deps, propose(r, DOC_EDIT).change.number);
    expect(dashboardData(source(r)).repos[0]!.watching).toBe(1);
  });

  it('lists runs still in progress with what they have spent', () => {
    const r = rig();
    propose(r, DOC_EDIT);
    r.store.putRun({ ...r.store.getRun('0001-1')!, state: 'running' });
    r.store.addUsage('0001-1', 'anthropic/model-a', 100, 10, 0.25);
    const active = dashboardData(source(r)).active;
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ id: '0001-1', state: 'running' });
    expect(active[0]!.cost_usd).toBeGreaterThanOrEqual(0.25);
  });

  it('reads runs straight from the database file', () => {
    const db = openDb(':memory:');
    const src = sourceFromDb(new Ledger(db), db);
    expect(src.runs()).toEqual([]);
    expect(dashboardData(src)).toMatchObject({ receipts: [], repos: [], active: [] });
  });

  it('explains one receipt in plain words', async () => {
    const r = await history();
    const id = dashboardData(source(r)).receipts[1]!.id;
    const detail = receiptDetail(r.ledger, id)!;
    expect(detail.text).toContain('The factory would have accepted this change');
    expect(detail.text).toContain('merged by a person');
    expect(receiptDetail(r.ledger, 'nope')).toBeNull();
  });
});

describe('dashboard server', () => {
  async function serve() {
    const r = await history();
    const s = await serveDashboard(source(r));
    closers.push(s.close);
    return { r, s, host: { host: `127.0.0.1:${s.port}` } };
  }

  it('listens on loopback only and serves the page with a strict content policy', async () => {
    const { s, host } = await serve();
    expect(s.url).toBe(`http://127.0.0.1:${s.port}`);
    const page = await get(s.port, '/', host);
    expect(page.status).toBe(200);
    expect(page.body).toContain('<script src="/app.js"></script>');
    expect(String(page.headers['content-security-policy'])).toContain("script-src 'self'");
    expect(String(page.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect((await get(s.port, '/app.js', host)).headers['content-type']).toContain('javascript');
    expect((await get(s.port, '/app.css', host)).status).toBe(200);
  });

  it('refuses requests addressed to any other host name, so DNS rebinding cannot read the Ledger', async () => {
    const { s } = await serve();
    expect((await get(s.port, '/api/data', { host: 'evil.example' })).status).toBe(403);
    expect((await get(s.port, '/api/data', { host: `evil.example:${s.port}` })).status).toBe(403);
    expect((await get(s.port, '/api/data', { host: `localhost:${s.port}` })).status).toBe(200);
  });

  it('is read-only', async () => {
    const { s, host } = await serve();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect((await get(s.port, '/api/data', host, method)).status).toBe(405);
  });

  it('serves the data and one receipt as JSON', async () => {
    const { s, host } = await serve();
    const data = JSON.parse((await get(s.port, '/api/data', host)).body) as { receipts: Array<{ id: string }> };
    expect(data.receipts).toHaveLength(2);
    const one = await get(s.port, `/api/receipts/${encodeURIComponent(data.receipts[1]!.id)}`, host);
    expect(one.status).toBe(200);
    expect((JSON.parse(one.body) as { text: string }).text).toContain('merged by a person');
    expect((await get(s.port, '/api/receipts/nope', host)).status).toBe(404);
    expect((await get(s.port, '/nothing', host)).status).toBe(404);
  });
});

describe('dashboard page', () => {
  it('never parses Ledger text as HTML: receipts carry text an agent wrote', () => {
    expect(DASHBOARD_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  });

  it('loads nothing from outside the dashboard and uses no inline script or style', () => {
    expect(DASHBOARD_HTML).not.toMatch(/https?:\/\//);
    expect(DASHBOARD_HTML).not.toMatch(/<script[^>]*>\s*[^<\s]|style\s*=/i);
    expect(DASHBOARD_JS).not.toMatch(/\bstyle:/);
  });
});
