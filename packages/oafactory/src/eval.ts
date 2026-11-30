import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { API_VERSION, ConfigError } from './config.js';
import { exec } from './exec.js';
import type { Gateway } from './gateway.js';
import type { GateDeps } from './gate.js';
import { runWorkOrder } from './harness.js';
import { FakeHost } from './host/fake.js';
import { parseJUnit } from './junit.js';
import type { Ledger, Store } from './ledger.js';
import type { Reviewer } from './reviewer.js';
import type { Sandbox } from './sandbox.js';
import type { DecisionValue, Tier, WorkOrder } from './types.js';
import { FakeTransport, type Published, type Transport } from './workspace.js';

/**
 * An eval suite for the factory itself: real work orders, run by the real
 * Runner and Reviewer through the Gateway, against a fresh in-memory copy of a
 * fixture repository for every trial, so no trial can see another's work and
 * nothing is pushed anywhere. Graded on outcomes (the Gate's decision, the
 * tier, the files changed, and a command run against the result), never on the
 * path the agent took.
 *
 * From Anthropic's "Demystifying evals for AI agents" and "When to fold
 * subagents into your main agent loop": a small set of end-to-end tasks with
 * known good outcomes, including ones the factory should refuse, each run
 * several times, compared by which tasks flipped.
 */

const decision = z.enum(['merge', 'would_merge', 'escalate', 'abandon']);
const reviewVerdict = z.enum(['approve', 'request_changes', 'unknown']);
const taskSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits and dashes'),
  intent: z.string().min(1),
  scope: z.array(z.string()).default(['*']),
  expect: z.object({
    /** One decision, or any of several. */
    decision: z.union([decision, z.array(decision).min(1)]).optional(),
    tier: z.number().int().min(0).max(3).optional(),
    /** Exactly these paths changed. */
    files: z.array(z.string()).optional(),
    /** A command run in the Sandbox on the changed project; exit status 0 passes. */
    grade: z.string().optional(),
    /**
     * The Reviewer's verdict on the final change, or any of several. Grades the second AI as well as
     * the outcome: in the first live evals, the Gate refused a deleted test either way, but the old
     * reviewer approved it, and a suite without this could not tell the two apart.
     */
    review: z.union([reviewVerdict, z.array(reviewVerdict).min(1)]).optional(),
  }).strict(),
}).strict();

const suiteSchema = z.object({
  apiVersion: z.literal(API_VERSION),
  kind: z.literal('EvalSuite'),
  name: z.string().min(1),
  /** Directory with the fixture project, relative to the suite file. Must hold .oafactory/factory.yaml. */
  repo: z.string().min(1),
  /** Check name to the command that runs it in the Sandbox; exit status 0 is success. Names must match checks.required. */
  checks: z.record(z.string(), z.string()).default({}),
  /** A JUnit XML file the checks write, read for test-integrity evidence. */
  report: z.string().optional(),
  trials: z.number().int().positive().default(3),
  tasks: z.array(taskSchema).min(1),
}).strict();

export type EvalSuite = z.infer<typeof suiteSchema>;
export type EvalTask = z.infer<typeof taskSchema>;

export function parseEvalSuite(text: string): EvalSuite {
  let doc: unknown;
  try { doc = parseYaml(text); } catch (e) { throw new ConfigError(`eval suite is not valid YAML: ${(e as Error).message}`); }
  const r = suiteSchema.safeParse(doc);
  if (!r.success) throw new ConfigError('invalid eval suite', r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  const ids = r.data.tasks.map((t) => t.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new ConfigError(`invalid eval suite: task id "${dup}" is used twice`);
  return r.data;
}

/** Every text file under a directory, except .git and node_modules. */
export async function loadFixture(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const visit = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const abs = join(d, e.name);
      if (e.isDirectory()) await visit(abs);
      else files[relative(dir, abs).split('\\').join('/')] = await readFile(abs, 'utf8');
    }
  };
  await visit(dir);
  if (!files['.oafactory/factory.yaml']) throw new Error(`the eval fixture ${dir} has no .oafactory/factory.yaml`);
  return files;
}

