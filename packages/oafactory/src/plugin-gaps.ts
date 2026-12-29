import { createHash } from 'node:crypto';
import type { FactoryConfig } from './config.js';
import type { Ledger } from './ledger.js';
import type { Trigger } from './originate.js';
import { RESERVED, type PluginRegistry } from './plugins.js';

/**
 * Gaps a plugin could fill. Each is a fact the factory reads itself: from the
 * config on the default branch, from the plugins this process loaded, or from
 * records the Watcher wrote to the Ledger. None is read from text a person or
 * an agent wrote.
 *
 * A gap never loads anything. It becomes a proposal, and a work order to
 * draft the plugin if a person authorized a `plugin_gap` source. Which
 * plugins are loaded stays a person's choice, made on the command line.
 */

/** Changes in a row that no adapter saw delivered to an environment before the factory says so. */
export const NOT_DELIVERED_IN_A_ROW = 3;
/** Changes in a row for which a signal had no reading for its whole window. */
export const NO_DATA_IN_A_ROW = 2;
/** Rollbacks an environment's adapter refused, with none working in between. */
export const ROLLBACKS_REFUSED = 2;

type Kind = keyof typeof RESERVED;
export const GAP_LABEL: Record<string, string> = { delivery: 'delivery adapter', signals: 'signal kind', runners: 'runner', reviewers: 'reviewer', sources: 'source kind' };

const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 10);

/** The length of the run of `true` at the end of the list, and the index where it starts. */
function trailing<T>(items: T[], is: (x: T) => boolean): { count: number; first: T | undefined } {
  let i = items.length;
  while (i > 0 && is(items[i - 1]!)) i--;
  return { count: items.length - i, first: items[i] };
}

export function pluginGapTriggers(config: FactoryConfig, ledger: Ledger, repo: string, registry?: PluginRegistry): Trigger[] {
  const out: Trigger[] = [];
  const gap = (key: string, fields: Record<string, string | number>) => out.push({ on: 'plugin_gap', key: `plugin_gap:${key}`, fields });

  // 1. The config names something nothing provides. Without the registry the factory cannot know what is loaded, and says nothing.
  if (registry) {
    const seen = new Set<string>();
    const need = (kind: Kind, name: string) => {
      if (RESERVED[kind].includes(name) || registry.ownerOf(kind, name) || seen.has(`${kind}/${name}`)) return;
      seen.add(`${kind}/${name}`);
      gap(`missing:${kind}:${short(name)}`, { gap: 'missing', kind, name });
    };
    need('runners', config.roles.runner.use);
    need('reviewers', config.roles.reviewer.use);
    for (const e of config.delivery?.environments ?? []) {
      need('delivery', e.observe.use);
      for (const s of e.signals) need('signals', s.use);
    }
    for (const s of config.sources) if (s.on === 'plugin') need('sources', s.use!);
  }

  const outcomes = ledger.outcomes(repo);
  const deployments = ledger.deployments(repo);
  for (const env of config.delivery?.environments ?? []) {
    // Outcomes that say anything about this environment, oldest first.
    const mine = outcomes.flatMap((o) => { const e = o.record.environments?.find((x) => x.id === env.id); return e ? [{ receipt: o.record.receipt_id, env: e }] : []; });

    // 2. Merged changes that were never seen delivered: no adapter can see where this repository's work goes.
    const unseen = trailing(mine, (x) => x.env.result === 'not_delivered');
    if (unseen.count >= NOT_DELIVERED_IN_A_ROW) gap(`not_delivered:${env.id}:${short(unseen.first!.receipt)}`, { gap: 'not_delivered', environment: env.id, count: unseen.count });

    // 3. A signal with no reading for its whole window, again and again: the signal kind does not fit the environment.
    for (const s of env.signals) {
      const read = mine.flatMap((x) => { const v = x.env.signals.find((y) => y.id === s.id); return v ? [{ receipt: x.receipt, v }] : []; });
      // The Watcher records a signal that never had data as unhealthy with no value. `deployment_state` has no value and is healthy.
      const silent = trailing(read, (x) => x.v.value === null && x.v.health === 'unhealthy');
      if (silent.count >= NO_DATA_IN_A_ROW) gap(`no_data:${env.id}:${s.id}:${short(silent.first!.receipt)}`, { gap: 'no_data', environment: env.id, signal: s.id, count: silent.count });
    }

    // 4. Rollbacks the adapter refused or failed, with none working in between: the adapter cannot do what the environment needs.
    const rollbacks = deployments.map((d) => d.record).filter((d) => d.environment === env.id && ['rollback_refused', 'rollback_requested', 'rolled_back', 'drill', 'drill_failed'].includes(d.event));
    const refused = trailing(rollbacks, (d) => d.event === 'rollback_refused' || d.event === 'drill_failed');
    if (refused.count >= ROLLBACKS_REFUSED) gap(`rollback_refused:${env.id}:${short(`${refused.first!.deployment}@${refused.first!.at}`)}`, { gap: 'rollback_refused', environment: env.id, count: refused.count });
  }
  return out;
}

const CLOSING = 'Follow docs/plugins/writing-a-plugin.mdx and add tests. Do not load the plugin and do not change the factory config: a person decides which plugins are loaded.';

/** Fixed wording per gap, with named fields filled in. Nothing else is ever put in it. */
export function pluginGapIntent(f: Record<string, string | number>): string {
  switch (f.gap) {
    case 'missing': return `Write a plugin that provides the ${GAP_LABEL[String(f.kind)]} "${f.name}"\n\nThe factory config names the ${GAP_LABEL[String(f.kind)]} "${f.name}", and nothing that is loaded provides it. Write an OAFactory plugin package that does. ${CLOSING}`;
    case 'not_delivered': return `Write a delivery adapter that can see deployments to "${f.environment}"\n\nThe last ${f.count} merged changes were never seen delivered to the environment "${f.environment}". Find how this repository's work reaches that environment, and write an OAFactory plugin with a delivery adapter that lists those deployments with their commits. ${CLOSING}`;
    case 'no_data': return `Write a signal kind that can read "${f.signal}" in "${f.environment}"\n\nThe signal "${f.signal}" of the environment "${f.environment}" had no reading for its whole window for the last ${f.count} changes. Write an OAFactory plugin with a signal kind that can read it. ${CLOSING}`;
    case 'rollback_refused': return `Write a delivery adapter that can roll back "${f.environment}"\n\nThe last ${f.count} rollbacks of the environment "${f.environment}" were refused or failed. Write an OAFactory plugin with a delivery adapter whose rollback works there. ${CLOSING}`;
    default: return 'Write a plugin';
  }
}
