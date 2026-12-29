import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FactoryConfig } from './config.js';
import type { Delivery, Deployment, Environment, Health, Signal, SignalReading } from './delivery/index.js';
import { npmPlugin } from './delivery/npm.js';

/** The version of the plugin contract. A plugin states the one it was written for. */
export const PLUGIN_API = 1;

/** What a plugin's factories are given. Role credentials reach a plugin only through `env`. */
export interface PluginContext {
  /** The environment of the role the plugin runs under: the Watcher's, for delivery and signals. */
  env: NodeJS.ProcessEnv;
}

/**
 * A kind of signal a config can name in `signals[].use`. `read` fetches a
 * value from outside the repository; `judge` compares it with the options in
 * the base-branch config. A reading of `null` is "no data" and is never healthy.
 */
export interface SignalKind {
  read(signal: Signal, deployment: Deployment, ctx: PluginContext): Promise<SignalReading>;
  judge(signal: Signal, reading: SignalReading): Health;
}

/** One fact a source kind read: a key that names it, so it is acted on once, and the fields its intent uses. */
export interface SourceFact { key: string; fields: Record<string, string | number> }

/**
 * A kind of source a config can name in `sources[].use`: something the factory
 * may raise work from. The wording of the work order is fixed here, in the
 * plugin, and never comes from what `read` returns. `read` returns only named
 * fields, and the factory checks each against the pattern declared for it and
 * against its own limit on what a field may hold.
 */
export interface SourceKind {
  /** The work order's intent. The first line is its title. `{name}` is replaced by the field of that name. */
  intent: string;
  /** Every field the intent uses: `'number'` for a non-negative whole number, or a pattern the whole value must match. */
  fields: Record<string, 'number' | RegExp>;
  /** Read the facts from where they live. It is given the source's `with` options from the base-branch config. */
  read(source: { id: string; with: Record<string, unknown> }, ctx: PluginContext & { repo: string; now: Date }): Promise<SourceFact[]>;
}

