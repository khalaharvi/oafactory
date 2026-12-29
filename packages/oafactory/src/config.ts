import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { WorkOrder } from './types.js';

export const API_VERSION = 'oafactory/v1alpha1';
export const CONFIG_PATH = '.oafactory/factory.yaml';

const tier = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const paths = z.array(z.string().min(1));
const promote = z.object({
  after_held: z.number().int().positive(),
  min_agreement: z.number().min(0).max(1),
  max_reverts: z.number().int().min(0),
}).strict();
const limit = z.object({ max_lines: z.number().int().positive(), max_files: z.number().int().positive() }).strict();
const role = z.object({
  use: z.string().min(1),
  model: z.string().min(1),
  /** Extension: shell command used when `use: command`. */
  command: z.string().optional(),
}).strict();
/**
 * Extension: a Runner model alias per tier, chosen before the run from the tier
 * the work order's scope points to, so low-risk work can use a cheaper model.
 * The Gate still classifies the actual change; this only picks the model.
 */
const runnerRole = role.extend({
  by_tier: z.object({ '0': z.string().min(1), '1': z.string().min(1), '2': z.string().min(1), '3': z.string().min(1) }).partial().strict().optional(),
}).strict();

export const DEFAULT_PROMOTE = {
  '0': { after_held: 20, min_agreement: 0.95, max_reverts: 0 },
  '1': { after_held: 50, min_agreement: 0.95, max_reverts: 0 },
  /** Spec v0.2 section 3. A judgment call until there is data; it has no effect unless `tiers.limits.2` is set. */
  '2': { after_held: 100, min_agreement: 0.97, max_reverts: 0 },
} as const;

/**
 * Spec v0.2 section 3: what "healthy" means for an environment. The thresholds
 * live here, in the base-branch config, outside the Worker's reach.
 */
const signal = z.object({
  id: z.string().min(1),
  /** `deployment_state`, `http`, `error_rate`, or a signal kind a plugin provides. */
  use: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
  url: z.string().url().optional(),
  expect_status: z.number().int().default(200),
  max: z.number().min(0).optional(),
  window_minutes: z.number().positive().optional(),
  /** Options for a signal kind a plugin provides. The plugin reads and judges them. */
  with: z.record(z.unknown()).optional(),
}).strict().superRefine((s, ctx) => {
  if (s.use === 'http' && !s.url) ctx.addIssue({ code: 'custom', message: 'an http signal needs a url' });
  if (s.use === 'error_rate' && s.max === undefined) ctx.addIssue({ code: 'custom', message: 'an error_rate signal needs max' });
});
const environment = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  kind: z.enum(['service', 'package']),
  /** The Delivery adapter that reads this environment, and whatever it needs to find it. */
  observe: z.object({ use: z.string().min(1) }).passthrough(),
  one_change_per_deployment: z.boolean().default(false),
  signals: z.array(signal).default([]),
  rollback: z.object({ automatic: z.boolean().default(false), drill_days: z.number().positive().default(90) })
    .strict().default({ automatic: false, drill_days: 90 }),
}).strict();
const delivery = z.object({
  environments: z.array(environment).min(1).refine((e) => new Set(e.map((x) => x.id)).size === e.length, 'environment ids must be unique'),
}).strict();

/**
 * Spec v0.2 section 3: a named, configured origin of self-raised work orders.
 * Its scope and budget are those of every work order it raises.
 */
