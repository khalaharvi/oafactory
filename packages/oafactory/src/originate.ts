import { createHash } from 'node:crypto';
import { API_VERSION, CONFIG_PATH, parseFactoryConfig, type FactoryConfig } from './config.js';
import type { Host } from './host/types.js';
import type { AuthorizationRecord, Ledger, OriginationRecord, ReceiptRecord, Stored } from './ledger.js';
import { matchesPattern } from './paths.js';
import { pauseState } from './pause.js';
import { pluginGapIntent, pluginGapTriggers } from './plugin-gaps.js';
import { SOURCE_FACTS_PER_PASS, sourceIntent, type PluginRegistry } from './plugins.js';
import type { ReceiptPredicate } from './receipt.js';
import type { WorkOrder } from './types.js';

export type Source = FactoryConfig['sources'][number];

/** The label on every issue the factory opens. It is not the work label, and the factory never applies that one. */
export const PROPOSAL_LABEL = 'oafactory-proposal';
const WORK_LABEL = 'oafactory';

const DAY = 86_400_000;

// --- Authorization (spec v0.2 section 4) ---

/** A fingerprint of a source's config entry. "An authorization MUST lapse when the source's entry in the config changes." */
export function entryFingerprint(source: Source): string {
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v);
  return createHash('sha256').update(JSON.stringify(sorted(source))).digest('hex').slice(0, 16);
}

const isEverything = (p: string) => p !== '' && [...p].every((c) => c === '*');
const probe = (p: string) => (p.endsWith('/') ? `${p}x` : p.replaceAll('*', 'x'));
const overlaps = (a: string, b: string) => isEverything(a) || isEverything(b) || matchesPattern(a, probe(b)) || matchesPattern(b, probe(a));

/** "A source's `scope` MUST NOT include a path that matches `protected`." Returns the offending scope paths. */
export function protectedInScope(config: FactoryConfig, source: Source): string[] {
  return source.scope.paths.filter((s) => config.protected.some((p) => overlaps(s, p)));
}

export interface SourceStatus {
  id: string;
  on: Source['on'];
  authorized: boolean;
  /** Why it may not raise work, when it may not. */
  reason?: string;
  /** The Ledger record that authorizes it now. */
  record?: Stored<AuthorizationRecord>;
  expires?: string;
  raised_today: number;
  usd_this_week: number;
}

function current(ledger: Ledger, config: FactoryConfig, repo: string, source: Source, now: Date): { record?: Stored<AuthorizationRecord>; reason?: string } {
  const bad = protectedInScope(config, source);
  if (bad.length) return { reason: `its scope includes protected paths (${bad.join(', ')}); a source may not work there` };
  const last = ledger.authorizations(repo).filter((a) => a.record.source === source.id).at(-1);
  if (!last) return { reason: 'no person has authorized it' };
  if (last.record.action === 'revoke') return { reason: `${last.record.by} revoked it` };
  if (last.record.action === 'lapse') return { reason: `its authorization lapsed: ${last.record.reason ?? 'no reason recorded'}` };
  if (last.record.entry !== entryFingerprint(source)) return { reason: 'its config entry changed since it was authorized' };
  if (now.getTime() - Date.parse(last.record.at) >= source.review_days * DAY) return { reason: `its authorization is older than ${source.review_days} days` };
  return { record: last };
}

/** Receipts of runs whose work order this source raised. */
function receiptsOf(ledger: Ledger, repo: string, sourceId: string): Array<Stored<ReceiptRecord>> {
  const ids = new Set(ledger.originations(repo).filter((o) => o.record.source === sourceId && o.record.work_order).map((o) => o.record.work_order));
  return ledger.receipts(repo).filter((r) => r.record.statement.predicate.work_order !== null && ids.has(r.record.statement.predicate.work_order));
}

export function sourceStatus(ledger: Ledger, config: FactoryConfig, repo: string, now: Date): SourceStatus[] {
  return config.sources.map((source) => {
    const c = current(ledger, config, repo, source, now);
    const raised = ledger.originations(repo).filter((o) => o.record.source === source.id && o.record.action === 'raised');
    return {
      id: source.id, on: source.on, authorized: !!c.record, ...(c.reason ? { reason: c.reason } : {}),
      ...(c.record ? { record: c.record, expires: new Date(Date.parse(c.record.record.at) + source.review_days * DAY).toISOString() } : {}),
      raised_today: raised.filter((o) => now.getTime() - Date.parse(o.record.at) < DAY).length,
      usd_this_week: receiptsOf(ledger, repo, source.id).filter((r) => now.getTime() - Date.parse(r.record.statement.predicate.issued_at) < 7 * DAY)
        .reduce((n, r) => n + r.record.statement.predicate.run.cost_usd, 0),
    };
  });
}

