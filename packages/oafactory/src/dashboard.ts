import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { explainReceipt } from './explain.js';
import type { DatabaseSync } from 'node:sqlite';
import { Store, type Ledger, type RunRow, type Usage } from './ledger.js';
import { scoreboard, type Scoreboard } from './scoreboard.js';
import { hasStanding } from './standing.js';
import type { Tier } from './types.js';
import { DASHBOARD_CSS, DASHBOARD_HTML, DASHBOARD_JS } from './dashboard-page.js';

/**
 * A read-only view of the Ledger for the people who run the factory. It never
 * merges, promotes or writes anything: those stay in the CLI, where each one is
 * a deliberate command. The page shows the command to run instead.
 */

export interface ReceiptSummary {
  id: string;
  host: string;
  repo: string;
  change: number | null;
  work_order: string | null;
  issued_at: string;
  tier: Tier;
  decision: string;
  mode: 'shadow' | 'earned';
  reason: string;
  attempt: number;
  runner_model: string;
  cost_usd: number;
  minutes: number;
  audit: boolean;
  unverified: number;
  outcome: { result: string; merged_by: string | null; human: string | null; flaky: string[] } | null;
}

export interface ActiveRun { id: string; repo: string; state: string; change: number | null; attempt: number; started_at: string | null; budget_usd: number; cost_usd: number }

export interface RepoSummary {
  repo: string;
  standing: Tier[];
  history: Array<{ tier: Tier; standing: boolean; reason: string; confirmed_by: string | null; at: string }>;
  scoreboard: Scoreboard;
  watching: number;
}

export interface DashboardData {
  generated_at: string;
  totals: Scoreboard & { cost_usd: number };
  repos: RepoSummary[];
  active: ActiveRun[];
  receipts: ReceiptSummary[];
}

export interface DashboardSource {
  ledger: Ledger;
  /** Runs from the operational store, including ones that have not reached the Gate yet. */
  runs: () => RunRow[];
  usage: (runId: string) => Usage;
  now?: () => Date;
}

const ACTIVE = new Set(['queued', 'running', 'gated']);

/** Runs from the operational store in the same database file. Read-only. */
export function sourceFromDb(ledger: Ledger, db: DatabaseSync): DashboardSource {
  const store = new Store(db);
  return {
    ledger,
    runs: () => (db.prepare('SELECT body FROM runs').all() as Array<{ body: string }>).map((r) => JSON.parse(r.body) as RunRow),
    usage: (id) => store.usage(id),
  };
}

export function dashboardData(src: DashboardSource): DashboardData {
  const { ledger } = src;
  const outcomes = new Map(ledger.outcomes().map((o) => [o.id, o.record]));
  const receipts: ReceiptSummary[] = ledger.receipts().map(({ record }) => {
    const p = record.statement.predicate;
    const o = outcomes.get(p.id);
    return {
      id: p.id, host: p.change.host, repo: p.change.repo, change: p.change.number, work_order: p.work_order, issued_at: p.issued_at,
      tier: p.tier.value, decision: p.decision.value, mode: p.decision.mode, reason: p.decision.reason,
      attempt: p.run.attempt, runner_model: p.run.runner_model, cost_usd: p.run.cost_usd, minutes: p.run.minutes, audit: p.run.audit,
      unverified: p.unverified.length,
      outcome: o ? { result: o.result, merged_by: o.merged_by, human: o.human, flaky: o.flaky } : null,
    };
  }).sort((a, b) => b.issued_at.localeCompare(a.issued_at));

  const repoNames = [...new Set([...receipts.map((r) => r.repo), ...ledger.standings().map((s) => s.repo)])].sort();
  const repos: RepoSummary[] = repoNames.map((repo) => ({
    repo,
    standing: ([0, 1] as Tier[]).filter((t) => hasStanding(ledger, repo, t)),
    history: ledger.standings(repo).map(({ record: s }) => ({ tier: s.tier, standing: s.standing, reason: s.reason, confirmed_by: s.confirmed_by ?? null, at: s.at })),
    scoreboard: scoreboard(ledger, repo),
    // Merged or would-merge changes with no outcome yet: what `oafactory watch` still has to settle.
    watching: receipts.filter((r) => r.repo === repo && !r.outcome && (r.decision === 'merge' || r.decision === 'would_merge')).length,
  }));

  const active: ActiveRun[] = src.runs().filter((r) => ACTIVE.has(r.state)).map((r) => ({
    id: r.id, repo: r.repo, state: r.state, change: r.change, attempt: r.attempt, started_at: r.started_at,
    budget_usd: r.budget_usd, cost_usd: src.usage(r.id).cost_usd,
  })).sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''));

  return {
    generated_at: (src.now ?? (() => new Date()))().toISOString(),
    totals: { ...scoreboard(ledger), cost_usd: receipts.reduce((n, r) => n + r.cost_usd, 0) },
    repos, active, receipts,
  };
}

/** The receipt in plain words, plus the raw statement, for the detail panel. */
export function receiptDetail(ledger: Ledger, id: string): { id: string; text: string; statement: unknown; signed: boolean } | null {
  const rec = ledger.receipt(id);
  if (!rec) return null;
  return { id, text: explainReceipt(rec.record.statement, ledger.outcome(id)?.record), statement: rec.record.statement, signed: !!rec.record.signed };
}

export interface DashboardServer { url: string; port: number; close(): Promise<void> }

/**
 * Serve the dashboard on loopback only. Requests whose Host header is not this
 * address are refused, so a web page elsewhere cannot read the Ledger through
 * DNS rebinding. Only GET is served; there is nothing to change.
 */
export async function serveDashboard(src: DashboardSource, opts: { port?: number } = {}): Promise<DashboardServer> {
  let allowed = new Set<string>();
  const server = createServer((req, res) => handle(src, allowed, req, res));
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(opts.port ?? 0, '127.0.0.1', resolve); });
  const port = (server.address() as AddressInfo).port;
  allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  return {
    url: `http://127.0.0.1:${port}`, port,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

function handle(src: DashboardSource, allowed: Set<string>, req: IncomingMessage, res: ServerResponse): void {
  const send = (status: number, type: string, body: string) => { res.writeHead(status, { 'content-type': type, ...SECURITY_HEADERS }); res.end(body); };
  if (!allowed.has(req.headers.host ?? '')) return send(403, 'text/plain; charset=utf-8', 'the dashboard only answers requests addressed to 127.0.0.1 or localhost');
  if (req.method !== 'GET') return send(405, 'text/plain; charset=utf-8', 'the dashboard is read-only');
  const path = (req.url ?? '/').split('?')[0]!;
  try {
    if (path === '/') return send(200, 'text/html; charset=utf-8', DASHBOARD_HTML);
    if (path === '/app.js') return send(200, 'text/javascript; charset=utf-8', DASHBOARD_JS);
    if (path === '/app.css') return send(200, 'text/css; charset=utf-8', DASHBOARD_CSS);
    if (path === '/api/data') return send(200, 'application/json', JSON.stringify(dashboardData(src)));
    const m = /^\/api\/receipts\/([^/]+)$/.exec(path);
    if (m) {
      const detail = receiptDetail(src.ledger, decodeURIComponent(m[1]!));
      return detail ? send(200, 'application/json', JSON.stringify(detail)) : send(404, 'application/json', JSON.stringify({ error: 'no such receipt' }));
    }
    return send(404, 'text/plain; charset=utf-8', 'not found');
  } catch (e) {
    return send(500, 'text/plain; charset=utf-8', `could not read the Ledger: ${(e as Error).message}`);
  }
}
