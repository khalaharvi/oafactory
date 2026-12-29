import type { AuthorizationRecord, DeploymentRecord, Ledger, OriginationRecord, OutcomeRecord, PauseRecord, StandingRecord } from './ledger.js';
import type { ReceiptPredicate } from './receipt.js';

/** One change and its control record (spec v0.2 section 11). Every field comes from the Ledger. */
export interface ControlRecord {
  receipt: string;
  issued_at: string;
  /** What was changed. */
  change: number | null;
  commit: string;
  work_order: string | null;
  /** Who asked for it, and under what authority. `null` when no work order is on record. */
  origin: ReceiptPredicate['origin'] | null;
  authorization: ReceiptPredicate['authorization'] | null;
  /** Who or what wrote it. */
  author: { runner: string; model: string };
  /** Was it tested, and by what. */
  evidence: Array<{ kind: string; met: boolean; source: string }>;
  /** Who or what approved it. */
  tier: number;
  decision: { value: string; mode: string; reason: string };
  reviewer: { reviewer: string; model: string; /** The `review` evidence was met, which needs a Reviewer from another model family. */ independent: boolean };
  /** What could not be established. */
  unverified: string[];
  /** Which changes a person looked at. */
  person: { decided: boolean; audit: boolean; agreed: 'agree' | 'disagree' | null; merged_by: 'factory' | 'person' | null };
  /** Was it delivered, and did it work. `null` while it is still being watched, or was never merged. */
  outcome: { result: string; at: string; note?: string; environments: Array<{ id: string; deployment: string | null; result: string }> } | null;
  /** What happened when it did not: rollbacks, refusals and proposals recorded against this change. */
  deployments: Array<{ environment: string; deployment: string; event: string; at: string }>;
}

export interface ChangeControlReport {
  repo: string;
  period: { from: string; to: string };
  generated_at: string;
  /** Every change in the period, including abandoned and escalated ones, so that a sample can be drawn. */
  population: number;
  counts: { by_decision: Record<string, number>; by_origin: Record<string, number>; by_outcome: Record<string, number>; person_decided: number; factory_merged: number; audited: number };
  changes: ControlRecord[];
  /** Records in the period that are not about one change. */
  events: {
    standing: Array<Pick<StandingRecord, 'tier' | 'standing' | 'reason' | 'confirmed_by' | 'at'>>;
    authorizations: Array<Pick<AuthorizationRecord, 'source' | 'action' | 'by' | 'config_commit' | 'reason' | 'at'> & { record: string }>;
    pauses: Array<Pick<PauseRecord, 'action' | 'by' | 'reason' | 'at'>>;
    drills: Array<Pick<DeploymentRecord, 'environment' | 'deployment' | 'event' | 'by' | 'to' | 'note' | 'at'>>;
    /** Work the factory raised or proposed itself, whether or not it was ever run. */
    originations: Array<Pick<OriginationRecord, 'source' | 'action' | 'trigger_key' | 'work_order' | 'issue' | 'reason' | 'at'>>;
    /** Outcomes written in the period for changes whose receipt is before it, so that a later revert is not lost between two reports. */
    earlier_changes: Array<{ receipt: string; change: number | null; result: string; merged_by: string | null; at: string }>;
  };
  /** Stated once, as the spec does. Not a claim that any control is met. */
  separation_of_duties: string[];
}

export const SEPARATION_OF_DUTIES = [
  'The author is the Runner. The approver is the Gate, a fixed procedure that uses no model, supported by a Reviewer from a different model family that never sees the Runner\'s transcript.',
  'The Worker cannot influence its tier, its evidence, or the config that judges it.',
  'No role holds another role\'s credential.',
  'A person who authorizes a source does not thereby approve any change it raises.',
];

const count = (keys: string[]) => keys.reduce<Record<string, number>>((m, k) => ({ ...m, [k]: (m[k] ?? 0) + 1 }), {});

/**
 * "For any period, the factory MUST be able to produce, from the Ledger alone,
 * a report listing every change with its control record." The period is by
 * the receipt's time: `from` inclusive, `to` exclusive.
 */
