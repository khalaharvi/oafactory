import { CONFIG_PATH, parseFactoryConfig, type FactoryConfig } from './config.js';
import { lastHealthy, observe, type Delivery, type Environment, type EnvironmentVerdict, type SignalJudges } from './delivery/index.js';
import { gateRevert, type GateDeps } from './gate.js';
import { autoPause } from './pause.js';
import type { Host } from './host/types.js';
import type { Ledger, OutcomeEnvironment, OutcomeRecord, Store } from './ledger.js';
import { applyOutcome } from './standing.js';
import type { Tier } from './types.js';

export interface WatchDeps {
  host: Host;
  ledger: Ledger;
  store: Store;
  now?: () => Date;
  /** When set, the Gate may merge an exact-inverse revert automatically. */
  gate?: GateDeps;
  /** Reads deployments and signals, and requests rollbacks. Required when the config has `delivery`. */
  delivery?: Delivery;
  /** Judges for signal kinds that plugins provide. */
  signals?: SignalJudges;
  /** How long one signal read may take before it counts as no data. */
  signalTimeoutMs?: number;
}

export interface WatchEvent {
  receipt_id: string;
  change: number;
  action: 'pending' | 'watching' | 'rerun' | 'held' | 'reverted' | 'failed' | 'closed' | 'rolled_back' | 'suspect' | 'not_delivered';
  detail?: string;
  demoted?: Tier[];
}

/**
 * One pass of the Watcher (spec section 11). Safe to run on a schedule: every
 * decision it makes is derived from the host and the Ledger, and each receipt
 * gets at most one Outcome.
 */