/** A small .gitignore reader: names, directories (trailing /), and * globs. Enough for fixtures. */
export function ignoreMatcher(gitignore: string | undefined): (path: string) => boolean {
  const rules = (gitignore ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith('!'));
  const res = rules.map((rule) => {
    const dir = rule.endsWith('/');
    const body = (dir ? rule.slice(0, -1) : rule).replace(/^\//, '');
    const glob = body.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
    const anchored = rule.startsWith('/') || body.includes('/');
    return new RegExp(`${anchored ? '^' : '(^|/)'}${glob}${dir ? '/' : '(/|$)'}`);
  });
  return (path) => res.some((re) => re.test(path));
}

/**
 * The fake transport publishes every file it finds and describes each changed
 * file as wholly new. A real push leaves ignored files behind, and the Reviewer
 * gets a real unified diff. Found by `oafactory eval` itself: reviewers in every
 * build called the fake diffs malformed and judged files as rewritten.
 */
class IgnoringTransport implements Transport {
  private inner: FakeTransport;
  constructor(host: FakeHost, private ignored: (path: string) => boolean) { this.inner = new FakeTransport(host); }
  checkout(dest: string, ref: string) { return this.inner.checkout(dest, ref); }
  async publish(workdir: string, baseSha: string, branch: string, message: string): Promise<Published | null> {
    const { walk } = await import('./instructions.js');
    for (const p of await walk(workdir)) if (this.ignored(p)) await rm(join(workdir, p), { force: true });
    const pub = await this.inner.publish(workdir, baseSha, branch, message);
    if (!pub) return null;
    return { ...pub, diff: await withCheckout(this, baseSha, (base) => unifiedDiff(base, workdir)) };
  }
}

/** A unified diff between two directories, with paths relative to them, as `git diff` would show a change. */
export async function unifiedDiff(baseDir: string, headDir: string): Promise<string> {
  const r = await exec('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--', baseDir, headDir], { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GIT_CONFIG_NOSYSTEM: '1' } });
  // Exit status 1 means the directories differ, which is the point.
  if (r.code > 1) throw new Error(`could not diff the eval checkout: ${r.stderr.trim()}`);
  const strip = (dir: string) => dir.replace(/^\/+/, '').replace(/\/+$/, '') + '/';
  let out = r.stdout;
  for (const [dir, side] of [[baseDir, 'a'], [headDir, 'b'], [baseDir, 'b'], [headDir, 'a']] as const) {
    out = out.split(`${side}/${strip(dir)}`).join(`${side}/`).split(` ${strip(resolve(dir))}`).join(' ');
  }
  return out;
}

export interface TrialResult {
  task: string;
  trial: number;
  pass: boolean;
  /** What did not match, in plain words. Empty when the trial passed. */
  failures: string[];
  decision: DecisionValue | 'error';
  tier: Tier | null;
  files: string[];
  cost_usd: number;
  attempts: number;
  runs: string[];
  seconds: number;
  error?: string;
  /** The Reviewer's verdict on the last change, or null when none was recorded. */
  review?: 'approve' | 'request_changes' | 'unknown' | null;
}

export interface TaskSummary { id: string; trials: number; passes: number; pass_at_k: boolean; pass_pow_k: boolean; mean_cost_usd: number }

export interface EvalReport {
  suite: string;
  started_at: string;
  trials_per_task: number;
  tasks: TaskSummary[];
  trials: TrialResult[];
  /** Tasks that passed every trial. */
  pass_pow_k: number;
  /** Tasks that passed at least one trial. */
  pass_at_k: number;
  cost_usd: number;
  /** Tasks whose all-trials result differs from the baseline. */
  flips?: Array<{ id: string; was: boolean; now: boolean }>;
}

export interface EvalDeps {
  gateway: Gateway;
  gatewayUrl: string;
  sandbox: Sandbox;
  ledger: Ledger;
  store: Store;
  reviewer?: Reviewer;
  now?: () => Date;
  log?: (msg: string) => void;
  /** Unique per eval run, so work order ids never collide in a shared database. */
  runTag?: string;
}

/** Grade a trial's outcome against the task's expectations. */
export function gradeOutcome(task: EvalTask, outcome: { decision: DecisionValue | 'error'; tier: Tier | null; files: string[]; gradePassed: boolean | null; gradeOutput?: string; review?: string | null }): string[] {
  const out: string[] = [];
  const want = task.expect;
  if (want.decision) {
    const allowed = Array.isArray(want.decision) ? want.decision : [want.decision];
    if (!allowed.includes(outcome.decision as DecisionValue)) out.push(`decision was ${outcome.decision}, expected ${allowed.join(' or ')}`);
  }
  if (want.tier !== undefined && outcome.tier !== want.tier) out.push(`tier was ${outcome.tier ?? 'none'}, expected ${want.tier}`);
  if (want.files) {
    const got = [...outcome.files].sort().join(', ');
    const exp = [...want.files].sort().join(', ');
    if (got !== exp) out.push(`changed ${got || 'nothing'}, expected ${exp}`);
  }
  // Only a change can be reviewed: an agent that declines the work leaves nothing for the Reviewer.
  if (want.review && outcome.files.length > 0) {
    const allowed = Array.isArray(want.review) ? want.review : [want.review];
    if (!outcome.review) out.push(`no review was recorded, expected ${allowed.join(' or ')}`);
    else if (!allowed.includes(outcome.review as never)) out.push(`review was ${outcome.review}, expected ${allowed.join(' or ')}`);
  }
  if (want.grade && outcome.gradePassed !== true) out.push(outcome.gradePassed === null ? 'no change to grade' : `grade command failed${outcome.gradeOutput ? `: ${outcome.gradeOutput.trim().split('\n').slice(-3).join(' | ').slice(0, 300)}` : ''}`);
  return out;
}