export function changeControlReport(ledger: Ledger, repo: string, period: { from: Date; to: Date }, now: Date = new Date()): ChangeControlReport {
  const inPeriod = (at: string) => Date.parse(at) >= period.from.getTime() && Date.parse(at) < period.to.getTime();
  const outcomes = new Map<string, OutcomeRecord>(ledger.outcomes(repo).map((o) => [o.record.receipt_id, o.record]));
  const deployments = ledger.deployments(repo).map((d) => d.record);

  const changes: ControlRecord[] = ledger.receipts(repo).filter((r) => inPeriod(r.record.statement.predicate.issued_at)).map((r) => {
    const st = r.record.statement;
    const p = st.predicate;
    const o = outcomes.get(p.id);
    return {
      receipt: p.id, issued_at: p.issued_at, change: p.change.number, commit: st.subject[0]?.digest.gitCommit ?? '', work_order: p.work_order,
      origin: p.origin ?? null, authorization: p.authorization ?? null,
      author: { runner: p.run.runner, model: p.run.runner_model },
      evidence: p.evidence.map((e) => ({ kind: e.kind, met: e.met, source: e.source })),
      tier: p.tier.value,
      decision: { value: p.decision.value, mode: p.decision.mode, reason: p.decision.reason },
      reviewer: { reviewer: p.run.reviewer, model: p.run.reviewer_model, independent: p.evidence.some((e) => e.kind === 'review' && e.met) },
      unverified: p.unverified,
      // Everything the Gate did not merge itself was left to a person.
      person: { decided: p.decision.value === 'escalate' || p.decision.value === 'would_merge', audit: p.run.audit, agreed: o?.human ?? null, merged_by: o?.merged_by ?? (p.decision.value === 'merge' ? 'factory' : null) },
      outcome: o ? { result: o.result, at: o.at, ...(o.note ? { note: o.note } : {}), environments: (o.environments ?? []).map((e) => ({ id: e.id, deployment: e.deployment, result: e.result })) } : null,
      deployments: deployments.filter((d) => d.receipt_id === p.id).map((d) => ({ environment: d.environment, deployment: d.deployment, event: d.event, at: d.at })),
    };
  });

  const listed = new Set(changes.map((c) => c.receipt));
  return {
    repo, period: { from: period.from.toISOString(), to: period.to.toISOString() }, generated_at: now.toISOString(),
    population: changes.length,
    counts: {
      by_decision: count(changes.map((c) => c.decision.value)),
      by_origin: count(changes.map((c) => (c.origin ? (c.origin.kind === 'source' ? `source:${c.origin.source}` : 'person') : 'none on record'))),
      by_outcome: count(changes.map((c) => c.outcome?.result ?? 'no outcome yet')),
      person_decided: changes.filter((c) => c.person.decided).length,
      factory_merged: changes.filter((c) => c.decision.value === 'merge').length,
      audited: changes.filter((c) => c.person.audit).length,
    },
    changes,
    events: {
      standing: ledger.standings(repo).filter((s) => inPeriod(s.record.at)).map(({ record: s }) => ({ tier: s.tier, standing: s.standing, reason: s.reason, ...(s.confirmed_by ? { confirmed_by: s.confirmed_by } : {}), at: s.at })),
      authorizations: ledger.authorizations(repo).filter((a) => inPeriod(a.record.at)).map(({ id, record: a }) => ({ record: id, source: a.source, action: a.action, by: a.by, config_commit: a.config_commit, ...(a.reason ? { reason: a.reason } : {}), at: a.at })),
      pauses: ledger.pauses(repo).filter((x) => inPeriod(x.record.at)).map(({ record: x }) => ({ action: x.action, by: x.by, reason: x.reason, at: x.at })),
      drills: deployments.filter((d) => (d.event === 'drill' || d.event === 'drill_failed') && inPeriod(d.at)).map((d) => ({ environment: d.environment, deployment: d.deployment, event: d.event, by: d.by, to: d.to, ...(d.note ? { note: d.note } : {}), at: d.at })),
      originations: ledger.originations(repo).filter((o) => inPeriod(o.record.at)).map(({ record: o }) => ({ source: o.source, action: o.action, trigger_key: o.trigger_key, ...(o.work_order ? { work_order: o.work_order } : {}), ...(o.issue != null ? { issue: o.issue } : {}), ...(o.reason ? { reason: o.reason } : {}), at: o.at })),
      earlier_changes: ledger.outcomes(repo).filter((o) => inPeriod(o.record.at) && !listed.has(o.record.receipt_id)).map(({ record: o }) => ({ receipt: o.receipt_id, change: o.change, result: o.result, merged_by: o.merged_by ?? null, at: o.at })),
    },
    separation_of_duties: SEPARATION_OF_DUTIES,
  };
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // A leading =, +, - or @ would be run as a formula by a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** One row per change, for drawing a sample in a spreadsheet. */
export function reportCsv(report: ChangeControlReport): string {
  const head = ['receipt', 'issued_at', 'change', 'commit', 'origin', 'authorized_by', 'authorization_record', 'runner', 'runner_model', 'reviewer_model', 'reviewer_independent', 'tier',
    'evidence_met', 'evidence_not_met', 'decision', 'decision_reason', 'person_decided', 'audit', 'person_agreed', 'merged_by', 'outcome', 'unverified'];
  const rows = report.changes.map((c) => [
    c.receipt, c.issued_at, c.change, c.commit, c.origin ? (c.origin.kind === 'source' ? `source:${c.origin.source}` : `person:${c.origin.requested_by}`) : '',
    c.authorization?.by, c.authorization?.record, c.author.runner, c.author.model, c.reviewer.model, c.reviewer.independent, c.tier,
    c.evidence.filter((e) => e.met).map((e) => e.kind).join(' '), c.evidence.filter((e) => !e.met).map((e) => e.kind).join(' '),
    c.decision.value, c.decision.reason, c.person.decided, c.person.audit, c.person.agreed, c.person.merged_by, c.outcome?.result, c.unverified.join(' | '),
  ]);
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

export function renderReport(r: ChangeControlReport): string {
  const list = (m: Record<string, number>) => Object.entries(m).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
  const lines = [
    `Change-control report for ${r.repo}`,
    `Period: ${r.period.from.slice(0, 10)} up to ${r.period.to.slice(0, 10)}. Built from the Ledger alone.`,
    '',
    `Changes in the period: ${r.population} (every receipt, including abandoned and escalated runs)`,
    `  decisions: ${list(r.counts.by_decision)}`,
    `  asked for by: ${list(r.counts.by_origin)}`,
    `  outcomes: ${list(r.counts.by_outcome)}`,
    `  merged by the factory: ${r.counts.factory_merged}; left to a person: ${r.counts.person_decided}; picked for audit: ${r.counts.audited}`,
    '',
  ];
  for (const c of r.changes) {
    const who = c.origin ? (c.origin.kind === 'source' ? `source ${c.origin.source}${c.authorization ? `, authorized by ${c.authorization.by}` : ', no authorization on record'}` : c.origin.requested_by) : 'not on record';
    lines.push(`${c.receipt}  ${c.change !== null ? `#${c.change}` : 'no change'}  tier ${c.tier}  ${c.decision.value}  ${c.outcome?.result ?? 'no outcome yet'}`,
      `    asked for by: ${who}`,
      `    written by: ${c.author.runner} (${c.author.model}); reviewed by: ${c.reviewer.model}${c.reviewer.independent ? '' : ' (no independent review counted)'}`,
      `    evidence: ${c.evidence.map((e) => `${e.kind} ${e.met ? 'met' : 'NOT met'} (${e.source})`).join(', ') || 'none'}`,
      `    decision: ${c.decision.reason}`,
      ...(c.unverified.length ? [`    not established: ${c.unverified.join('; ')}`] : []),
      ...(c.deployments.length ? [`    delivery: ${c.deployments.map((d) => `${d.event} ${d.environment}/${d.deployment}`).join(', ')}`] : []));
  }
  const ev = r.events;
  lines.push('', 'Other records in the period',
    ...ev.standing.map((s) => `  ${s.at.slice(0, 10)}  tier ${s.tier} ${s.standing ? `promoted${s.confirmed_by ? `, confirmed by ${s.confirmed_by}` : ''}` : 'lost standing'}: ${s.reason}`),
    ...ev.authorizations.map((a) => `  ${a.at.slice(0, 10)}  source ${a.source}: ${a.action} by ${a.by}${a.reason ? ` (${a.reason})` : ''}`),
    ...ev.pauses.map((p) => `  ${p.at.slice(0, 10)}  ${p.action} by ${p.by}: ${p.reason}`),
    ...ev.drills.map((d) => `  ${d.at.slice(0, 10)}  rollback drill in ${d.environment} by ${d.by}: ${d.event === 'drill' ? `worked, ${d.deployment} to ${d.to}` : `FAILED, ${d.note}`}`));
  lines.push(
    ...ev.originations.map((o) => `  ${o.at.slice(0, 10)}  ${o.source ? `source ${o.source}` : 'no source'} ${o.action === 'raised' ? `raised work order ${o.work_order}` : `proposed${o.issue != null ? ` in issue #${o.issue}` : ''}: ${o.reason ?? ''}`}`),
    ...ev.earlier_changes.map((c) => `  ${c.at.slice(0, 10)}  ${c.change !== null ? `#${c.change}` : c.receipt}, from before the period, ended ${c.result} (receipt ${c.receipt})`));
  if (!ev.standing.length && !ev.authorizations.length && !ev.pauses.length && !ev.drills.length && !ev.originations.length && !ev.earlier_changes.length) lines.push('  none');
  lines.push('', 'Separation of duties, as the factory is built', ...r.separation_of_duties.map((s) => `  - ${s}`),
    '', 'This report lists records. Whether they satisfy a control is for an auditor to decide.');
  return lines.join('\n');
}
