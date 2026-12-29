import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { explainReceipt } from './explain.js';
import type { DatabaseSync } from 'node:sqlite';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EvalReport } from './eval.js';
import { Store, type Ledger, type ReviewRow, type RunRow, type Usage } from './ledger.js';
import { TranscriptStore, renderTranscript, type TranscriptRow } from './transcripts.js';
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

export interface ActiveRun { id: string; repo: string; state: string; change: number | null; attempt: number; started_at: string | null; budget_usd: number; cost_usd: number; runner_model: string }

export interface RepoSummary {
  repo: string;
  standing: Tier[];
  history: Array<{ tier: Tier; standing: boolean; reason: string; confirmed_by: string | null; at: string }>;
  scoreboard: Scoreboard;
  watching: number;
  control: RepoControl;
}

/**
 * The records of spec v0.2 that are not about one change: pauses, source
 * authorizations, work the factory raised itself, and rollback drills. The
 * dashboard has the Ledger and not the config, so it shows the last record of
 * each and does not work out what only the config can say: a pause set in the
 * config, an authorization that has since expired or whose entry changed, or
 * a drill that is too old.
 */
export interface RepoControl {
  /** The pause in the Ledger, when the last pause record is a pause. */
  paused: { by: string; reason: string; at: string } | null;
  /** The last authorization record for each source. */
  sources: Array<{ source: string; action: 'authorize' | 'revoke' | 'lapse'; by: string; reason: string | null; at: string; raised: number; proposed: number }>;
  /** Work the factory raised or proposed itself, newest first, the last 10. */
  originations: Array<{ source: string | null; action: 'raised' | 'proposed'; work_order: string | null; issue: number | null; reason: string | null; at: string }>;
  /** The last rollback drill, or rollback the Watcher asked for, in each environment. */
  drills: Array<{ environment: string; event: 'drill' | 'drill_failed' | 'rollback_requested' | 'rollback_refused'; by: string | null; at: string }>;
}

export function repoControl(ledger: Ledger, repo: string): RepoControl {
  const lastPause = ledger.pauses(repo).at(-1)?.record;
  const originations = ledger.originations(repo).map((o) => o.record);
  const sources = new Map<string, RepoControl['sources'][number]>();
  for (const { record: a } of ledger.authorizations(repo)) {
    sources.set(a.source, { source: a.source, action: a.action, by: a.by, reason: a.reason ?? null, at: a.at,
      raised: originations.filter((o) => o.source === a.source && o.action === 'raised').length,
      proposed: originations.filter((o) => o.source === a.source && o.action === 'proposed').length });
  }
  const drills = new Map<string, RepoControl['drills'][number]>();
  for (const { record: d } of ledger.deployments(repo)) {
    if (d.event === 'drill' || d.event === 'drill_failed' || d.event === 'rollback_requested' || d.event === 'rollback_refused') drills.set(d.environment, { environment: d.environment, event: d.event, by: d.by ?? null, at: d.at });
  }
  return {
    paused: lastPause?.action === 'pause' ? { by: lastPause.by, reason: lastPause.reason, at: lastPause.at } : null,
    sources: [...sources.values()].sort((a, b) => a.source.localeCompare(b.source)),
    originations: originations.slice(-10).reverse().map((o) => ({ source: o.source, action: o.action, work_order: o.work_order ?? null, issue: o.issue ?? null, reason: o.reason ?? null, at: o.at })),
    drills: [...drills.values()].sort((a, b) => a.environment.localeCompare(b.environment)),
  };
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
  /** The review recorded for a change's head commit, if any. */
  review?: (repo: string, change: number, headSha: string) => ReviewRow | undefined;
  /** Every model exchange of a run, as the Gateway recorded it. */
  transcript?: (runId: string) => TranscriptRow[];
  /** Where `oafactory eval` writes its results. */
  evalsDir?: string;
  now?: () => Date;
}

const ACTIVE = new Set(['queued', 'running', 'gated']);

/** Runs from the operational store in the same database file. Read-only. */
export function sourceFromDb(ledger: Ledger, db: DatabaseSync, opts: { evalsDir?: string } = {}): DashboardSource {
  const store = new Store(db);
  const transcripts = new TranscriptStore(db);
  return {
    ledger,
    runs: () => (db.prepare('SELECT body FROM runs').all() as Array<{ body: string }>).map((r) => JSON.parse(r.body) as RunRow),
    usage: (id) => store.usage(id),
    review: (repo, change, head) => store.getReview(repo, change, head),
    transcript: (id) => transcripts.rows(id),
    evalsDir: opts.evalsDir,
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

  // A repository can have a pause, an authorization or a proposal before it has a receipt.
  const repoNames = [...new Set([...receipts.map((r) => r.repo), ...ledger.standings().map((s) => s.repo), ...ledger.pauses().map((p) => p.repo),
    ...ledger.authorizations().map((a) => a.repo), ...ledger.originations().map((o) => o.repo)])].sort();
  const repos: RepoSummary[] = repoNames.map((repo) => ({
    repo,
    standing: ([0, 1, 2] as Tier[]).filter((t) => hasStanding(ledger, repo, t)),
    history: ledger.standings(repo).map(({ record: s }) => ({ tier: s.tier, standing: s.standing, reason: s.reason, confirmed_by: s.confirmed_by ?? null, at: s.at })),
    scoreboard: scoreboard(ledger, repo),
    // Merged or would-merge changes with no outcome yet: what `oafactory watch` still has to settle.
    watching: receipts.filter((r) => r.repo === repo && !r.outcome && (r.decision === 'merge' || r.decision === 'would_merge')).length,
    control: repoControl(ledger, repo),
  }));

  const active: ActiveRun[] = src.runs().filter((r) => ACTIVE.has(r.state)).map((r) => ({
    id: r.id, repo: r.repo, state: r.state, change: r.change, attempt: r.attempt, started_at: r.started_at,
    budget_usd: r.budget_usd, cost_usd: src.usage(r.id).cost_usd, runner_model: r.runner_model,
  })).sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''));

  return {
    generated_at: (src.now ?? (() => new Date()))().toISOString(),
    totals: { ...scoreboard(ledger), cost_usd: receipts.reduce((n, r) => n + r.cost_usd, 0) },
    repos, active, receipts,
  };
}