function findSource(config: FactoryConfig, id: string): Source {
  const s = config.sources.find((x) => x.id === id);
  if (!s) throw new Error(`the config has no source "${id}". Sources: ${config.sources.map((x) => x.id).join(', ') || 'none'}.`);
  return s;
}

/** A person authorizes a source. "A person authorizes a source once, not each work order." */
export function authorizeSource(ledger: Ledger, config: FactoryConfig, repo: string, id: string, by: string, configCommit: string, at: Date): string {
  const source = findSource(config, id);
  if (!by.trim()) throw new Error('a person must authorize a source: pass --confirm <name>');
  const bad = protectedInScope(config, source);
  // C4.4: a source whose scope includes a protected path is refused.
  if (bad.length) throw new Error(`source "${id}" cannot be authorized: its scope includes protected paths (${bad.join(', ')}). Narrow the scope in ${CONFIG_PATH}; work there needs a person each time.`);
  return ledger.writeAuthorization({ repo, source: id, action: 'authorize', by: by.trim(), config_commit: configCommit, entry: entryFingerprint(source), at: at.toISOString() });
}

export function revokeSource(ledger: Ledger, config: FactoryConfig, repo: string, id: string, by: string, configCommit: string, at: Date, reason?: string): string {
  const source = findSource(config, id);
  if (!by.trim()) throw new Error('a person must revoke a source: pass --confirm <name>');
  return ledger.writeAuthorization({ repo, source: id, action: 'revoke', by: by.trim(), config_commit: configCommit, entry: entryFingerprint(source), ...(reason ? { reason } : {}), at: at.toISOString() });
}

/** What the receipt says about who asked for the change (spec v0.2 section 10). */
export function receiptOrigin(ledger: Ledger, repo: string, wo: WorkOrder | undefined): Pick<ReceiptPredicate, 'origin' | 'authorization'> {
  if (!wo) return {};
  if (!wo.origin) return { origin: { kind: 'person', requested_by: wo.requested_by } };
  // Only an origination the Ledger holds counts: a work order that merely claims a source is not one.
  const raised = ledger.originations(repo).find((o) => o.record.work_order === wo.id && o.record.source === wo.origin!.source && o.record.action === 'raised');
  if (!raised) return { origin: { kind: 'person', requested_by: wo.requested_by } };
  const auth = ledger.authorizations(repo).filter((a) => a.record.source === wo.origin!.source && a.record.action === 'authorize' && a.seq < raised.seq).at(-1);
  return {
    origin: { kind: 'source', source: wo.origin.source, trigger: raised.record.trigger },
    ...(auth ? { authorization: { record: auth.id, by: auth.record.by, at: auth.record.at } } : {}),
  };
}

// --- Triggers ---

/** A fact the Originator read from its source. Every field is checked against a pattern for its kind. */
export interface Trigger {
  on: Source['on'];
  key: string;
  fields: Record<string, string | number>;
  /** For a plugin's source kind: the intent, already built from the plugin's fixed wording and checked fields. */
  intent?: string;
  /** For a plugin's source kind: why the fact is not usable. */
  invalid?: string;
  /** For a plugin's source kind: the one source that read it. */
  only?: string;
  /** Set when the work may not be started by the factory, whatever source covers it. */
  proposeBecause?: string;
  /** True when the proposal is about a protected path, and so is rate-limited. */
  protected?: boolean;
}

const PATTERNS: Record<string, RegExp> = {
  check: /^[A-Za-z0-9][A-Za-z0-9 ._\/()+:-]{0,99}$/,
  commit: /^[0-9a-f]{7,64}$/,
  receipt: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  gap: /^(missing|not_delivered|no_data|rollback_refused)$/,
  kind: /^(delivery|signals|runners|reviewers|sources)$/,
  // Names and ids from the config. They are put in a work order's intent, so they may hold nothing but a name.
  name: /^[A-Za-z0-9][A-Za-z0-9._:@\/-]{0,79}$/,
  environment: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  signal: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
};
/** "Each field MUST be checked against a pattern for its kind." A field that does not match makes the trigger unusable. */
export function validFields(fields: Record<string, string | number>): boolean {
  return Object.entries(fields).every(([k, v]) => (typeof v === 'number' ? Number.isInteger(v) && v >= 0 : PATTERNS[k]?.test(v) === true));
}

