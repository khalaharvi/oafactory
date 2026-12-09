import type { FactoryConfig } from '../config.js';
import type { CommitInfo, Host } from '../host/types.js';

export type DeploymentState = 'building' | 'ready' | 'failed' | 'rolled_back';

/** One delivery of a commit to an environment. For a `package` environment, a published version. */
export interface Deployment {
  id: string;
  environment: string;
  commit: string;
  state: DeploymentState;
  /** The commit of the deployment this one replaced, when the delivery system records it. */
  replaced: string | null;
  created_at: string;
}

/** A signal's value over its window. `null` means the source had no data. */
export interface SignalReading { value: number | null; source: string }

export type Environment = NonNullable<FactoryConfig['delivery']>['environments'][number];
export type Signal = Environment['signals'][number];

/**
 * The four verbs of spec v0.2 section 6. One implementation per delivery
 * system. The factory does not deploy: it reads the deployments the
 * repository's own pipeline makes, and it may ask for a rollback.
 */
export interface Delivery {
  /** Deployments of an environment, newest first. */
  listDeployments(environment: string): Promise<Deployment[]>;
  getDeployment(environment: string, id: string): Promise<Deployment>;
  readSignal(environment: string, signal: Signal, deployment: Deployment): Promise<SignalReading>;
  /** Return the environment to a named earlier deployment. */
  requestRollback(environment: string, to: string, reason: string): Promise<void>;
}

export type Health = 'healthy' | 'unhealthy' | 'unknown';
/** How to judge signal kinds the factory does not define, by name. */
export type SignalJudges = Record<string, { judge(signal: Signal, reading: SignalReading): Health }>;

export interface SignalVerdict { id: string; value: number | null; health: Health; source: string }

/**
 * Judge one reading against the threshold in the base-branch config.
 * "A signal with no data is `unknown`. `unknown` is never healthy."
 */
export function judgeSignal(signal: Signal, reading: SignalReading, kinds: SignalJudges = {}): Health {
  if (reading.value === null || Number.isNaN(reading.value)) return 'unknown';
  const kind = kinds[signal.use];
  if (kind) {
    // A plugin's answer is used only if it is one of the three. Anything else is no answer.
    let health: unknown;
    try { health = kind.judge(signal, reading); } catch { return 'unknown'; }
    return health === 'healthy' || health === 'unhealthy' ? health : 'unknown';
  }
  if (signal.use === 'http') return reading.value === signal.expect_status ? 'healthy' : 'unhealthy';
  if (signal.use === 'error_rate') return reading.value <= signal.max! ? 'healthy' : 'unhealthy';
  return 'unknown';
}

export interface EnvironmentVerdict {
  id: string;
  /** The first deployment that contained the merge, or null when none appeared in the watch window. */
  deployment: string | null;
  commit?: string;
  state?: DeploymentState;
  /**
   * `pending`: a deployment exists and is still building.
   * `not_delivered`: no deployment containing the merge has appeared.
   */
  result: Health | 'pending' | 'not_delivered';
  signals: SignalVerdict[];
  /**
   * Commits on the default branch that this deployment added over the one it
   * replaced. Null when that cannot be worked out, which is treated as "several".
   */
  commits: string[] | null;
  reason?: string;
}

export interface ObserveInput {
  delivery: Delivery;
  host: Host;
  branch: string;
  environment: Environment;
  mergeSha: string;
  mergedAt: Date;
  /** Commits on the default branch after the merge, oldest first. */
  later: CommitInfo[];
  now: Date;
  windowHours: number;
  /** Judges for signal kinds that plugins provide. A kind with no judge is never healthy. */
  signals?: SignalJudges;
  /** How long one signal read may take before it counts as no data. Default one minute. */
  signalTimeoutMs?: number;
}

/** Steps 1 to 3 of spec v0.2 section 7, for one change and one environment. It changes nothing. */
export async function observe(i: ObserveInput): Promise<EnvironmentVerdict> {
  const { delivery, environment: env } = i;
  const all = await delivery.listDeployments(env.id);
  const containing = new Set([i.mergeSha, ...i.later.map((c) => c.sha)]);
  const deadline = i.mergedAt.getTime() + i.windowHours * 3_600_000;
  // "Find the first deployment whose commit contains the merge. If none appears within the window, record `not_delivered`."
  const first = all.filter((d) => containing.has(d.commit) && Date.parse(d.created_at) <= deadline).at(-1);
  if (!first) return { id: env.id, deployment: null, result: 'not_delivered', signals: [], commits: null };

  const base = { id: env.id, deployment: first.id, commit: first.commit, state: first.state };
  const commits = await commitsIn(i.host, i.branch, first, all);
  if (first.state === 'building') return { ...base, result: 'pending', signals: [], commits };
  if (first.state !== 'ready') {
    return { ...base, result: 'unhealthy', signals: [], commits, reason: first.state === 'failed' ? 'the deployment failed' : 'the deployment was rolled back' };
  }

  const age = i.now.getTime() - Date.parse(first.created_at);
  const signals: SignalVerdict[] = [];
  let reason: string | undefined;
  for (const s of env.signals) {
    if (s.use === 'deployment_state') { signals.push({ id: s.id, value: null, health: 'healthy', source: `deployment ${first.id} is ready` }); continue; }
    let reading: SignalReading;
    // A source that cannot be read has no data. It is not a reason to call the change healthy.
    try { reading = await within(delivery.readSignal(env.id, s, first), i.signalTimeoutMs ?? 60_000); } catch (e) { reading = { value: null, source: `could not be read: ${(e as Error).message}` }; }
    let health = judgeSignal(s, reading, i.signals);
    const windowMs = (s.window_minutes ?? i.windowHours * 60) * 60_000;
    // "If it is still `unknown` at the end of its window, treat it as unhealthy."
    if (health === 'unknown' && age >= windowMs) { health = 'unhealthy'; reason ??= `signal ${s.id} had no data for its whole window`; }
    else if (health === 'unhealthy') reason ??= `signal ${s.id} read ${reading.value}`;
    signals.push({ id: s.id, value: reading.value, health, source: reading.source });
  }
  const result: Health = signals.some((s) => s.health === 'unhealthy') ? 'unhealthy' : signals.some((s) => s.health === 'unknown') ? 'unknown' : 'healthy';
  return { ...base, result, signals, commits, ...(reason ? { reason } : {}) };
}

/** A source that never answers must not stall the Watcher: after `ms` the read fails, which is no data. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** The commits a deployment added over the one it replaced, read from the default branch. */
async function commitsIn(host: Host, branch: string, d: Deployment, all: Deployment[]): Promise<string[] | null> {
  const older = all.slice(all.findIndex((x) => x.id === d.id) + 1);
  const replaced = d.replaced ?? older[0]?.commit ?? null;
  if (!replaced || replaced === d.commit) return null;
  let after: CommitInfo[];
  try { after = await host.commitsAfter(branch, replaced); } catch { return null; }
  const end = after.findIndex((c) => c.sha === d.commit);
  return end < 0 ? null : after.slice(0, end + 1).map((c) => c.sha);
}

/** The newest earlier deployment that is `ready`: where a rollback returns the environment to. */
export function lastHealthy(all: Deployment[], bad: string): Deployment | undefined {
  const at = all.findIndex((d) => d.id === bad);
  return all.slice(at + 1).find((d) => d.state === 'ready');
}