/** What any string field from a source kind may hold, whatever its own pattern allows: one short line, no quotes or markup. */
export const SOURCE_FIELD = /^[A-Za-z0-9][A-Za-z0-9 ._:@\/()+#-]{0,99}$/;
/** The most facts one source may hand over in one pass. */
export const SOURCE_FACTS_PER_PASS = 20;

/**
 * The intent for a fact, or the reason it is not usable. "The work order's
 * `intent` is fixed wording per trigger kind, with named fields filled from
 * the trigger": the wording is the plugin's, the fields are checked here.
 */
export function sourceIntent(kind: SourceKind, fields: unknown): { intent: string } | { invalid: string } {
  if (!fields || typeof fields !== 'object') return { invalid: 'it has no fields' };
  const f = fields as Record<string, unknown>;
  const extra = Object.keys(f).filter((k) => !(k in kind.fields));
  if (extra.length) return { invalid: `it has fields the source kind does not declare: ${extra.join(', ').slice(0, 80)}` };
  for (const [name, rule] of Object.entries(kind.fields)) {
    const v = f[name];
    if (rule === 'number') { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return { invalid: `the field "${name}" is not a non-negative whole number` }; continue; }
    if (typeof v !== 'string' || !SOURCE_FIELD.test(v) || !new RegExp(`^(?:${rule.source})$`, rule.flags.replace(/[gy]/g, '')).test(v)) return { invalid: `the field "${name}" did not match the pattern for it` };
  }
  return { intent: kind.intent.replace(/\{([A-Za-z0-9_]+)\}/g, (_m, name: string) => String(f[name])) };
}

/**
 * What a plugin package exports, as its default export or as `plugin`.
 *
 * Delivery adapters and signal kinds run in the Watcher's process with the
 * Watcher's credentials. Runners and reviewers are shell commands: they run in
 * the Sandbox like every other agent, and the plugin's own code never does.
 */
export interface Plugin {
  name: string;
  api: typeof PLUGIN_API;
  /** Delivery adapters by the name a config gives in `delivery.environments[].observe.use`. */
  delivery?: Record<string, (environment: Environment, ctx: PluginContext) => Delivery>;
  /** Signal kinds by the name a config gives in `signals[].use`. */
  signals?: Record<string, SignalKind>;
  /** Runner commands by the name a config gives in `roles.runner.use`. The task and model arrive in environment variables. */
  runners?: Record<string, string>;
  /** Reviewer commands by the name a config gives in `roles.reviewer.use`. Each prints a verdict as JSON. */
  reviewers?: Record<string, string>;
  /** Source kinds by the name a config gives in `sources[].use`, beside `on: plugin`. They run in the Originator's process. */
  sources?: Record<string, SourceKind>;
}

type Kind = 'delivery' | 'signals' | 'runners' | 'reviewers' | 'sources';
const KINDS: Kind[] = ['delivery', 'signals', 'runners', 'reviewers', 'sources'];
const LABEL: Record<Kind, string> = { delivery: 'delivery adapter', signals: 'signal kind', runners: 'runner', reviewers: 'reviewer', sources: 'source kind' };

/** Names the factory defines itself. A plugin may add names, never replace these. */
export const RESERVED: Record<Kind, string[]> = {
  delivery: ['npm'],
  signals: ['deployment_state', 'http', 'error_rate', 'npm-install'],
  runners: ['builtin', 'command', 'mini-swe-agent', 'claude-code', 'pi', 'codex'],
  reviewers: ['builtin', 'command'],
  sources: ['check_failed', 'check_flaky', 'revert_followup', 'rollback_followup', 'plugin_gap', 'plugin'],
};

export class PluginError extends Error {}

/** Plugins that ship with OAFactory. Always loaded; their names are reserved. */
const BUNDLED: Plugin[] = [npmPlugin];

/** Everything the loaded plugins provide, with the plugin each name came from. */
export class PluginRegistry {
  readonly plugins: Plugin[] = [];
  private owner = new Map<string, string>();

  constructor(plugins: Plugin[] = []) {
    // What ships with OAFactory is registered first, under reserved names no other plugin may take.
    for (const p of BUNDLED) for (const kind of KINDS) for (const name of Object.keys(p[kind] ?? {})) this.shipped.set(`${kind}/${name}`, p);
    for (const p of plugins) this.add(p);
  }
  private shipped = new Map<string, Plugin>();

  add(plugin: Plugin): void {
    checkShape(plugin, plugin?.name ?? 'a plugin');
    if (this.plugins.some((p) => p.name === plugin.name)) throw new PluginError(`plugin "${plugin.name}" is listed twice. Remove one.`);
    // Check everything before adding anything, so a refused plugin leaves no trace.
    for (const kind of KINDS) for (const name of Object.keys(plugin[kind] ?? {})) {
      if (RESERVED[kind].includes(name)) throw new PluginError(`plugin "${plugin.name}" defines the ${LABEL[kind]} "${name}", which is built in. A plugin may add names, not replace them; rename it in the plugin.`);
      const other = this.owner.get(`${kind}/${name}`);
      if (other) throw new PluginError(`plugins "${other}" and "${plugin.name}" both define the ${LABEL[kind]} "${name}". Load only one of them.`);
    }
    for (const kind of KINDS) for (const name of Object.keys(plugin[kind] ?? {})) this.owner.set(`${kind}/${name}`, plugin.name);
    this.plugins.push(plugin);
  }

  private find<K extends Kind>(kind: K, name: string): NonNullable<Plugin[K]>[string] | undefined {
    const owner = this.owner.get(`${kind}/${name}`);
    const table = (this.shipped.get(`${kind}/${name}`) ?? this.plugins.find((p) => p.name === owner))?.[kind] as Record<string, NonNullable<Plugin[K]>[string]> | undefined;
    return table?.[name];
  }
  /** Every name that resolves, including what ships with OAFactory. */
  available(kind: Kind): string[] { return [...new Set([...this.shipped.keys(), ...this.owner.keys()])].filter((k) => k.startsWith(`${kind}/`)).map((k) => k.slice(kind.length + 1)).sort(); }
  /** Names the loaded plugins add. */
  names(kind: Kind): string[] { return [...this.owner.keys()].filter((k) => k.startsWith(`${kind}/`)).map((k) => k.slice(kind.length + 1)).sort(); }
  ownerOf(kind: Kind, name: string): string | undefined { return this.owner.get(`${kind}/${name}`); }

  delivery(name: string) { return this.find('delivery', name); }
  signal(name: string) { return this.find('signals', name); }
  runner(name: string) { return this.find('runners', name); }
  reviewer(name: string) { return this.find('reviewers', name); }
  source(name: string) { return this.find('sources', name); }
}

function checkShape(p: unknown, from: string): asserts p is Plugin {
  const fail = (why: string): never => { throw new PluginError(`${from} is not a usable OAFactory plugin: ${why}`); };
  if (!p || typeof p !== 'object') fail('it must export an object as its default export or as `plugin`');
  const plugin = p as Record<string, unknown>;
  if (typeof plugin.name !== 'string' || !plugin.name) fail('it has no `name`');
  if (plugin.api !== PLUGIN_API) fail(`it was written for plugin API ${String(plugin.api)}, and this OAFactory speaks ${PLUGIN_API}. Install a matching version of the plugin`);
  for (const kind of KINDS) {
    const table = plugin[kind];
    if (table === undefined) continue;
    if (!table || typeof table !== 'object') fail(`\`${kind}\` must be an object of names`);
    for (const [name, v] of Object.entries(table as Record<string, unknown>)) {
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) fail(`the ${LABEL[kind]} name "${name}" must be lower-case letters, digits, dots, dashes or underscores`);
      if (kind === 'delivery' && typeof v !== 'function') fail(`delivery adapter "${name}" must be a function that returns a Delivery`);
      if (kind === 'signals' && (typeof (v as SignalKind)?.read !== 'function' || typeof (v as SignalKind)?.judge !== 'function')) fail(`signal kind "${name}" needs \`read\` and \`judge\``);
      if ((kind === 'runners' || kind === 'reviewers') && (typeof v !== 'string' || !v.trim())) fail(`${LABEL[kind]} "${name}" must be a shell command`);
      if (kind === 'sources') {
        const s = v as Partial<SourceKind> | null;
        if (typeof s?.read !== 'function') fail(`source kind "${name}" needs \`read\``);
        if (typeof s!.intent !== 'string' || !s!.intent.trim() || s!.intent.length > 2000) fail(`source kind "${name}" needs \`intent\`, its fixed wording, of at most 2000 characters`);
        if (!s!.fields || typeof s!.fields !== 'object' || !Object.values(s!.fields).every((r) => r === 'number' || r instanceof RegExp)) fail(`source kind "${name}" needs \`fields\`, each 'number' or a pattern`);
        // Every placeholder is a declared field, so nothing undeclared can be written into a work order.
        const undeclared = [...s!.intent!.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!).filter((n) => !(n in s!.fields!));
        if (undeclared.length) fail(`the intent of source kind "${name}" uses fields it does not declare: ${undeclared.join(', ')}`);
      }
    }
  }
  const unknown = Object.keys(plugin).filter((k) => k !== 'name' && k !== 'api' && !KINDS.includes(k as Kind));
  if (unknown.length) fail(`it has parts this OAFactory does not know: ${unknown.join(', ')}`);
}

