import type { Classification } from './classify.js';
import type { FactoryConfig } from './config.js';
import { drillStatus } from './drill.js';
import type { Ledger } from './ledger.js';
import type { Evidence } from './types.js';

/** True when the config has opted in to Tier 2: "a Tier 2 size limit, which a config MUST set before Tier 2 can hold standing." */
export function tier2Configured(config: FactoryConfig): boolean {
  return config.tiers.limits['2'] !== undefined;
}

/**
 * The conditions of spec v0.2 section 8 that are about the change and where it
 * is delivered, apart from the evidence bar and standing, which the decision
 * procedure checks as it does for every tier. Returns what stands in the way;
 * an empty list means none of these does.
 *
 * The config does not say which paths deliver to which environment, so every
 * environment is taken to receive every change: the strictest reading.
 */
export function tier2Blockers(config: FactoryConfig, ledger: Ledger, repo: string, cls: Pick<Classification, 'lines' | 'files'>, evidence: readonly Evidence[], now: Date): string[] {
  const blockers: string[] = [];
  // "at least one holdout check is configured, and `holdout` is met"
  if (config.checks.holdout.length === 0) blockers.push('no holdout check is configured');
  else if (!evidence.some((e) => e.kind === 'holdout' && e.met)) blockers.push('the holdout checks did not pass');

  // "the change did not exceed a Tier 2 size limit"
  const lim = config.tiers.limits['2'];
  if (!lim) blockers.push('the config sets no Tier 2 size limit');
  else {
    if (cls.lines > lim.max_lines) blockers.push(`${cls.lines} lines changed, over the Tier 2 limit of ${lim.max_lines}`);
    if (cls.files > lim.max_files) blockers.push(`${cls.files} files changed, over the Tier 2 limit of ${lim.max_files}`);
  }

  // "every environment the change's paths deliver to has `rollback.automatic` true and a rollback drill within `drill_days`;
  //  those environments have `one_change_per_deployment`"
  const environments = config.delivery?.environments ?? [];
  if (environments.length === 0) blockers.push('no delivery environment is configured, so nothing could undo the change once delivered');
  const drills = new Map(drillStatus(ledger, config, repo, now).map((d) => [d.environment, d]));
  for (const env of environments) {
    if (!env.rollback.automatic) blockers.push(`environment ${env.id} does not allow an automatic rollback`);
    if (!env.one_change_per_deployment) blockers.push(`environment ${env.id} does not deploy one change at a time`);
    const d = drills.get(env.id);
    if (!d?.current) blockers.push(`environment ${env.id} has no rollback that worked in the last ${env.rollback.drill_days} days${d?.last ? ` (last: ${d.last.slice(0, 10)})` : ''}`);
  }
  return blockers;
}