/** The receipt in plain words, plus the raw statement, for the detail panel. */
export interface ReceiptDetail {
  id: string;
  text: string;
  statement: unknown;
  signed: boolean;
  runner: string;
  runner_model: string;
  reviewer_model: string;
  /** The review recorded for the head commit the receipt is about, if any. */
  review: { verdict: string; comments: string[]; reviewer_model: string } | null;
  /** How many model exchanges the Gateway recorded for this run. */
  exchanges: number;
}

export function receiptDetail(ledger: Ledger, id: string, src?: Pick<DashboardSource, 'review' | 'transcript'>): ReceiptDetail | null {
  const rec = ledger.receipt(id);
  if (!rec) return null;
  const st = rec.record.statement;
  const p = st.predicate;
  const head = st.subject[0]?.digest.gitCommit;
  const r = p.change.number !== null && head && src?.review ? src.review(p.change.repo, p.change.number, head) : undefined;
  return {
    id, text: explainReceipt(st, ledger.outcome(id)?.record), statement: st, signed: !!rec.record.signed,
    runner: p.run.runner, runner_model: p.run.runner_model, reviewer_model: p.run.reviewer_model,
    review: r ? { verdict: r.verdict, comments: r.comments, reviewer_model: r.reviewer_model } : null,
    exchanges: src?.transcript ? src.transcript(id).length : 0,
  };
}

/** The run's conversation as text, for the transcript panel. */
export function transcriptText(src: DashboardSource, runId: string): { id: string; exchanges: number; text: string } {
  const rows = src.transcript ? src.transcript(runId) : [];
  return { id: runId, exchanges: rows.length, text: renderTranscript(rows, { width: 4000 }) };
}

export interface EvalRunSummary {
  file: string;
  suite: string;
  started_at: string;
  trials_per_task: number;
  tasks: EvalReport['tasks'];
  pass_pow_k: number;
  pass_at_k: number;
  cost_usd: number;
  flips: EvalReport['flips'] | null;
  failed: Array<{ task: string; trial: number; failures: string[]; runs: string[] }>;
}

/** Results files written by `oafactory eval`, newest first. Files that are not eval results are skipped. */
export async function evalRuns(dir: string | undefined): Promise<EvalRunSummary[]> {
  if (!dir) return [];
  let names: string[];
  try { names = (await readdir(dir)).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out: EvalRunSummary[] = [];
  for (const file of names) {
    try {
      const r = JSON.parse(await readFile(join(dir, file), 'utf8')) as EvalReport;
      if (!Array.isArray(r.tasks) || !Array.isArray(r.trials) || typeof r.suite !== 'string') continue;
      out.push({
        file, suite: r.suite, started_at: r.started_at, trials_per_task: r.trials_per_task, tasks: r.tasks,
        pass_pow_k: r.pass_pow_k, pass_at_k: r.pass_at_k, cost_usd: r.cost_usd, flips: r.flips ?? null,
        failed: r.trials.filter((t) => !t.pass).map((t) => ({ task: t.task, trial: t.trial, failures: t.failures, runs: t.runs })),
      });
    } catch { /* not an eval result */ }
  }
  return out.sort((a, b) => b.started_at.localeCompare(a.started_at));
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
    if (path === '/api/evals') {
      evalRuns(src.evalsDir).then((runs) => send(200, 'application/json', JSON.stringify(runs)), (e: Error) => send(500, 'text/plain; charset=utf-8', `could not read the eval results: ${e.message}`));
      return;
    }
    const t = /^\/api\/transcripts\/([^/]+)$/.exec(path);
    if (t) return send(200, 'application/json', JSON.stringify(transcriptText(src, decodeURIComponent(t[1]!))));
    const m = /^\/api\/receipts\/([^/]+)$/.exec(path);
    if (m) {
      const detail = receiptDetail(src.ledger, decodeURIComponent(m[1]!), src);
      return detail ? send(200, 'application/json', JSON.stringify(detail)) : send(404, 'application/json', JSON.stringify({ error: 'no such receipt' }));
    }
    return send(404, 'text/plain; charset=utf-8', 'not found');
  } catch (e) {
    return send(500, 'text/plain; charset=utf-8', `could not read the Ledger: ${(e as Error).message}`);
  }
}