export interface LoadOptions {
  /** Directory that bare package names and relative paths are resolved from. Defaults to the working directory. */
  cwd?: string;
  /** Replaces `import()`. For tests. */
  importer?: (specifier: string) => Promise<unknown>;
}

/** Where a plugin named on the command line is loaded from: a path, or a package installed under `cwd`. */
export function resolvePlugin(spec: string, cwd: string): string {
  // A path, whether or not it starts with a dot: `plugins/mine.mjs` is a file if one is there.
  if (spec.startsWith('.') || isAbsolute(spec) || (/\.[cm]?js$/.test(spec) && existsSync(resolve(cwd, spec)))) return pathToFileURL(resolve(cwd, spec)).href;
  const entry = packageEntry(spec, cwd);
  return entry ? pathToFileURL(entry).href : spec;
}

/**
 * The file a package installed under `cwd` (or a directory above it) is
 * imported from. Plugins are ES modules, and OAFactory is often installed
 * somewhere else, so neither `require.resolve` nor a bare `import()` from
 * here finds them reliably. Returns null when the package is not there or its
 * entry cannot be worked out; the caller then lets `import()` try.
 */
function packageEntry(spec: string, cwd: string): string | null {
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  const sub = spec.slice(name.length);                      // '' or '/sub/path'
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const root = join(dir, 'node_modules', name);
    if (existsSync(join(root, 'package.json'))) {
      const inside = (file: string) => (file.startsWith(root + sep) && existsSync(file) ? file : null);
      if (sub) return inside(join(root, sub));
      let pkg: { exports?: unknown; main?: unknown };
      try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch { return null; }
      const target = entryOf(pkg.exports) ?? (typeof pkg.main === 'string' ? pkg.main : 'index.js');
      // Stay inside the package: an entry that points out of it, even into a neighbour, is not followed.
      return inside(join(root, target));
    }
    if (dirname(dir) === dir) return null;
  }
}

