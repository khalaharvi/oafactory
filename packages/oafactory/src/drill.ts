import type { FactoryConfig } from './config.js';
import { lastHealthy, type Delivery } from './delivery/index.js';
import type { Ledger } from './ledger.js';

const DAY = 86_400_000;

export interface DrillStatus {
  environment: string;
  drill_days: number;
  /** When a rollback last worked in this environment, by a drill or for real. */
  last?: string;
  how?: 'drill' | 'rollback';
  /** True when `last` is within `drill_days`. */
  current: boolean;
}

/**
 * Spec v0.2 section 9: "If an environment's last successful rollback is older
 * than `drill_days`..." A successful rollback is a drill whose result was read
 * back, or a rollback the Watcher asked for and the delivery system accepted (a
 * refusal is recorded as `rollback_refused` and does not count).
 */
export function drillStatus(ledger: Ledger, config: FactoryConfig, repo: string, now: Date): DrillStatus[] {
  const records = ledger.deployments(repo).map((d) => d.record);
  return (config.delivery?.environments ?? []).map((env) => {
    const mine = records.filter((d) => d.environment === env.id);
    const worked = mine.filter((d) => d.event === 'drill' || d.event === 'rollback_requested').sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    const base = { environment: env.id, drill_days: env.rollback.drill_days };
    if (!worked) return { ...base, current: false };
    return { ...base, last: worked.at, how: worked.event === 'drill' ? 'drill' as const : 'rollback' as const, current: now.getTime() - Date.parse(worked.at) < env.rollback.drill_days * DAY };
  });
}

export interface DrillResult { ok: boolean; environment: string; from?: string; to?: string; detail: string }

/**
 * Exercise a rollback on purpose. This really returns the environment to its
 * previous healthy deployment; putting the current one back is the pipeline's
 * job. A person runs it, and the result is recorded either way.
 */
export async function runDrill(deps: { delivery: Delivery; ledger: Ledger; now?: () => Date }, config: FactoryConfig, repo: string, environment: string, by: string): Promise<DrillResult> {
  const { delivery, ledger } = deps;
  const now = () => (deps.now ?? (() => new Date()))();
  if (!by.trim()) throw new Error('a person runs a drill: pass --confirm <your name>');
  const env = config.delivery?.environments.find((e) => e.id === environment);
  if (!env) throw new Error(`the config has no delivery environment "${environment}". Environments: ${(config.delivery?.environments ?? []).map((e) => e.id).join(', ') || 'none'}.`);

  const all = await delivery.listDeployments(environment);
  const live = all.find((d) => d.state === 'ready');
  if (!live) return { ok: false, environment, detail: 'no ready deployment to roll back from; nothing was changed and nothing recorded' };
  const target = lastHealthy(all, live.id);
  if (!target) return { ok: false, environment, from: live.id, detail: 'no earlier ready deployment to return to; nothing was changed and nothing recorded' };

  const record = { repo, environment, deployment: live.id, commit: live.commit, to: target.id, by: by.trim() };
  try {
    await delivery.requestRollback(environment, target.id, `rollback drill by ${by.trim()}`);
  } catch (e) {
    const detail = `the rollback to ${target.id} was refused: ${(e as Error).message}`;
    ledger.writeDrill({ ...record, event: 'drill_failed', note: detail, at: now().toISOString() });
    return { ok: false, environment, from: live.id, to: target.id, detail };
  }
  // A request that was accepted is not yet a rollback that worked: read the state back.
  const after = await delivery.getDeployment(environment, live.id);
  if (after.state !== 'rolled_back') {
    const detail = `the rollback was accepted, but ${live.id} is still "${after.state}" and not "rolled_back"`;
    ledger.writeDrill({ ...record, event: 'drill_failed', note: detail, at: now().toISOString() });
    return { ok: false, environment, from: live.id, to: target.id, detail };
  }
  ledger.writeDrill({ ...record, event: 'drill', at: now().toISOString() });
  return { ok: true, environment, from: live.id, to: target.id, detail: `rolled back from ${live.id} to ${target.id}` };
}