export async function watch(deps: WatchDeps): Promise<WatchEvent[]> {
  const { host, ledger, store } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const branch = await host.defaultBranch();
  const text = await host.readFile(CONFIG_PATH, branch);
  if (text === null) throw new Error(`${CONFIG_PATH} does not exist on ${branch}`);
  const config: FactoryConfig = parseFactoryConfig(text);
  const events: WatchEvent[] = [];
  const environments = config.delivery?.environments ?? [];
  // Without an adapter every change would look undelivered, or worse, held. Refuse instead.
  if (environments.length && !deps.delivery) {
    throw new Error(`${CONFIG_PATH} configures delivery (${environments.map((e) => `${e.id}: ${e.observe.use}`).join(', ')}), but no Delivery adapter was given. Pass one to watch(), or remove \`delivery\` from the config.`);
  }

  for (const stored of ledger.receipts(host.repo)) {
    const st = stored.record.statement;
    const p = st.predicate;
    const number = p.change.number;
    if (number === null || (p.decision.value !== 'merge' && p.decision.value !== 'would_merge')) continue;
    if (ledger.outcome(p.id)) continue;

    const change = await host.getChange(number);
    const evaluated = st.subject[0]!.digest.gitCommit;
    const base = { receipt_id: p.id, repo: host.repo, change: number, tier: p.tier.value, flaky: [] as string[], at: now.toISOString() };
    const finish = (o: Omit<OutcomeRecord, 'kind' | 'receipt_id' | 'repo' | 'change' | 'tier' | 'at' | 'flaky'> & { flaky?: string[] }, action: WatchEvent['action'], detail?: string) => {
      const outcome: OutcomeRecord = { kind: 'outcome', ...base, ...o, flaky: o.flaky ?? [] };
      ledger.writeOutcome(outcome);
      const demoted = applyOutcome(ledger, config, outcome);
      const run = store.latestRunForChange(host.repo, number);
      if (run && (o.result === 'held' || o.result === 'reverted' || o.result === 'rolled_back')) store.updateRun(run.id, { state: o.result === 'held' ? 'held' : 'reverted' });
      events.push({ receipt_id: p.id, change: number, action, detail, ...(demoted.length ? { demoted } : {}) });
    };

    if (change.state === 'open') { events.push({ receipt_id: p.id, change: number, action: 'pending', detail: 'waiting for a person' }); continue; }
    const wouldMerge = p.decision.value === 'would_merge';
    if (change.state === 'closed') {
      finish({ result: 'closed', merged_by: null, human: wouldMerge ? 'disagree' : null }, 'closed', 'closed without merging');
      continue;
    }

    const mergeSha = change.mergeSha!;
    const merged_by = wouldMerge ? 'person' as const : 'factory' as const;
    // A person merging with no further commits agrees.
    const human = wouldMerge ? (change.headSha === evaluated ? 'agree' as const : 'disagree' as const) : null;
    const common = { merged_by, human, merge_sha: mergeSha };

    // A revert by a person that references the merge commit counts the same as a factory revert.
    const later = await host.commitsAfter(branch, mergeSha);
    const revert = later.find((c) => c.message.includes(mergeSha) || c.message.includes(`Reverts ${host.repo}#${number}`));
    if (revert) { finish({ ...common, result: 'reverted', note: `reverted by ${revert.sha.slice(0, 12)}` }, 'reverted', 'a revert references the merge commit'); continue; }

    const checks = new Map((await host.listChecks(mergeSha)).map((c) => [c.name, c]));
    const flaky: string[] = [];
    let failing: string | undefined;
    let rerun: string | undefined;
    for (const name of config.checks.required) {
      const c = checks.get(name);
      if (!c) continue;
      if (c.conclusion === 'failure') {
        if (c.attempts === 1) { await host.rerunCheck(mergeSha, c); rerun = name; }
        else failing = name;
      } else if (c.conclusion === 'pending' && c.failedBefore) rerun = name;
      else if (c.conclusion === 'success' && c.failedBefore) flaky.push(name);
    }

    if (failing) {
      if (merged_by === 'factory') {
        const n = await host.openRevert(mergeSha, `Revert change #${number}`, `Required check \`${failing}\` failed twice at merge commit ${mergeSha}. Opened by the OAFactory Watcher for receipt \`${p.id}\`.`);
        let detail = `check ${failing} failed twice; opened revert #${n}`;
        if (deps.gate) {
          const r = await gateRevert(deps.gate, n, mergeSha);
          detail += r.merged ? ' and merged it' : ` (not merged automatically: ${r.reason})`;
        }
        finish({ ...common, result: 'reverted', flaky, note: detail }, 'reverted', detail);
      } else {
        finish({ ...common, result: 'failed', flaky, note: `check ${failing} failed twice at the merge commit` }, 'failed', `check ${failing} failed twice at the merge commit`);
      }
      continue;
    }
    if (rerun) { events.push({ receipt_id: p.id, change: number, action: 'rerun', detail: `reran ${rerun} once` }); continue; }

    // --- Delivery (spec v0.2 section 7). Skipped entirely when the config has no `delivery`. ---
    const mergedAt = new Date(change.mergedAt ?? now.toISOString());
    const verdicts: EnvironmentVerdict[] = [];
    for (const environment of environments) {
      const v = await observe({ delivery: deps.delivery!, host, branch, environment, mergeSha, mergedAt, later, now, windowHours: config.watch.window_hours, signals: deps.signals, signalTimeoutMs: deps.signalTimeoutMs });
      verdicts.push(v);
      // "A deployment containing a factory-merged change reaches a final state": one record per deployment.
      if (v.deployment && (v.state === 'ready' || v.state === 'failed' || v.state === 'rolled_back')) {
        ledger.writeDeployment({ repo: host.repo, environment: v.id, deployment: v.deployment, commit: v.commit!, event: v.state, receipt_id: p.id, at: now.toISOString() });
      }
    }
    const judged = verdicts.map(recorded);
    const bad = verdicts.filter((v) => v.result === 'unhealthy');
    if (bad.length) {
      const ctx = { deps, repo: host.repo, receipt: p.id, number, mergeSha, now };
      let undone = 0, alone = 0;
      let several: EnvironmentVerdict | undefined;
      const notes: string[] = [];
      for (const v of bad) {
        const env = environments.find((e) => e.id === v.id)!;
        // The Watcher acts only on changes the factory merged. A person who merged owns what follows.
        const r = v.state === 'rolled_back' ? { undone: true, note: `${v.id}: deployment ${v.deployment} was rolled back` }
          : merged_by === 'factory' ? await undo(ctx, env, v)
          : { undone: false, note: `${v.id}: ${v.reason}` };
        notes.push(r.note);
        if (r.undone) { undone += 1; if (v.commits?.length === 1) alone += 1; else several ??= v; }
      }
      const detail = notes.join('; ');
      if (undone === 0) {
        // Unhealthy and still live. A person merged it, or the Watcher may not roll back here.
        if (merged_by === 'person') { finish({ ...common, result: 'failed', flaky, note: detail, environments: judged }, 'failed', detail); continue; }
        if (hoursSince(mergedAt, now) < config.watch.window_hours) { events.push({ receipt_id: p.id, change: number, action: 'watching', detail: `unhealthy and not rolled back: ${detail}` }); continue; }
        finish({ ...common, result: 'failed', flaky, note: `${detail}; nobody rolled it back within the watch window`, environments: judged }, 'failed', detail);
        continue;
      }
      if (alone > 0) {
        // "When a rolled-back deployment contains exactly one change, that change is `rolled_back`."
        let note = detail;
        if (merged_by === 'factory') {
          // "After a rollback the Watcher MUST open a revert of the merge, as in v0.1."
          const n = await host.openRevert(mergeSha, `Revert change #${number}`, `A deployment containing only this change was rolled back (${detail}). Opened by the OAFactory Watcher for receipt \`${p.id}\`.`);
          note += `; opened revert #${n}`;
          if (deps.gate) {
            const r = await gateRevert(deps.gate, n, mergeSha);
            note += r.merged ? ' and merged it' : ` (not merged automatically: ${r.reason})`;
          }
        }
        finish({ ...common, result: 'rolled_back', flaky, note, environments: judged }, 'rolled_back', note);
      } else {
        // "When it contains several, each is `suspect`." No revert: nobody knows which change to undo.
        const v = several!;
        const issue = await propose(ctx, v, `Deployment ${v.deployment} of ${v.id} was rolled back and held several changes`,
          `Deployment \`${v.deployment}\` of \`${v.id}\` was rolled back. It held ${v.commits ? `${v.commits.length} commits` : 'a number of commits that could not be worked out'}, so the Watcher cannot say which change was at fault and has reverted none of them.\n\nEach factory change in it is recorded as \`suspect\`. Change #${number} (receipt \`${p.id}\`) is one.`);
        const note = `${detail}; the deployment held ${v.commits ? v.commits.length : 'an unknown number of'} commits${issue ? `; opened proposal #${issue}` : ''}`;
        finish({ ...common, result: 'suspect', flaky, note, environments: judged }, 'suspect', note);
      }
      continue;
    }

    const elapsedHours = (now.getTime() - Date.parse(change.mergedAt ?? now.toISOString())) / 3_600_000;
    if (elapsedHours >= config.watch.window_hours && environments.length) {
      // "`unknown` is never healthy." A late deployment still has its own window to run.
      const open = verdicts.filter((v) => v.result === 'unknown');
      if (open.length) { events.push({ receipt_id: p.id, change: number, action: 'watching', detail: `no data yet from ${open.map((v) => v.id).join(', ')}` }); continue; }
      // "`held`: stayed merged for the window, and every environment that received it stayed healthy."
      if (verdicts.some((v) => v.result === 'healthy')) finish({ ...common, result: 'held', flaky, environments: judged }, 'held', `healthy in ${verdicts.filter((v) => v.result === 'healthy').map((v) => v.id).join(', ')}`);
      else finish({ ...common, result: 'not_delivered', flaky, environments: judged, note: 'no environment received it within the watch window' }, 'not_delivered', 'no environment received it within the watch window');
    } else if (elapsedHours >= config.watch.window_hours) {
      finish({ ...common, result: 'held', flaky }, 'held', flaky.length ? `flaky: ${flaky.join(', ')}` : undefined);
    } else {
      const run = store.latestRunForChange(host.repo, number);
      if (run && run.state !== 'watching') store.updateRun(run.id, { state: 'watching' });
      events.push({ receipt_id: p.id, change: number, action: 'watching', detail: `${Math.max(0, config.watch.window_hours - elapsedHours).toFixed(0)}h left` });
    }
  }
  // "Two demotions within one watch window pause the factory." The Watcher itself keeps running while paused.
  autoPause(ledger, config, host.repo, now);
  return events;
}