/**
 * "The work order's `intent` is fixed wording per trigger kind, with named
 * fields filled from the trigger." Nothing else is ever put in an intent: no
 * log output, no error message, no commit message, no issue text.
 */
export function intentFor(t: Trigger): string {
  const f = t.fields;
  if (t.intent !== undefined) return t.intent;
  switch (t.on) {
    case 'check_failed': return `Fix the failing check "${f.check}"\n\nThe required check "${f.check}" failed on the default branch at commit ${f.commit}. Find the cause by running the project's checks, and fix it. Do not edit, skip or delete an existing test to make the check pass.`;
    case 'check_flaky': return `Make the check "${f.check}" reliable\n\nThe required check "${f.check}" has failed and then passed on rerun ${f.count} times. Find what makes it unreliable and fix that. Do not skip the test or add a retry around it.`;
    case 'revert_followup': return `Redo change #${f.change} so that it passes\n\nChange #${f.change} (receipt ${f.receipt}) was merged and then reverted. Make the change again in a way that does not fail, and add a test that would have caught the failure.`;
    case 'plugin_gap': return pluginGapIntent(f);
    case 'rollback_followup': return `Redo change #${f.change} so that it can be delivered\n\nChange #${f.change} (receipt ${f.receipt}) was merged, delivered and rolled back. Make the change again in a way that stays healthy when delivered, and add a test that would have caught the failure.`;
    // A source kind from a plugin always carries its intent. Anything else is not a trigger the factory knows.
    default: throw new Error(`no wording for the trigger kind "${t.on}"`);
  }
}

async function triggers(host: Host, ledger: Ledger, config: FactoryConfig, plugins?: PluginRegistry): Promise<Trigger[]> {
  const out: Trigger[] = [];
  const branch = await host.defaultBranch();
  const head = (await host.getCommit(branch)).sha;
  // "It MUST read the fact from its source itself": check results come from the host, for the commit the host says is the head.
  const checks = new Map((await host.listChecks(head)).map((c) => [c.name, c]));
  for (const name of config.checks.required) {
    if (checks.get(name)?.conclusion === 'failure') out.push({ on: 'check_failed', key: `check_failed:${name}:${head}`, fields: { check: name, commit: head } });
  }

  const receipts = new Map(ledger.receipts(host.repo).map((r) => [r.record.statement.predicate.id, r.record.statement.predicate]));
  const flaky = new Map<string, number>();
  for (const o of ledger.outcomes(host.repo)) {
    for (const name of o.record.flaky) {
      const n = (flaky.get(name) ?? 0) + 1;
      flaky.set(name, n);
      // "The Watcher recorded the same flaky check 3 times": once at the third, again at the sixth.
      if (n % 3 === 0) out.push({ on: 'check_flaky', key: `check_flaky:${name}:${n}`, fields: { check: name, count: n } });
    }
    const undone = o.record.result === 'reverted' ? 'revert_followup' : o.record.result === 'rolled_back' ? 'rollback_followup' : null;
    if (!undone || o.record.change === null) continue;
    const p = receipts.get(o.record.receipt_id);
    // The Gate never merges Tier 3, so a Tier 3 change that was undone was merged by a person. Redoing it is still
    // "work that needs a protected path", and so a proposal. Below Tier 3, a person's merge is theirs to redo.
    if (o.record.merged_by !== 'factory' && p?.tier.value !== 3) continue;
    const t: Trigger = { on: undone, key: `${undone}:${o.record.receipt_id}`, fields: { change: o.record.change, receipt: o.record.receipt_id } };
    // C4.5: work that needs a protected path produces a proposal, not a work order.
    if (p?.tier.value === 3) { t.proposeBecause = 'the change that was undone touched a protected path, so redoing it needs a person'; t.protected = true; }
    // C4.8: "They MUST NOT raise work for a change that was itself a follow-up: one attempt, then a proposal."
    else if (p?.origin?.kind === 'source' && ['revert_followup', 'rollback_followup'].includes(config.sources.find((s) => s.id === (p.origin as { source: string }).source)?.on ?? '')) {
      t.proposeBecause = 'the change that was undone was itself a follow-up, and a follow-up gets one attempt';
    }
    out.push(t);
  }
  out.push(...pluginGapTriggers(config, ledger, host.repo, plugins));
  return out;
}

// --- The Originator ---