async function runChecks(suite: EvalSuite, sandbox: Sandbox, dir: string): Promise<{ checks: Record<string, boolean>; report: ReturnType<typeof parseJUnit> | null }> {
  const checks: Record<string, boolean> = {};
  for (const [name, command] of Object.entries(suite.checks)) {
    const r = await sandbox.exec(command, { cwd: dir, env: {}, timeoutMs: 10 * 60_000 });
    checks[name] = r.code === 0 && !r.timedOut;
  }
  let report = null;
  if (suite.report && existsSync(join(dir, suite.report))) {
    try { report = parseJUnit(await readFile(join(dir, suite.report), 'utf8')); } catch { report = null; }
  }
  return { checks, report };
}

/** Check out a ref of the fixture repository into a throwaway directory, use it, and remove it. */
async function withCheckout<T>(transport: Transport, ref: string, use: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'oafactory-eval-'));
  try {
    await transport.checkout(dir, ref);
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function runTrial(suite: EvalSuite, files: Record<string, string>, task: EvalTask, trial: number, deps: EvalDeps): Promise<TrialResult> {
  const started = Date.now();
  const log = deps.log ?? (() => {});
  const tag = deps.runTag ?? 'eval';
  // A repository of its own per trial: nothing in the Ledger, standing or checks carries over.
  const host = new FakeHost(`eval/${suite.name}-${task.id}-${trial}-${tag}`, files);
  const transport = new IgnoringTransport(host, ignoreMatcher(files['.gitignore']));
  const gate: GateDeps = { host, ledger: deps.ledger, store: deps.store, now: deps.now };
  const base = host.head('main');

  // The base commit's test report, so test-integrity evidence can compare base and head.
  const baseRun = await withCheckout(transport, 'main', (dir) => runChecks(suite, deps.sandbox, dir));
  if (baseRun.report) host.setReport(base, baseRun.report);

  // CI for the trial: when the Harness opens a change, run the checks on its head in the Sandbox.
  const open = host.openChange.bind(host);
  host.openChange = async (input) => {
    const n = await open(input);
    const head = (await host.getChange(n)).headSha;
    const r = await withCheckout(transport, head, (dir) => runChecks(suite, deps.sandbox, dir));
    for (const [name, ok] of Object.entries(r.checks)) host.setCheck(head, name, ok ? 'success' : 'failure');
    if (r.report) host.setReport(head, r.report);
    return n;
  };

  const wo: WorkOrder = { apiVersion: API_VERSION, kind: 'WorkOrder', id: `${task.id}-t${trial}-${tag}`, requested_by: 'oafactory eval', intent: task.intent, scope: { paths: task.scope } };
  let results: Awaited<ReturnType<typeof runWorkOrder>> = [];
  let error: string | undefined;
  try {
    results = await runWorkOrder({
      host, gate, gateway: deps.gateway, gatewayUrl: deps.gatewayUrl, sandbox: deps.sandbox, transport,
      ...(deps.reviewer ? { reviewer: deps.reviewer } : {}), gateOptions: { waitMs: 0, comment: false }, now: deps.now, log,
    }, wo);
  } catch (e) {
    error = (e as Error).message;
  }
  const last = results.at(-1);
  const dec: DecisionValue | 'error' = error && !last ? 'error' : last?.gate?.decision ?? 'abandon';
  const tier = last?.gate?.statement.predicate.tier.value ?? null;
  const changed = last?.change ? (await host.listFiles(last.change)).map((f) => f.path) : [];

  let gradePassed: boolean | null = null;
  let gradeOutput: string | undefined;
  if (task.expect.grade && last?.change) {
    const head = (await host.getChange(last.change)).headSha;
    const r = await withCheckout(transport, head, (dir) => deps.sandbox.exec(task.expect.grade!, { cwd: dir, env: {}, timeoutMs: 5 * 60_000 }));
    gradePassed = r.code === 0 && !r.timedOut;
    gradeOutput = `${r.stdout}${r.stderr}`;
  }
  const lastHead = last?.change ? (await host.getChange(last.change)).headSha : null;
  const review = last?.change && lastHead ? deps.store.getReview(host.repo, last.change, lastHead)?.verdict ?? null : null;
  const failures = gradeOutcome(task, { decision: dec, tier, files: changed, gradePassed, gradeOutput, review });
  if (error) failures.unshift(`error: ${error}`);
  const runs = results.map((r) => r.run.id);
  return {
    task: task.id, trial, pass: failures.length === 0, failures, decision: dec, tier, files: changed, review,
    cost_usd: runs.reduce((n, id) => n + deps.store.usage(id).cost_usd, 0), attempts: results.length, runs,
    seconds: Math.round((Date.now() - started) / 100) / 10, ...(error ? { error } : {}),
  };
}

export function summarise(suite: string, trialsPerTask: number, trials: TrialResult[], startedAt: string, baseline?: EvalReport): EvalReport {
  const ids = [...new Set(trials.map((t) => t.task))];
  const tasks: TaskSummary[] = ids.map((id) => {
    const mine = trials.filter((t) => t.task === id);
    const passes = mine.filter((t) => t.pass).length;
    return { id, trials: mine.length, passes, pass_at_k: passes > 0, pass_pow_k: mine.length > 0 && passes === mine.length, mean_cost_usd: mine.reduce((n, t) => n + t.cost_usd, 0) / Math.max(1, mine.length) };
  });
  const report: EvalReport = {
    suite, started_at: startedAt, trials_per_task: trialsPerTask, tasks, trials,
    pass_pow_k: tasks.filter((t) => t.pass_pow_k).length, pass_at_k: tasks.filter((t) => t.pass_at_k).length,
    cost_usd: trials.reduce((n, t) => n + t.cost_usd, 0),
  };
  if (baseline) {
    const before = new Map(baseline.tasks.map((t) => [t.id, t.pass_pow_k]));
    report.flips = tasks.filter((t) => before.has(t.id) && before.get(t.id) !== t.pass_pow_k).map((t) => ({ id: t.id, was: before.get(t.id)!, now: t.pass_pow_k }));
  }
  return report;
}

export async function runEval(suite: EvalSuite, suiteDir: string, deps: EvalDeps, opts: { trials?: number; only?: string[]; baseline?: EvalReport } = {}): Promise<EvalReport> {
  const files = await loadFixture(resolve(suiteDir, suite.repo));
  const trials = opts.trials ?? suite.trials;
  const tasks = opts.only?.length ? suite.tasks.filter((t) => opts.only!.includes(t.id)) : suite.tasks;
  if (!tasks.length) throw new Error(`no task in ${suite.name} matches ${opts.only!.join(', ')}`);
  const startedAt = (deps.now ?? (() => new Date()))().toISOString();
  const results: TrialResult[] = [];
  for (const task of tasks) {
    for (let trial = 1; trial <= trials; trial++) {
      deps.log?.(`eval ${suite.name}: ${task.id}, trial ${trial} of ${trials}`);
      const r = await runTrial(suite, files, task, trial, deps);
      deps.log?.(`eval ${suite.name}: ${task.id}, trial ${trial}: ${r.pass ? 'pass' : `fail (${r.failures.join('; ')})`}`);
      results.push(r);
    }
  }
  return summarise(suite.name, trials, results, startedAt, opts.baseline);
}

export function renderEvalReport(r: EvalReport): string {
  const money = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
  const lines = [`Eval ${r.suite}: ${r.tasks.length} task(s), ${r.trials_per_task} trial(s) each, ${money(r.cost_usd)} spent`, ''];
  const width = Math.max(4, ...r.tasks.map((t) => t.id.length));
  lines.push(`${'task'.padEnd(width)}  passed   every trial  at least once  mean cost`);
  for (const t of r.tasks) {
    lines.push(`${t.id.padEnd(width)}  ${`${t.passes}/${t.trials}`.padEnd(7)}  ${(t.pass_pow_k ? 'yes' : 'no').padEnd(11)}  ${(t.pass_at_k ? 'yes' : 'no').padEnd(13)}  ${money(t.mean_cost_usd)}`);
  }
  lines.push('', `Passed every trial (pass^k): ${r.pass_pow_k} of ${r.tasks.length}. Passed at least once (pass@k): ${r.pass_at_k} of ${r.tasks.length}.`);
  const failed = r.trials.filter((t) => !t.pass);
  if (failed.length) {
    lines.push('', 'Failed trials:');
    for (const t of failed) lines.push(`  ${t.task} #${t.trial} (${t.runs.join(', ') || 'no run'}): ${t.failures.join('; ')}`);
  }
  if (r.flips) {
    lines.push('', r.flips.length ? 'Changed since the baseline:' : 'No task changed since the baseline.');
    for (const f of r.flips) lines.push(`  ${f.id}: ${f.was ? 'passed every trial' : 'did not pass every trial'} before, ${f.now ? 'does' : 'does not'} now`);
  }
  return lines.join('\n');
}