/** The ES module entry named by a package's `exports`: a string, or the `import` or `default` condition of ".". */
function entryOf(exports: unknown): string | null {
  if (typeof exports === 'string') return exports;
  if (!exports || typeof exports !== 'object' || Array.isArray(exports)) return null;
  const e = exports as Record<string, unknown>;
  if ('.' in e) return entryOf(e['.']);
  for (const condition of ['import', 'node', 'default']) { const hit = entryOf(e[condition]); if (hit) return hit; }
  return null;
}

/**
 * Load the plugins the operator named. The list comes from the command line or
 * the environment, never from the repository: a change to a repository cannot
 * make the factory load new code.
 */
export async function loadPlugins(specs: string[], opts: LoadOptions = {}): Promise<PluginRegistry> {
  const cwd = opts.cwd ?? process.cwd();
  const importer = opts.importer ?? ((s: string) => import(s));
  const registry = new PluginRegistry();
  for (const spec of specs.map((s) => s.trim()).filter(Boolean)) {
    let mod: Record<string, unknown>;
    try { mod = (await importer(resolvePlugin(spec, cwd))) as Record<string, unknown>; }
    catch (e) { throw new PluginError(`could not load the plugin "${spec}": ${(e as Error).message}. Install it where OAFactory runs (npm install ${spec}), or give a path to it.`); }
    const plugin = mod?.plugin ?? mod?.default;
    checkShape(plugin, `"${spec}"`);
    registry.add(plugin);
  }
  return registry;
}

/** The plugin list from `--plugin a,b` and `OAFACTORY_PLUGINS`. */
export function pluginSpecs(flag: string | boolean | undefined, env: NodeJS.ProcessEnv): string[] {
  const all = [typeof flag === 'string' ? flag : '', env.OAFACTORY_PLUGINS ?? ''].join(',');
  return [...new Set(all.split(',').map((s) => s.trim()).filter(Boolean))];
}

/**
 * What a config names that nothing provides. Checked before work starts, so a
 * missing plugin is an error at once and never a change wrongly called healthy.
 */