const source = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  // The spec names the first four. `plugin_gap` and `plugin` are extensions.
  on: z.enum(['check_failed', 'check_flaky', 'revert_followup', 'rollback_followup', 'plugin_gap', 'plugin']),
  /** With `on: plugin`: the source kind a loaded plugin provides. Whether it resolves is checked when the Originator runs. */
  use: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).optional(),
  /** Options for a plugin's source kind. Part of the entry a person authorizes. */
  with: z.record(z.unknown()).optional(),
  scope: z.object({ paths: paths.min(1) }).strict(),
  budget: z.object({
    usd_per_run: z.number().positive().optional(),
    minutes_per_run: z.number().positive().optional(),
    max_attempts: z.number().int().positive().optional(),
  }).strict().optional(),
  limits: z.object({ per_day: z.number().int().positive(), usd_per_week: z.number().positive() }).strict(),
  /** How long an authorization lasts before a person must renew it. */
  review_days: z.number().positive().default(90),
}).strict().superRefine((s, ctx) => {
  if (s.on === 'plugin' && !s.use) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['use'], message: 'a source with `on: plugin` needs `use`, the name of a source kind a plugin provides' });
  if (s.on !== 'plugin' && (s.use !== undefined || s.with !== undefined)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [s.use !== undefined ? 'use' : 'with'], message: '`use` and `with` are only for a source with `on: plugin`' });
});
const sources = z.array(source).refine((s) => new Set(s.map((x) => x.id)).size === s.length, 'source ids must be unique');

export const factorySchema = z.object({
  apiVersion: z.literal(API_VERSION),
  kind: z.literal('Factory'),
  protected: paths.min(1),
  append_only: paths.default([]),
  checks: z.object({
    required: z.array(z.string().min(1)).min(1),
    holdout: z.array(z.string().min(1)).default([]),
    /** Extension: checks that count as `behavior` evidence (the spec names no field for them). */
    behavior: z.array(z.string().min(1)).default([]),
  }).strict(),
  budget: z.object({
    usd_per_run: z.number().positive(),
    minutes_per_run: z.number().positive(),
    max_attempts: z.number().int().positive(),
  }).strict(),
  roles: z.object({ runner: runnerRole, reviewer: role }).strict(),
  tiers: z.object({
    default: tier,
    rules: z.array(z.object({ paths: paths.min(1), tier }).strict()).default([]),
    /** `2` is the Tier 2 size limit of spec v0.2 section 8. Setting it is what lets Tier 2 be considered for merging at all. */
    limits: z.object({ '0': limit.optional(), '1': limit.optional(), '2': limit.optional() }).strict().default({}),
  }).strict(),
  autonomy: z.object({
    mode: z.enum(['shadow', 'earned']),
    promote: z.object({ '0': promote.default(DEFAULT_PROMOTE['0']), '1': promote.default(DEFAULT_PROMOTE['1']), '2': promote.default(DEFAULT_PROMOTE['2']) })
      .strict().default(DEFAULT_PROMOTE),
    audit_rate: z.number().min(0).max(1).default(0.1),
    /** Spec v0.2 section 3: "An audit rate per tier. It may raise `audit_rate` for a tier, never lower it." */
    audit_rate_by_tier: z.object({ '0': z.number().min(0).max(1).optional(), '1': z.number().min(0).max(1).optional(), '2': z.number().min(0).max(1).optional() }).strict().default({}),
    /** Spec v0.2 section 3: "When true the factory raises no work and merges nothing." */
    pause: z.boolean().default(false),
    /**
     * Extension: ceilings on all self-raised work together. The v0.2 proposal
     * asks for "a repository-wide ceiling" and for a weekly limit on proposals
     * about protected paths, and names a field for neither.
     */
    self_raised: z.object({
      per_day: z.number().int().positive().default(5),
      protected_proposals_per_week: z.number().int().min(0).default(1),
    }).strict().default({ per_day: 5, protected_proposals_per_week: 1 }),
  }).strict(),
  watch: z.object({ window_hours: z.number().positive().default(168) }).strict().default({ window_hours: 168 }),
  delivery: delivery.optional(),
  sources: sources.default([]),
}).strict();

export type FactoryConfig = z.infer<typeof factorySchema>;

export class ConfigError extends Error {
  constructor(message: string, readonly issues: string[] = []) { super(message); }
}

function formatIssues(err: z.ZodError): string[] {
  return err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}