export interface OriginateDeps {
  /** Host with the Originator credential: it reads, and opens issues. */
  host: Host;
  ledger: Ledger;
  now?: () => Date;
  /** What this process loaded. Needed to tell that the config names something nothing provides, and to read a plugin's source kinds. */
  plugins?: PluginRegistry;
  /** The environment a plugin's source kind is given. It holds no role credential. */
  pluginEnv?: NodeJS.ProcessEnv;
  /** How long one source kind may take to answer. */
  sourceTimeoutMs?: number;
}

export interface OriginateEvent {
  source: string | null;
  trigger: string;
  action: 'raised' | 'proposed' | 'skipped' | 'lapsed';
  detail: string;
  work_order?: WorkOrder;
  issue?: number | null;
}

const shortKey = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 10);

/**
 * One pass of the Originator (spec v0.2 sections 4 and 5). Safe to run on a
 * schedule: each fact is acted on once. It never merges, never applies the
 * work label, and never raises work a person has not authorized a source for.
 */
export async function originate(deps: OriginateDeps): Promise<OriginateEvent[]> {
  const { host, ledger } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const text = await host.readFile(CONFIG_PATH, await host.defaultBranch());
  if (text === null) throw new Error(`${CONFIG_PATH} does not exist on the default branch`);
  const config = parseFactoryConfig(text);
  const events: OriginateEvent[] = [];
  if (!config.sources.length) return events;
  // "While ... paused ... the Originator raises nothing." Nor does it propose: nothing is lost, the facts are still there when it resumes.
  const paused = pauseState(ledger, config, host.repo);
  if (paused.paused) return [{ source: null, trigger: 'pause', action: 'skipped', detail: `the factory is paused (${paused.why}); nothing raised` }];
  const head = (await host.getCommit(await host.defaultBranch())).sha;

  // C4.7: "A source MUST stop, and its authorization MUST lapse, when a change it raised is reverted or rolled back."
  const outcomes = new Map(ledger.outcomes(host.repo).map((o) => [o.record.receipt_id, o]));
  for (const source of config.sources) {
    const state = current(ledger, config, host.repo, source, now);
    const auth = state.record;
    if (!auth) {
      // "An authorization MUST lapse when the source's entry in the config changes, and after `review_days`." The lapse
      // is written down when it is seen, so that changing the entry back does not bring the authorization back.
      const last = ledger.authorizations(host.repo).filter((a) => a.record.source === source.id).at(-1);
      if (last?.record.action === 'authorize') {
        ledger.writeAuthorization({ repo: host.repo, source: source.id, action: 'lapse', by: 'factory', config_commit: head, entry: entryFingerprint(source), reason: state.reason!, at: now.toISOString() });
        events.push({ source: source.id, trigger: 'authorization', action: 'lapsed', detail: `source stopped: ${state.reason}. A person must authorize it again.` });
      }
      continue;
    }
    const undone = receiptsOf(ledger, host.repo, source.id).map((r) => outcomes.get(r.record.statement.predicate.id))
      .find((o) => o && (o.record.result === 'reverted' || o.record.result === 'rolled_back') && o.seq > auth.seq);
    if (!undone) continue;
    const reason = `change #${undone.record.change} (receipt ${undone.record.receipt_id}), which it raised, was ${undone.record.result === 'reverted' ? 'reverted' : 'rolled back'}`;
    ledger.writeAuthorization({ repo: host.repo, source: source.id, action: 'lapse', by: 'factory', config_commit: head, entry: entryFingerprint(source), reason, at: now.toISOString() });
    events.push({ source: source.id, trigger: `outcome:${undone.record.receipt_id}`, action: 'lapsed', detail: `source stopped: ${reason}. A person must authorize it again.` });
  }

  const done = new Set(ledger.originations(host.repo).map((o) => `${o.record.source ?? '-'}#${o.record.trigger_key}`));
  const raisedToday = () => ledger.originations(host.repo).filter((o) => o.record.action === 'raised' && now.getTime() - Date.parse(o.record.at) < DAY);

  const all = await triggers(host, ledger, config, deps.plugins);
  // Source kinds a plugin provides. Each is read for one source, with that source's options, and only while a person's
  // authorization for it is current: an unauthorized source does not even ask.
  for (const source of config.sources) {
    if (source.on !== 'plugin') continue;
    const name = source.use!;
    const kind = deps.plugins?.source(name);
    if (!kind) { events.push({ source: source.id, trigger: `plugin:${name}`, action: 'skipped', detail: `source "${source.id}" raises nothing: nothing loaded provides the source kind "${name}". Load a plugin that does with --plugin <package>` }); continue; }
    const auth = current(ledger, config, host.repo, source, now);
    if (!auth.record) { events.push({ source: source.id, trigger: `plugin:${name}`, action: 'skipped', detail: `source "${source.id}" raises nothing: ${auth.reason}` }); continue; }
    let facts: unknown;
    try {
      facts = await Promise.race([
        kind.read({ id: source.id, with: source.with ?? {} }, { env: deps.pluginEnv ?? {}, repo: host.repo, now }),
        new Promise((_r, reject) => setTimeout(() => reject(new Error('it did not answer in time')), deps.sourceTimeoutMs ?? 60_000).unref()),
      ]);
    } catch (e) { events.push({ source: source.id, trigger: `plugin:${name}`, action: 'skipped', detail: `the source kind "${name}" could not be read: ${String((e as Error).message).slice(0, 200)}` }); continue; }
    if (!Array.isArray(facts)) { events.push({ source: source.id, trigger: `plugin:${name}`, action: 'skipped', detail: `the source kind "${name}" did not return a list of facts` }); continue; }
    for (const fact of facts.slice(0, SOURCE_FACTS_PER_PASS) as Array<{ key?: unknown; fields?: unknown }>) {
      const made = typeof fact?.key === 'string' && fact.key ? sourceIntent(kind, fact.fields) : { invalid: 'it has no key' };
      // The key is the plugin's. It is hashed, so it is only ever an identity and never text.
      all.push({ on: 'plugin', key: `plugin:${name}:${source.id}:${shortKey(String(fact?.key))}`, only: source.id, fields: 'intent' in made ? fact.fields as Record<string, string | number> : {}, ...made });
    }
  }

  for (const t of all) {
    const covering = config.sources.filter((s) => s.on === t.on && (t.only === undefined || s.id === t.only));
    const record = (o: Omit<OriginationRecord, 'kind' | 'repo' | 'trigger_key' | 'trigger' | 'at'>) =>
      ledger.writeOrigination({ repo: host.repo, trigger_key: t.key, trigger: t.fields, at: now.toISOString(), ...o });
    const proposeOnce = async (source: string | null, why: string): Promise<void> => {
      if (done.has(`${source ?? '-'}#${t.key}`)) return;
      // A check that stays red fails again at every new commit. That is one thing to tell a person, not one per commit.
      if (t.on === 'check_failed' && ledger.originations(host.repo).some((o) => o.record.action === 'proposed' && o.record.source === source
        && o.record.trigger.check === t.fields.check && now.getTime() - Date.parse(o.record.at) < IN_FLIGHT_DAYS * DAY)) return;
      if (t.protected) {
        const week = ledger.originations(host.repo).filter((o) => o.record.action === 'proposed' && o.record.protected === true && now.getTime() - Date.parse(o.record.at) < 7 * DAY).length;
        // "MUST NOT raise or propose work against its own decision core more than a configured number of times per week."
        if (week >= config.autonomy.self_raised.protected_proposals_per_week) { events.push({ source, trigger: t.key, action: 'skipped', detail: `not proposed: ${week} proposals about protected paths this week already (limit ${config.autonomy.self_raised.protected_proposals_per_week})` }); return; }
      }
      const issue = host.openIssue ? await host.openIssue({ title: `Proposal: ${intentFor(t).split('\n')[0]}`, body: proposalBody(t, why), labels: proposalLabels() }) : null;
      record({ source, action: 'proposed', issue, reason: why, ...(t.protected ? { protected: true } : {}) });
      done.add(`${source ?? '-'}#${t.key}`);
      events.push({ source, trigger: t.key, action: 'proposed', detail: `${why}${issue ? `; opened proposal #${issue}` : '; the host cannot open issues, so it is recorded only'}`, issue });
    };

    // A field that is not what its kind should look like is not a fact the factory acts on.
    if (t.invalid !== undefined) { events.push({ source: t.only ?? null, trigger: t.key.slice(0, 80), action: 'skipped', detail: `a fact from the source "${t.only}" was not used: ${t.invalid}` }); continue; }
    if (t.intent === undefined && !validFields(t.fields)) { events.push({ source: null, trigger: t.key.slice(0, 80), action: 'skipped', detail: 'a field of the trigger did not match the pattern for its kind' }); continue; }
    // "...or when no source covers the trigger."
    // A gap a plugin could fill is always put to a person, whether or not a source may also draft the plugin:
    // which plugins are loaded is theirs to decide, and one that fills the gap may exist already.
    if (t.on === 'plugin_gap') { await proposeOnce(null, PLUGIN_GAP_WHY); if (!covering.length) continue; }
    else if (!covering.length) { await proposeOnce(null, `no source is configured for ${t.on}`); continue; }
    if (t.proposeBecause) { await proposeOnce(covering[0]!.id, t.proposeBecause); continue; }

    for (const source of covering) {
      if (done.has(`${source.id}#${t.key}`)) continue;
      // A check that is still failing a commit later is the same work, not new work: wait for the first attempt to finish.
      if (t.on === 'check_failed' && inFlight(ledger, host.repo, source.id, String(t.fields.check), now)) { events.push({ source: source.id, trigger: t.key, action: 'skipped', detail: `a work order for the check "${t.fields.check}" is already open` }); continue; }                                  // "the same trigger already has a work order"
      const auth = current(ledger, config, host.repo, source, now);
      // C4.1: a source with no current authorization raises nothing.
      if (!auth.record) { events.push({ source: source.id, trigger: t.key, action: 'skipped', detail: `source "${source.id}" raises nothing: ${auth.reason}` }); continue; }
      const status = sourceStatus(ledger, config, host.repo, now).find((s) => s.id === source.id)!;
      // C4.6: a source at its limit raises nothing. Section 5: the factory says so with a proposal.
      const over = status.raised_today >= source.limits.per_day ? `source "${source.id}" has raised ${status.raised_today} work orders today (limit ${source.limits.per_day})`
        : status.usd_this_week >= source.limits.usd_per_week ? `source "${source.id}" has spent $${status.usd_this_week.toFixed(2)} this week (limit $${source.limits.usd_per_week.toFixed(2)})`
        : raisedToday().length >= config.autonomy.self_raised.per_day ? `the factory has raised ${raisedToday().length} work orders today across all sources (limit ${config.autonomy.self_raised.per_day})`
        : null;
      if (over) { await proposeOnce(source.id, over); continue; }

      const wo: WorkOrder = {
        apiVersion: API_VERSION, kind: 'WorkOrder', id: `src-${source.id}-${shortKey(t.key)}`,
        // "`requested_by` is the source's id." Scope and budget are the source's; the trigger cannot change them.
        requested_by: source.id, intent: intentFor(t), scope: { paths: [...source.scope.paths] },
        ...(source.budget ? { budget: { ...source.budget } } : {}),
        origin: { source: source.id, trigger: t.fields },
      };
      record({ source: source.id, action: 'raised', work_order: wo.id });
      done.add(`${source.id}#${t.key}`);
      events.push({ source: source.id, trigger: t.key, action: 'raised', detail: `raised work order ${wo.id}`, work_order: wo });
    }
  }
  return events;
}

/**
 * A work order that was raised and never run leaves no receipt. After this many days it no longer counts as open, so
 * one lost work order cannot stop a source from ever raising work for that check again.
 */
const IN_FLIGHT_DAYS = 7;

function inFlight(ledger: Ledger, repo: string, sourceId: string, check: string, now: Date): boolean {
  const finished = new Set(ledger.receipts(repo).map((r) => r.record.statement.predicate.work_order));
  return ledger.originations(repo).some((o) => o.record.source === sourceId && o.record.action === 'raised' && o.record.trigger.check === check
    && !finished.has(o.record.work_order ?? '') && now.getTime() - Date.parse(o.record.at) < IN_FLIGHT_DAYS * DAY);
}

const PLUGIN_GAP_WHY = 'a person chooses which plugins are loaded, and a plugin that fills this gap may already be in the plugin list (docs/plugins/list.mdx). If a `plugin_gap` source is authorized, the factory also drafts one as an ordinary change; loading it is still a person\'s step';

/** The factory applies its own label, and never the one that turns an issue into work. */
function proposalLabels(): string[] {
  return [PROPOSAL_LABEL].filter((l) => l !== WORK_LABEL);
}

function proposalBody(t: Trigger, why: string): string {
  return [
    intentFor(t),
    '',
    `The factory did not start this work: ${why}.`,
    '',
    'This issue is a proposal. It authorizes nothing. It becomes work only if a maintainer decides so and takes the usual step, such as applying the work label.',
    '',
    `Trigger: \`${t.on}\` ${Object.entries(t.fields).map(([k, v]) => `${k}=\`${v}\``).join(' ')}`,
    '',
    'Opened by the OAFactory Originator.',
  ].join('\n');
}