export function missingFromConfig(config: FactoryConfig, registry: PluginRegistry, parts: Kind[] = KINDS): string[] {
  const out: string[] = [];
  const need = (kind: Kind, name: string, where: string) => {
    if (!parts.includes(kind) || RESERVED[kind].includes(name) || registry.ownerOf(kind, name)) return;
    const known = [...new Set([...RESERVED[kind], ...registry.names(kind)])];
    out.push(`${where} names the ${LABEL[kind]} "${name}", and nothing provides it. Known: ${known.join(', ') || 'none'}. Load a plugin that does with --plugin <package> or OAFACTORY_PLUGINS.`);
  };
  need('runners', config.roles.runner.use, 'roles.runner.use');
  need('reviewers', config.roles.reviewer.use, 'roles.reviewer.use');
  for (const e of config.delivery?.environments ?? []) {
    need('delivery', e.observe.use, `delivery environment "${e.id}"`);
    for (const s of e.signals) need('signals', s.use, `signal "${s.id}" of environment "${e.id}"`);
  }
  for (const s of config.sources) if (s.on === 'plugin') need('sources', s.use!, `source "${s.id}"`);
  return out;
}

/**
 * One Delivery for a whole config: each environment is served by the adapter
 * its `observe.use` names, and each plugin signal kind by the plugin that defines it.
 */
export function deliveryFromPlugins(config: FactoryConfig, registry: PluginRegistry, ctx: PluginContext): Delivery {
  const missing = missingFromConfig(config, registry, ['delivery', 'signals']);
  if (missing.length) throw new PluginError(missing.join('\n'));
  const adapters = new Map<string, Delivery>();
  const environments = new Map((config.delivery?.environments ?? []).map((e) => [e.id, e]));
  const forEnv = (id: string): Delivery => {
    const environment = environments.get(id);
    if (!environment) throw new PluginError(`the config has no delivery environment "${id}"`);
    let a = adapters.get(id);
    if (!a) { a = registry.delivery(environment.observe.use)!(environment, ctx); adapters.set(id, a); }
    return a;
  };
  return {
    listDeployments: (env) => forEnv(env).listDeployments(env),
    getDeployment: (env, id) => forEnv(env).getDeployment(env, id),
    requestRollback: (env, to, reason) => forEnv(env).requestRollback(env, to, reason),
    readSignal: (env, signal, deployment) => {
      const kind = registry.signal(signal.use);
      return kind ? kind.read(signal, deployment, ctx) : forEnv(env).readSignal(env, signal, deployment);
    },
  };
}

/**
 * Checks any Delivery adapter should pass against a real or test environment.
 * It only reads. Returns what is wrong, in words; an empty list means it held up.
 */
export async function checkDelivery(delivery: Delivery, environment: string): Promise<string[]> {
  const problems: string[] = [];
  let list: Deployment[];
  try { list = await delivery.listDeployments(environment); } catch (e) { return [`listDeployments failed: ${(e as Error).message}`]; }
  if (!Array.isArray(list)) return ['listDeployments must return an array'];
  const states = ['building', 'ready', 'failed', 'rolled_back'];
  for (const [i, d] of list.entries()) {
    const at = `deployment ${d?.id ?? `at position ${i}`}`;
    if (typeof d?.id !== 'string' || !d.id) { problems.push(`${at}: needs an id`); continue; }
    if (typeof d.commit !== 'string' || !d.commit) problems.push(`${at}: needs the commit it deployed`);
    if (!states.includes(d.state)) problems.push(`${at}: state "${d.state}" must be one of ${states.join(', ')}`);
    if (Number.isNaN(Date.parse(d.created_at))) problems.push(`${at}: created_at must be a date`);
    if (d.environment !== environment) problems.push(`${at}: environment is "${d.environment}", expected "${environment}"`);
    if (i > 0 && Date.parse(list[i - 1]!.created_at) < Date.parse(d.created_at)) problems.push(`${at}: listDeployments must return the newest first`);
  }
  if (new Set(list.map((d) => d.id)).size !== list.length) problems.push('deployment ids must be unique');
  if (list[0] && !problems.length) {
    try {
      const one = await delivery.getDeployment(environment, list[0].id);
      if (one.id !== list[0].id || one.commit !== list[0].commit) problems.push('getDeployment disagrees with listDeployments about the newest deployment');
    } catch (e) { problems.push(`getDeployment failed for a deployment that listDeployments returned: ${(e as Error).message}`); }
  }
  return problems;
}