function parseDoc(text: string, what: string): unknown {
  try {
    return parseYaml(text);
  } catch (e) {
    throw new ConfigError(`${what} is not valid YAML: ${(e as Error).message}`);
  }
}

export function parseFactoryConfig(text: string): FactoryConfig {
  const res = factorySchema.safeParse(parseDoc(text, 'factory config'));
  if (!res.success) {
    const issues = formatIssues(res.error);
    throw new ConfigError(`factory config is invalid: ${issues.join('; ')}`, issues);
  }
  return res.data;
}

export const workOrderSchema = z.object({
  apiVersion: z.literal(API_VERSION),
  kind: z.literal('WorkOrder'),
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  source: z.object({ host: z.string(), issue: z.number().int().optional() }).strict().optional(),
  requested_by: z.string().min(1),
  intent: z.string().min(1),
  scope: z.object({ paths: paths.min(1) }).strict(),
  budget: z.object({
    usd_per_run: z.number().positive().optional(),
    minutes_per_run: z.number().positive().optional(),
    max_attempts: z.number().int().positive().optional(),
  }).strict().optional(),
  origin: z.object({ source: z.string().min(1), trigger: z.record(z.union([z.string(), z.number()])) }).strict().optional(),
}).strict();

export function parseWorkOrder(text: string): WorkOrder {
  const res = workOrderSchema.safeParse(parseDoc(text, 'work order'));
  if (!res.success) {
    const issues = formatIssues(res.error);
    throw new ConfigError(`work order is invalid: ${issues.join('; ')}`, issues);
  }
  return res.data as WorkOrder;
}

export interface Budget { usd_per_run: number; minutes_per_run: number; max_attempts: number }

/** A work order may lower the config's ceilings, never raise them. */
export function effectiveBudget(config: FactoryConfig, wo?: Pick<WorkOrder, 'budget'>): Budget {
  const b = wo?.budget ?? {};
  return {
    usd_per_run: Math.min(config.budget.usd_per_run, b.usd_per_run ?? Infinity),
    minutes_per_run: Math.min(config.budget.minutes_per_run, b.minutes_per_run ?? Infinity),
    max_attempts: Math.min(config.budget.max_attempts, b.max_attempts ?? Infinity),
  };
}

// --- Gateway config: lives outside the repository, next to the provider keys. ---

const gatewayModel = z.object({
  provider: z.enum(['anthropic', 'openai']),
  /** Model family used for the Runner/Reviewer separation rule. Defaults to the provider. */
  family: z.string().optional(),
  model: z.string().min(1),
  base_url: z.string().url().optional(),
  key_env: z.string().min(1),
  /** Prices you pay, in USD per million tokens. Used to meter the run budget. */
  usd_per_mtok: z.object({ input: z.number().min(0), output: z.number().min(0) }).strict(),
}).strict();

export const gatewaySchema = z.object({
  listen: z.string().default('127.0.0.1:4141'),
  models: z.record(gatewayModel),
  /** Hosts the Sandbox may reach through the Gateway's CONNECT proxy. */
  egress: z.array(z.string()).default([
    'registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org', 'crates.io', 'static.crates.io',
    'index.crates.io', 'proxy.golang.org', 'sum.golang.org',
  ]),
}).strict();

export type GatewayConfig = z.infer<typeof gatewaySchema>;
export type GatewayModel = z.infer<typeof gatewayModel>;

export function parseGatewayConfig(text: string): GatewayConfig {
  const res = gatewaySchema.safeParse(parseDoc(text, 'gateway config'));
  if (!res.success) {
    const issues = formatIssues(res.error);
    throw new ConfigError(`gateway config is invalid: ${issues.join('; ')}`, issues);
  }
  return res.data;
}

export function resolvedModelName(m: GatewayModel): string { return `${m.provider}/${m.model}`; }
export function modelFamily(m: GatewayModel): string { return m.family ?? m.provider; }