const hoursSince = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 3_600_000;

function recorded(v: EnvironmentVerdict): OutcomeEnvironment {
  return {
    id: v.id, deployment: v.deployment, ...(v.state ? { state: v.state } : {}), result: v.result, signals: v.signals,
    commits: v.commits ? v.commits.length : null, ...(v.reason ? { reason: v.reason } : {}),
  };
}

interface UndoContext { deps: WatchDeps; repo: string; receipt: string; number: number; mergeSha: string; now: Date }

/**
 * Step 2 of spec v0.2 section 7: "the Watcher MUST request a rollback when
 * `rollback.automatic` is true, and otherwise MUST open a proposal marked urgent."
 */
async function undo(ctx: UndoContext, env: Environment, v: EnvironmentVerdict): Promise<{ undone: boolean; note: string }> {
  const { deps, repo, receipt, now } = ctx;
  const record = { repo, environment: env.id, deployment: v.deployment!, commit: v.commit!, receipt_id: receipt, at: now.toISOString() };
  const urgent = async (why: string) => {
    const issue = await propose(ctx, v, `Urgent: ${env.id} is unhealthy after change #${ctx.number}`,
      `Deployment \`${v.deployment}\` of \`${env.id}\` is unhealthy: ${v.reason}.\n\n${why}\n\nA person needs to roll it back or fix it. Change #${ctx.number}, receipt \`${receipt}\`.`, ['urgent']);
    return { undone: false, note: `${env.id}: ${v.reason}; ${why}${issue ? `; opened urgent proposal #${issue}` : ''}` };
  };
  if (!env.rollback.automatic) return urgent('The config does not let the Watcher roll back this environment.');
  const target = lastHealthy(await deps.delivery!.listDeployments(env.id), v.deployment!);
  if (!target) return urgent('There is no earlier healthy deployment to return to.');
  try {
    await deps.delivery!.requestRollback(env.id, target.id, `${v.reason}; change #${ctx.number}, receipt ${receipt}`);
  } catch (e) {
    deps.ledger.writeDeployment({ ...record, event: 'rollback_refused', to: target.id, note: (e as Error).message });
    return urgent(`The rollback to ${target.id} was refused: ${(e as Error).message}.`);
  }
  deps.ledger.writeDeployment({ ...record, event: 'rollback_requested', to: target.id, note: v.reason });
  return { undone: true, note: `${env.id}: ${v.reason}; rolled back to ${target.id}` };
}

/** Open a proposal as an issue, once per deployment. Falls back to a comment on the change. */
async function propose(ctx: UndoContext, v: EnvironmentVerdict, title: string, body: string, labels: string[] = []): Promise<number | null> {
  const { deps, repo, receipt, now } = ctx;
  const already = deps.ledger.deployments(repo).find((d) => d.record.environment === v.id && d.record.deployment === v.deployment && d.record.event === 'proposal_opened');
  if (already) return already.record.issue ?? null;
  let issue: number | null = null;
  if (deps.host.openIssue) issue = await deps.host.openIssue({ title, body: `${body}\n\nOpened by the OAFactory Watcher.`, labels: ['oafactory-proposal', ...labels] });
  else await deps.host.comment(ctx.number, `**${title}**\n\n${body}`);
  deps.ledger.writeDeployment({ repo, environment: v.id, deployment: v.deployment!, commit: v.commit!, event: 'proposal_opened', issue, receipt_id: receipt, at: now.toISOString() });
  return issue;
}
