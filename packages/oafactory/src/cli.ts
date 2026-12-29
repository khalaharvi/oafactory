import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { classify } from './classify.js';
import { CONFIG_PATH, parseFactoryConfig, parseGatewayConfig, parseWorkOrder } from './config.js';
import { demo } from './demo.js';
import { run as sh } from './exec.js';
import { graphContext, runnerContext } from './context.js';
import { explainReceipt, explainWorkOrder } from './explain.js';
import { Gateway } from './gateway.js';
import { gate, type GateDeps } from './gate.js';
import { GraphStore, contextEffect, describeNode, rulesForFiles, summarizeGraph, syncGraph, toJsonLd } from './graph.js';
import { runWorkOrder, workOrderFromIssue } from './harness.js';
import { detectHost, type Host } from './host/index.js';
import { GATEWAY_EXAMPLE, init } from './init.js';
import { Ledger, Store, defaultLedgerPath, openDb } from './ledger.js';
import { liveProbes } from './probes.js';
import { ready } from './ready.js';
import { LocalKeySigner, SigstoreSigner, verifyEnvelope, type Signer } from './receipt.js';
import { DockerSandbox, LOOPBACK_ROUTE, LocalSandbox, SANDBOX_NETWORK, dockerGatewayRoute, type GatewayRoute, type Sandbox } from './sandbox.js';
import { scoreboard } from './scoreboard.js';
import { TranscriptStore, renderTranscript } from './transcripts.js';
import { parseEvalSuite, renderEvalReport, runEval, type EvalReport } from './eval.js';
import { serveDashboard, sourceFromDb } from './dashboard.js';
import { checkEnv, envFilePath, initEnvFile, loadEnvFile, loadProjectEnv, mergeLoads, type LoadResult } from './envfile.js';
import { hasStanding, promote, promotionStatus } from './standing.js';
import type { ChangedFile, Tier, WorkOrder } from './types.js';
import { watch } from './watcher.js';
import { RESERVED, deliveryFromPlugins, loadPlugins, missingFromConfig, pluginSpecs, type PluginRegistry } from './plugins.js';
import { newWorkOrder, saveWorkOrder, workOrderDir, workOrderNotes } from './workorders.js';
import { pause, pauseState, resume } from './pause.js';
import { tier2Configured } from './tier2.js';
import { drillStatus, runDrill } from './drill.js';
import { changeControlReport, renderReport, reportCsv } from './report.js';
import { authorizeSource, originate, protectedInScope, revokeSource, sourceStatus } from './originate.js';
import { GitTransport } from './workspace.js';

export const VERSION = '0.3.0';
export const DEFAULT_SANDBOX_IMAGE = 'node:26-slim';

const HELP = `oafactory ${VERSION}: an open software factory

Usage: oafactory <command> [options]

Try it
  demo                         Walk through the whole lifecycle on an in-memory Git host

Set up a repository
  init [--force]               Write .oafactory/factory.yaml from what is in this repository
  ready [--json]               Check that the factory config protects what it must
  classify [--base <ref>]      Show the tier of your local changes against a base ref

Understand it
  explain <work-order.yaml>    What will happen if this work order runs, in plain words
  explain <receipt-id>         What happened in a run, in plain words

Operate the factory
  run "<what you want done>"   Run a request: sandboxed agent, change, review, Gate
  run <work-order.yaml>        Same, from a work order file
  run --issue <n>              Same, from an issue a maintainer labelled "oafactory"
  gate <change>                Evaluate one change and write its receipt
  watch [--every <minutes>]    Watch merged changes; rerun, revert and record outcomes
  standing                     Show standing and promotion progress per tier
  standing --promote <tier> --confirm <name>
  gateway init | serve         Create the Gateway config, or run the Gateway on its own
  originate [--every <minutes>]
                               Raise work orders from authorized sources, and open proposals
  sources                      Show each source, whether it is authorized, and its limits
  sources authorize <id> --confirm <name>
  sources revoke <id> --confirm <name>
  pause --confirm <name> [--reason <why>]
                               Stop the factory raising work and merging; the Watcher keeps running
  resume --confirm <name>      Lift a pause. Only a person can
  drill                        When a rollback last worked in each delivery environment
  drill <environment> --confirm <name>
                               Roll an environment back on purpose, and record whether it worked
  plugins [--plugin <a,b>]     List the plugins loaded and what each adds (also OAFACTORY_PLUGINS)

Inspect
  scoreboard [--json]          Accept rate, cost, escalations, agreement and reverts
  report [--from <date>] [--to <date>] [--json | --csv]
                               The change-control report: every change in a period with its control record
  dashboard [--port <n>] [--evals <dir>]
                               A read-only dashboard of the Ledger and eval results on localhost (port 4170)
  graph [--json]               The knowledge graph: rules, history, and where work went wrong
  graph show <node-id>         One node and everything linked to it
  graph export                 The whole graph and its ontology as JSON-LD
  graph context <work-order.yaml>   The background a Runner would be given
  ledger export                Every record as JSON Lines
  ledger show <receipt-id>     One receipt
  transcript <run-id> [--json] Every model exchange of a run, recorded by the Gateway
  ledger verify <receipt-id> --key <public.pem>
  keys generate [--out <dir>]  Create a local signing key (evaluation only; use Sigstore to merge)
  conformance [--live]         List the conformance tests; --live probes your Sandbox
  eval <suite.yaml> [--trials <k>] [--task <id,...>] [--baseline <results.json>]
                               Run the factory on a fixed set of tasks, k times each, and grade the outcomes

Credentials
  env init                     Write ~/.oafactory/.env, a private template for every key and token
  env check [--live] [--repo <owner/name>]
                               What is set, without showing values; --live tries each one

Common options
  --repo <owner/name>          Default: read from the origin remote
  --host <github|gitlab>       Default: inferred from the remote
  --ledger <path>              Default: $OAFACTORY_LEDGER or ~/.oafactory/ledger.db
  --json                       Machine-readable output

Credentials (each role has its own; none of them ever enters the Sandbox)
  OAFACTORY_HARNESS_TOKEN      push the run's branch, open the change
  OAFACTORY_GATE_TOKEN         merge
  OAFACTORY_WATCHER_TOKEN      open a revert, rerun checks
  OAFACTORY_ORIGINATOR_TOKEN   read checks, open proposal issues (only for originate)

Docs: https://oafactory.org/docs
`;

type Flags = Record<string, string | boolean | undefined>;

let envLoad: LoadResult & { sources?: Record<string, string> } = { path: '', found: false, loaded: [], shell: [], warnings: [] };
const out = (s: string) => process.stdout.write(`${s}\n`);
const err = (s: string) => process.stderr.write(`${s}\n`);
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const col = (code: number, s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);

type Role = 'HARNESS' | 'GATE' | 'WATCHER' | 'ORIGINATOR';
const ROLES: Role[] = ['HARNESS', 'GATE', 'WATCHER', 'ORIGINATOR'];

function roleEnv(role: Role): NodeJS.ProcessEnv | undefined {
  const token = process.env[`OAFACTORY_${role}_TOKEN`];
  if (!token) return undefined;
  const env: NodeJS.ProcessEnv = { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token, GITLAB_TOKEN: token };
  for (const r of ROLES) delete env[`OAFACTORY_${r}_TOKEN`];
  return env;
}

/** Three credentials MUST exist and MUST be distinct. Enforced whenever the Gate is able to merge. */
export function checkCredentials(env: NodeJS.ProcessEnv, mode: 'shadow' | 'earned'): string[] {
  const names = ['OAFACTORY_HARNESS_TOKEN', 'OAFACTORY_GATE_TOKEN', 'OAFACTORY_WATCHER_TOKEN'];
  const problems: string[] = [];
  const missing = names.filter((n) => !env[n]);
  if (missing.length) problems.push(`not set: ${missing.join(', ')}`);
  const set = names.map((n) => env[n]).filter(Boolean);
  if (new Set(set).size !== set.length) problems.push('the Harness, Gate and Watcher tokens must be three distinct credentials');
  if (problems.length && mode === 'earned') throw new Error(`earned mode needs three distinct role credentials (${problems.join('; ')})`);
  return problems;
}

/**
 * "The Originator MUST have its own credential, distinct from the Harness,
 * Gate and Watcher credentials." Checked every time it runs, in either mode.
 */
export function checkOriginatorCredential(env: NodeJS.ProcessEnv): void {
  const token = env.OAFACTORY_ORIGINATOR_TOKEN;
  if (!token) throw new Error('the Originator needs its own credential: set OAFACTORY_ORIGINATOR_TOKEN to a token that can read the repository and open issues, and nothing else');
  const same = (['HARNESS', 'GATE', 'WATCHER'] as const).filter((r) => env[`OAFACTORY_${r}_TOKEN`] === token);
  if (same.length) throw new Error(`OAFACTORY_ORIGINATOR_TOKEN is the same credential as the ${same.join(' and ')} token. Create a separate one, limited to reading and to opening issues`);
}

async function hostFor(flags: Flags, role: Role): Promise<Host> {
  return detectHost(process.cwd(), { repo: flags.repo as string | undefined, kind: flags.host as string | undefined, env: roleEnv(role) });
}

/** Plugins are named by whoever runs the factory, on the command line or in the environment. Never by the repository. */
function plugins(flags: Flags): Promise<PluginRegistry> {
  return loadPlugins(pluginSpecs(flags.plugin, process.env));
}

/**
 * The environment a delivery adapter or signal kind is given. It is the
 * Watcher's: the Harness and Gate credentials are never in it, whether or not
 * a Watcher token is set.
 */
export function watcherPluginEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const token = env.OAFACTORY_WATCHER_TOKEN;
  if (token) Object.assign(out, { GH_TOKEN: token, GITHUB_TOKEN: token, GITLAB_TOKEN: token });
  for (const r of ROLES) delete out[`OAFACTORY_${r}_TOKEN`];
  return out;
}

/**
 * The environment a plugin's source kind is given. It holds no role credential
 * and no Git host token: a source kind reads facts, and only the Originator
 * opens issues.
 */
export function originatorPluginEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const r of ROLES) delete out[`OAFACTORY_${r}_TOKEN`];
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN']) delete out[k];
  return out;
}

/** The factory config as the default branch has it. */
async function baseConfig(host: Host) {
  const text = await host.readFile(CONFIG_PATH, await host.defaultBranch());
  if (text === null) throw new Error(`${CONFIG_PATH} does not exist on the default branch`);
  return parseFactoryConfig(text);
}

function stores(flags: Flags) {
  const db = openDb((flags.ledger as string | undefined) ?? defaultLedgerPath());
  return { db, ledger: new Ledger(db), store: new Store(db) };
}

async function signerFrom(flags: Flags): Promise<Signer | undefined> {
  const kind = (flags.signer as string | undefined) ?? process.env.OAFACTORY_SIGNER;
  if (kind === 'sigstore') return new SigstoreSigner();
  if (kind === 'local-key') {
    const path = (flags['signing-key'] as string | undefined) ?? process.env.OAFACTORY_SIGNING_KEY ?? join(homedir(), '.oafactory', 'signing-key.pem');
    err('warning: local-key signing is for evaluation. The spec requires Sigstore before any automatic merge.');
    return new LocalKeySigner(await readFile(path, 'utf8'));
  }
  if (kind) throw new Error(`unknown signer "${kind}"; use sigstore or local-key`);
  return undefined;
}

async function loadGateway(flags: Flags, store: Store): Promise<Gateway> {
  const path = (flags['gateway-config'] as string | undefined) ?? process.env.OAFACTORY_GATEWAY_CONFIG ?? join(homedir(), '.oafactory', 'gateway.yaml');
  if (!existsSync(path)) throw new Error(`no Gateway config at ${path}; run \`oafactory gateway init\``);
  // Transcripts go to the same database file as the Ledger. OAFACTORY_TRANSCRIPTS=off turns them off.
  const transcripts = process.env.OAFACTORY_TRANSCRIPTS === 'off' ? undefined : new TranscriptStore(openDb((flags.ledger as string | undefined) ?? defaultLedgerPath()));
  return new Gateway(parseGatewayConfig(await readFile(path, 'utf8')), store, { log: flags.verbose ? err : undefined, transcripts });
}

async function localChanges(base: string): Promise<ChangedFile[]> {
  const cwd = process.cwd();
  const status = await sh('git', ['diff', '--name-status', '-M', '-z', base], { cwd });
  const num = await sh('git', ['diff', '--numstat', '-M', '-z', base], { cwd });
  const untracked = (await sh('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd })).split('\0').filter(Boolean);
  const counts = new Map<string, [number, number]>();
  const nt = num.split('\0');
  for (let i = 0; i < nt.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(nt[i]!);
    if (!m) continue;
    let path = m[3]!;
    if (path === '') { path = nt[i + 2] ?? ''; i += 2; }
    counts.set(path, [Number(m[1]) || 0, Number(m[2]) || 0]);
  }
  const files: ChangedFile[] = [];
  const st = status.split('\0');
  for (let i = 0; i < st.length; i++) {
    const code = st[i]!;
    if (!code) continue;
    if (code.startsWith('R') || code.startsWith('C')) {
      const from = st[++i]!, to = st[++i]!;
      const [a, d] = counts.get(to) ?? [0, 0];
      files.push(code.startsWith('R') ? { path: to, status: 'renamed', previousPath: from, additions: a, deletions: d } : { path: to, status: 'added', additions: a, deletions: d });
    } else {
      const path = st[++i]!;
      const [a, d] = counts.get(path) ?? [0, 0];
      files.push({ path, status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified', additions: a, deletions: d });
    }
  }
  for (const path of untracked) files.push({ path, status: 'added', additions: (await readFile(join(cwd, path), 'utf8').catch(() => '')).split('\n').length, deletions: 0 });
  return files;
}

async function makeSandbox(flags: Flags): Promise<{ sandbox: Sandbox; route: GatewayRoute }> {
  const kind = (flags.sandbox as string | undefined) ?? 'docker';
  if (kind === 'local') return { sandbox: new LocalSandbox(), route: LOOPBACK_ROUTE };
  if (kind !== 'docker') throw new Error(`unknown sandbox "${kind}"; use docker or local`);
  // The built-in Runner needs only Node. Use your own image when the work needs your project's toolchain.
  const image = (flags.image as string | undefined) ?? process.env.OAFACTORY_SANDBOX_IMAGE ?? DEFAULT_SANDBOX_IMAGE;
  const network = (flags.network as string | undefined) ?? SANDBOX_NETWORK;
  // The relay, when one is needed, runs its own Node image, not the Worker's.
  return { sandbox: new DockerSandbox({ image, network }), route: await dockerGatewayRoute({ network }) };
}

/** Turn a plain sentence into a work order. Scope comes from --scope, never from the sentence. */
export async function workOrderFromIntent(intent: string, scope: string[] | undefined, now = new Date()): Promise<WorkOrder> {
  const who = (await sh('git', ['config', 'user.name'], { cwd: process.cwd() }).catch(() => '')).trim() || process.env.USER || 'unknown';
  return newWorkOrder({ intent, requestedBy: who, scope, now });
}

const commands: Record<string, (args: string[], flags: Flags) => Promise<number>> = {
  async demo() { await demo(out, !!tty); return 0; },

  async init(_a, flags) {
    const r = await init(process.cwd(), !!flags.force);
    out(`Wrote ${CONFIG_PATH} (shadow mode).`);
    for (const n of r.notes) out(col(33, `note: ${n}`));
    out('\nNext:\n  oafactory ready          check that it protects what it must\n  oafactory gateway init   set up model access\n  git add .oafactory && git commit   the Gate reads the config from the base branch');
    return 0;
  },

  async ready(_a, flags) {
    const findings = await ready(process.cwd());
    if (flags.json) out(JSON.stringify(findings, null, 2));
    else for (const f of findings) out(`${f.level === 'pass' ? col(32, 'pass') : f.level === 'warn' ? col(33, 'warn') : col(31, 'FAIL')}  ${f.check.padEnd(24)} ${f.message}`);
    const fails = findings.filter((f) => f.level === 'fail').length;
    if (!flags.json) out(fails ? `\n${fails} problem(s) must be fixed before this repository is ready.` : '\nReady.');
    return fails ? 1 : 0;
  },

  async classify(_a, flags) {
    const base = (flags.base as string | undefined) ?? 'origin/HEAD';
    const text = await sh('git', ['show', `${base}:${CONFIG_PATH}`], { cwd: process.cwd() }).catch(() => { throw new Error(`${CONFIG_PATH} does not exist on ${base}; the Gate reads config from the base branch, so commit it there first (or pass --base)`); });
    const scope = typeof flags.scope === 'string' ? flags.scope.split(',') : undefined;
    const c = classify(parseFactoryConfig(text), await localChanges(base), scope);
    if (flags.json) out(JSON.stringify(c, null, 2));
    else {
      out(`Tier ${c.tier}  (${c.files} files, ${c.lines} lines, against ${base})`);
      for (const b of c.because) out(`  ${b}`);
      if (c.outOfScope.length) out(`Outside scope: ${c.outOfScope.join(', ')}`);
    }
    return 0;
  },

  async explain(args, flags) {
    const target = args[0];
    if (!target) throw new Error('usage: oafactory explain <work-order.yaml> | <receipt-id>');
    if (existsSync(resolve(target))) {
      const wo = parseWorkOrder(await readFile(resolve(target), 'utf8'));
      const cfgPath = join(process.cwd(), CONFIG_PATH);
      if (!existsSync(cfgPath)) throw new Error(`${CONFIG_PATH} not found here; run this from the repository root, after \`oafactory init\``);
      const config = parseFactoryConfig(await readFile(cfgPath, 'utf8'));
      // Standing is looked up when the repository can be identified; otherwise the explanation assumes none.
      let standing: Tier[] = [];
      try {
        const host = await hostFor(flags, 'GATE');
        const { ledger } = stores(flags);
        standing = ([0, 1] as Tier[]).filter((t) => hasStanding(ledger, host.repo, t));
      } catch { /* no remote or no ledger yet */ }
      out(explainWorkOrder(config, wo, { standing }));
      const notes = workOrderNotes(config, wo);
      if (notes.length) out(`\nWorth knowing before it runs\n${notes.map((n) => `  - ${n}`).join('\n')}`);
      return 0;
    }
    const { ledger } = stores(flags);
    const rec = ledger.receipt(target);
    if (!rec) throw new Error(`"${target}" is neither a work order file nor a receipt in the Ledger`);
    out(explainReceipt(rec.record.statement, ledger.outcome(target)?.record));
    return 0;
  },

  async gate(args, flags) {
    const number = Number(args[0]);
    if (!Number.isInteger(number)) throw new Error('usage: oafactory gate <change number>');
    const host = await hostFor(flags, 'GATE');
    const { db, ledger, store } = stores(flags);
    const deps: GateDeps = { host, ledger, store, signer: await signerFrom(flags) };
    const res = await gate(deps, number, { waitMs: Number(flags.wait ?? 0) * 60_000, comment: !flags['no-comment'] });
    const p = res.statement.predicate;
    // After the decision, and never part of it: let the knowledge graph note which path rules this change matched.
    try {
      const text = await host.readFile(CONFIG_PATH, p.change.base);
      const head = res.statement.subject[0]?.digest.gitCommit;
      if (text !== null && head) new GraphStore(db).observeRules(host.repo, number, head, rulesForFiles(parseFactoryConfig(text), await host.listFiles(number)));
    } catch { /* the graph is advice; failing to update it changes nothing */ }
    if (flags.json) out(JSON.stringify(res.statement, null, 2));
    else {
      out(`${p.decision.value.toUpperCase()}  tier ${p.tier.value}  receipt ${p.id}`);
      out(p.decision.reason);
      for (const e of p.evidence) out(`  ${e.met ? col(32, 'met    ') : col(31, 'not met')}  ${e.kind}`);
      if (res.merged) out(`Merged at ${res.mergeSha}.`);
    }
    return 0;
  },

  async run(args, flags) {
    const { db, ledger, store } = stores(flags);
    const harnessHost = await hostFor(flags, 'HARNESS');
    const gateHost = await hostFor(flags, 'GATE');
    const base = await harnessHost.defaultBranch();
    const cfgText = await harnessHost.readFile(CONFIG_PATH, base);
    if (cfgText === null) throw new Error(`${CONFIG_PATH} does not exist on ${base}`);
    const config = parseFactoryConfig(cfgText);
    for (const p of checkCredentials(process.env, config.autonomy.mode)) err(`warning: ${p}. Fine for shadow mode on your own machine; required before earned mode.`);
    const registry = await plugins(flags);
    const missing = missingFromConfig(config, registry, ['runners', 'reviewers']);
    if (missing.length) throw new Error(missing.join('\n'));

    const scope = typeof flags.scope === 'string' ? flags.scope.split(',') : undefined;
    let wo: WorkOrder;
    if (flags.issue) wo = workOrderFromIssue(await harnessHost.getIssue(Number(flags.issue)), harnessHost.kind, scope);
    else if (args[0] && existsSync(resolve(args[0]))) wo = parseWorkOrder(await readFile(resolve(args[0]), 'utf8'));
    else if (args.length && /\s/.test(args.join(' ').trim())) wo = await workOrderFromIntent(args.join(' '), scope);
    else throw new Error('usage: oafactory run "<what you want done>" | <work-order.yaml> | --issue <n>');
    const standing = ([0, 1] as Tier[]).filter((t) => hasStanding(ledger, harnessHost.repo, t));
    err(explainWorkOrder(config, wo, { standing }));
    err('');

    const gateway = await loadGateway(flags, store);
    const { sandbox, route } = await makeSandbox(flags);
    const server = await gateway.listen(`${route.listenHost}:0`);
    let link: { url: string; close(): Promise<void> } | undefined;
    try {
      link = await route.connect(server.port);
      const token = process.env.OAFACTORY_HARNESS_TOKEN ?? process.env.GH_TOKEN ?? process.env.GITLAB_TOKEN;
      const results = await runWorkOrder({
        host: harnessHost, gate: { host: gateHost, ledger, store, signer: await signerFrom(flags) }, gateway,
        gatewayUrl: link.url, sandbox, transport: new GitTransport(harnessHost.cloneUrl(), token),
        gateOptions: { waitMs: Number(flags.wait ?? 30) * 60_000 }, log: err, plugins: registry,
        // Always present, so the graph learns from every run; --no-context only stops it telling the agents anything.
        context: graphContext({ db, ledger, store, repo: harnessHost.repo, tell: !flags['no-context'] }),
      }, wo);
      if (flags.json) out(JSON.stringify(results.map((r) => ({ run: r.run.id, change: r.change, decision: r.gate?.decision ?? 'abandon', reason: r.gate?.statement.predicate.decision.reason ?? r.abandoned })), null, 2));
      else for (const r of results) out(`${r.run.id}  ${(r.gate?.decision ?? 'abandon').toUpperCase()}  ${r.change ? `change #${r.change}` : 'no change'}  ${r.gate?.statement.predicate.decision.reason ?? r.abandoned}`);
      return 0;
    } finally {
      await link?.close();
      await server.close();
    }
  },

  async watch(_a, flags) {
    const host = await hostFor(flags, 'WATCHER');
    const { ledger, store } = stores(flags);
    const gateDeps = flags['merge-reverts'] ? { host: await hostFor(flags, 'GATE'), ledger, store, signer: await signerFrom(flags) } : undefined;
    const every = Number(flags.every ?? 0);
    const registry = await plugins(flags);
    for (;;) {
      // The config is read again each pass, as the Watcher itself does, so a changed config is never judged with stale adapters.
      const text = await host.readFile(CONFIG_PATH, await host.defaultBranch());
      const config = text === null ? null : parseFactoryConfig(text);
      const delivery = config?.delivery ? deliveryFromPlugins(config, registry, { env: watcherPluginEnv() }) : undefined;
      const signals = Object.fromEntries(registry.available('signals').map((n) => [n, registry.signal(n)!]));
      const events = await watch({ host, ledger, store, gate: gateDeps, delivery, signals });
      if (flags.json) out(JSON.stringify(events));
      else if (events.length === 0) out('Nothing to watch.');
      else for (const e of events) out(`#${String(e.change).padEnd(6)} ${e.action.padEnd(9)} ${e.receipt_id}  ${e.detail ?? ''}${e.demoted ? `  standing removed at tier ${e.demoted.join(', ')}` : ''}`);
      if (!every) return 0;
      await new Promise((r) => setTimeout(r, every * 60_000));
    }
  },

  async originate(_a, flags) {
    checkOriginatorCredential(process.env);
    const host = await hostFor(flags, 'ORIGINATOR');
    const { ledger } = stores(flags);
    const every = Number(flags.every ?? 0);
    // Loaded to learn which names they provide. The Originator calls nothing a plugin provides, but loading a
    // package runs its top-level code in this process, as it does in the Watcher.
    const registry = await plugins(flags);
    for (;;) {
      const events = await originate({ host, ledger, plugins: registry, pluginEnv: originatorPluginEnv() });
      // The origination is in the Ledger before the file is written, so a trigger is never raised twice.
      const saved = new Map<string, string>();
      for (const e of events) if (e.work_order) saved.set(e.work_order.id, await saveWorkOrder(workOrderDir(host.repo), e.work_order));
      if (flags.json) out(JSON.stringify(events.map((e) => ({ ...e, ...(e.work_order ? { path: saved.get(e.work_order.id) } : {}) }))));
      else if (events.length === 0) out('Nothing to raise.');
      else for (const e of events) out(`${e.action.padEnd(9)} ${(e.source ?? '-').padEnd(16)} ${e.detail}${e.work_order ? `\n          run it: oafactory run ${saved.get(e.work_order.id)}` : ''}`);
      if (!every) return 0;
      await new Promise((r) => setTimeout(r, every * 60_000));
    }
  },

  async sources(args, flags) {
    const host = await hostFor(flags, 'GATE');
    const { ledger } = stores(flags);
    const branch = await host.defaultBranch();
    const text = await host.readFile(CONFIG_PATH, branch);
    if (text === null) throw new Error(`${CONFIG_PATH} does not exist on the default branch`);
    const config = parseFactoryConfig(text);
    const [sub, id] = args;
    if (sub === 'authorize' || sub === 'revoke') {
      if (!id) throw new Error(`usage: oafactory sources ${sub} <id> --confirm <your name>`);
      if (typeof flags.confirm !== 'string') throw new Error(`a person must ${sub} a source: pass --confirm <your name>`);
      const commit = (await host.getCommit(branch)).sha;
      const record = sub === 'authorize' ? authorizeSource(ledger, config, host.repo, id, flags.confirm, commit, new Date()) : revokeSource(ledger, config, host.repo, id, flags.confirm, commit, new Date());
      out(sub === 'authorize'
        ? `Source "${id}" authorized by ${flags.confirm} for the config at ${commit.slice(0, 12)} (record ${record}). It lapses if its config entry changes, or after its review period.`
        : `Source "${id}" revoked by ${flags.confirm} (record ${record}). It raises nothing until a person authorizes it again.`);
      return 0;
    }
    if (sub) throw new Error('usage: oafactory sources [--json] | authorize <id> --confirm <name> | revoke <id> --confirm <name>');
    const status = sourceStatus(ledger, config, host.repo, new Date());
    if (flags.json) { out(JSON.stringify(status, null, 2)); return 0; }
    if (!status.length) out(`No sources in ${CONFIG_PATH}. The factory raises no work of its own.`);
    for (const s of status) {
      const src = config.sources.find((x) => x.id === s.id)!;
      out(`${s.id}  on ${s.on}  ${s.authorized ? col(32, `authorized by ${s.record!.record.by}, until ${s.expires!.slice(0, 10)}`) : col(33, 'not authorized')}`);
      if (s.reason) out(`    ${s.reason}`);
      out(`    scope: ${src.scope.paths.join(', ')}   today: ${s.raised_today}/${src.limits.per_day}   this week: $${s.usd_this_week.toFixed(2)}/$${src.limits.usd_per_week.toFixed(2)}`);
      if (!s.authorized && !protectedInScope(config, src).length) out(`    authorize: oafactory sources authorize ${s.id} --confirm <your name>`);
    }
    return 0;
  },

  async pause(_a, flags) {
    const host = await hostFor(flags, 'GATE');
    const { ledger } = stores(flags);
    if (typeof flags.confirm !== 'string') throw new Error('say who is pausing the factory: pass --confirm <your name>');
    const id = pause(ledger, host.repo, flags.confirm, typeof flags.reason === 'string' ? flags.reason : '', new Date());
    out(id ? `Paused by ${flags.confirm}. The factory raises no work and merges nothing; the Watcher keeps watching and may still roll back.\nResume: oafactory resume --confirm <your name>` : 'The factory is already paused.');
    return 0;
  },

  async resume(_a, flags) {
    const host = await hostFor(flags, 'GATE');
    const { ledger } = stores(flags);
    if (typeof flags.confirm !== 'string') throw new Error('a person must resume the factory: pass --confirm <your name>');
    const config = await baseConfig(host);
    const id = resume(ledger, config, host.repo, flags.confirm, typeof flags.reason === 'string' ? flags.reason : '', new Date());
    out(id ? `Resumed by ${flags.confirm}.` : 'The factory was not paused.');
    return 0;
  },

  async drill(args, flags) {
    const host = await hostFor(flags, 'WATCHER');
    const { ledger } = stores(flags);
    const config = await baseConfig(host);
    const [environment] = args;
    if (!environment) {
      const status = drillStatus(ledger, config, host.repo, new Date());
      if (flags.json) { out(JSON.stringify(status, null, 2)); return 0; }
      if (!status.length) out(`No delivery environments in ${CONFIG_PATH}.`);
      for (const s of status) out(`${s.environment}  ${s.current ? col(32, 'current') : col(33, s.last ? 'out of date' : 'never exercised')}${s.last ? `   last rollback that worked: ${s.last.slice(0, 10)} (${s.how})` : ''}   needed every ${s.drill_days} days`);
      return 0;
    }
    if (typeof flags.confirm !== 'string') throw new Error(`a drill really rolls ${environment} back to its previous deployment. To run it: oafactory drill ${environment} --confirm <your name>`);
    const registry = await plugins(flags);
    const delivery = deliveryFromPlugins(config, registry, { env: watcherPluginEnv() });
    const r = await runDrill({ delivery, ledger }, config, host.repo, environment, flags.confirm);
    out(`${r.ok ? col(32, 'worked') : col(31, 'FAILED')}  ${r.environment}: ${r.detail}`);
    if (r.ok) out('The environment is now on the earlier deployment. Deploy the current one again through your pipeline.');
    return r.ok ? 0 : 1;
  },

  async report(_a, flags) {
    const host = await hostFor(flags, 'GATE');
    const { ledger } = stores(flags);
    const day = (v: unknown, name: string, fallback: Date) => {
      if (v === undefined) return fallback;
      const d = new Date(`${String(v)}${/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? 'T00:00:00Z' : ''}`);
      if (Number.isNaN(d.getTime())) throw new Error(`--${name} must be a date such as 2026-01-31`);
      return d;
    };
    const to = day(flags.to, 'to', new Date());
    const from = day(flags.from, 'from', new Date(to.getTime() - 90 * 86_400_000));
    if (from >= to) throw new Error('--from must be before --to');
    const r = changeControlReport(ledger, host.repo, { from, to });
    out(flags.json ? JSON.stringify(r, null, 2) : flags.csv ? reportCsv(r).trimEnd() : renderReport(r));
    return 0;
  },

  async plugins(_a, flags) {
    const registry = await plugins(flags);
    if (flags.json) { out(JSON.stringify(registry.plugins.map((p) => ({ name: p.name, api: p.api, delivery: Object.keys(p.delivery ?? {}), signals: Object.keys(p.signals ?? {}), runners: Object.keys(p.runners ?? {}), reviewers: Object.keys(p.reviewers ?? {}), sources: Object.keys(p.sources ?? {}) })), null, 2)); return 0; }
    if (!registry.plugins.length) out('No plugins loaded. Name them with --plugin <package,...> or OAFACTORY_PLUGINS.');
    for (const p of registry.plugins) {
      out(`${p.name}  (plugin API ${p.api})`);
      for (const [kind, label] of [['delivery', 'delivery adapters'], ['signals', 'signal kinds'], ['runners', 'runners'], ['reviewers', 'reviewers'], ['sources', 'source kinds']] as const) {
        const names = Object.keys(p[kind] ?? {});
        if (names.length) out(`  ${label}: ${names.join(', ')}`);
      }
    }
    out('');
    out(`Built in: runners ${RESERVED.runners.join(', ')}; reviewers ${RESERVED.reviewers.join(', ')}; signal kinds ${RESERVED.signals.join(', ')}; delivery adapters ${RESERVED.delivery.join(', ')}; source kinds ${RESERVED.sources.join(', ')}.`);
    return 0;
  },

  async standing(_a, flags) {
    const host = await hostFor(flags, 'GATE');
    const { ledger } = stores(flags);
    const text = await host.readFile(CONFIG_PATH, await host.defaultBranch());
    if (text === null) throw new Error(`${CONFIG_PATH} does not exist on the default branch`);
    const config = parseFactoryConfig(text);
    if (flags.promote !== undefined) {
      const tier = Number(flags.promote);
      if (tier !== 0 && tier !== 1 && tier !== 2) throw new Error('only tiers 0, 1 and 2 can hold standing; tier 3 always goes to a person');
      if (tier === 2 && !tier2Configured(config)) throw new Error(`tier 2 cannot hold standing until ${CONFIG_PATH} sets a Tier 2 size limit (tiers.limits.2)`);
      if (typeof flags.confirm !== 'string') throw new Error('a person must confirm each promotion: pass --confirm <your name>');
      promote(ledger, config, host.repo, tier, flags.confirm, new Date());
      out(`Tier ${tier} promoted, confirmed by ${flags.confirm}.`);
      return 0;
    }
    const status = (tier2Configured(config) ? [0, 1, 2] as const : [0, 1] as const).map((t) => promotionStatus(ledger, config, host.repo, t));
    if (flags.json) { out(JSON.stringify({ mode: config.autonomy.mode, tiers: status }, null, 2)); return 0; }
    out(`${host.repo}  mode: ${config.autonomy.mode}`);
    const paused = pauseState(ledger, config, host.repo);
    if (paused.paused) out(col(33, `PAUSED ${paused.why}. Nothing merges on its own until a person resumes.`));
    for (const s of status) {
      out(`Tier ${s.tier}: ${s.standing ? col(32, 'has standing') : 'no standing'}   ${s.held}/${s.needed} held, ${s.reverts} reverts, agreement ${s.agreement === null ? 'n/a' : s.agreement.toFixed(2)}`);
      if (!s.standing) for (const b of s.blockers) out(`    ${b}`);
      if (s.eligible) out(`    eligible: oafactory standing --promote ${s.tier} --confirm <your name>`);
    }
    for (const t of (tier2Configured(config) ? [3] : [2, 3]) as Tier[]) out(`Tier ${t}: always goes to a person${hasStanding(ledger, host.repo, t) ? ' (unexpected standing record)' : ''}`);
    return 0;
  },

  async transcript(args, flags) {
    const id = args[0];
    if (!id) throw new Error('usage: oafactory transcript <run-id> [--json]   (a run id is a receipt id, such as wo-20261127-162048-1)');
    const rows = new TranscriptStore(openDb((flags.ledger as string | undefined) ?? defaultLedgerPath())).rows(id);
    if (flags.json) { out(JSON.stringify(rows, null, 2)); return 0; }
    if (!rows.length) { out(`No transcript is recorded for ${id}. Transcripts are kept from this version on, unless OAFACTORY_TRANSCRIPTS=off.`); return 1; }
    out(renderTranscript(rows));
    return 0;
  },

  async dashboard(_a, flags) {
    const path = (flags.ledger as string | undefined) ?? defaultLedgerPath();
    const db = openDb(path);
    const port = flags.port === undefined ? 4170 : Number(flags.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port must be a port number, got ${String(flags.port)}`);
    const server = await serveDashboard(sourceFromDb(new Ledger(db), db, { evalsDir: (flags.evals as string | undefined) ?? join(homedir(), '.oafactory', 'evals') }), { port });
    out(`OAFactory dashboard: ${server.url}`);
    out(`Reading ${path}. Read-only; press Ctrl+C to stop.`);
    await new Promise(() => {});
    return 0;
  },

  async env(args, flags) {
    const path = envFilePath();
    if (args[0] === 'path') { out(path); return 0; }
    if (args[0] === 'init') {
      const r = initEnvFile(path);
      if (r.created) out(`Wrote ${path} (readable only by you). Fill in the values you have, then run: oafactory env check --live`);
      else if (r.added.length) out(`${path} already exists. Added ${r.added.length} missing name(s), kept every value: ${r.added.join(', ')}`);
      else out(`${path} already has every name. Nothing changed.`);
      return 0;
    }
    if (args[0] === 'check') {
      if (!envLoad.found) out(`No env file found. Create ${path} with: oafactory env init (or copy .env.example to .env in a project where git ignores it)`);
      else out(`Env files: ${envLoad.path}`);
      const lines = await checkEnv({ env: process.env, load: envLoad, live: !!flags.live, repo: flags.repo as string | undefined });
      const mark = { ok: col(32, 'ok     '), missing: col(90, 'not set'), problem: col(31, 'problem'), unchecked: 'set    ' };
      for (const l of lines) out(`${mark[l.status]}  ${l.name.padEnd(26)} ${l.status === 'missing' ? '' : l.note}`);
      if (!flags.live) out('\nRun with --live to try each credential against its own service.');
      return lines.some((l) => l.status === 'problem') ? 1 : 0;
    }
    throw new Error('usage: oafactory env init | check [--live] [--repo <owner/name>] | path');
  },

  async scoreboard(_a, flags) {
    const { ledger } = stores(flags);
    const sb = scoreboard(ledger, flags.repo as string | undefined);
    if (flags.json) { out(JSON.stringify(sb, null, 2)); return 0; }
    const pct = (n: number | null) => (n === null ? 'n/a' : `${(n * 100).toFixed(0)}%`);
    const usd = (n: number | null) => (n === null ? 'n/a' : `$${n.toFixed(2)}`);
    out(`Work orders ${sb.work_orders}   runs ${sb.runs}   accepted ${sb.accepted}`);
    out(`First-attempt accept rate        ${pct(sb.first_attempt_accept_rate)}`);
    out(`Cost per accepted change         ${usd(sb.cost_per_accepted_change)}`);
    out(`Escalations per accepted change  ${sb.escalations_per_accepted_change === null ? 'n/a' : sb.escalations_per_accepted_change.toFixed(2)}`);
    for (const t of sb.by_tier) out(`Tier ${t.tier}: would-merge ${t.would_merge}, merged ${t.merged}, held ${t.held}, reverted ${t.reverted}, agreement ${pct(t.agreement)}, revert rate ${pct(t.revert_rate)}`);
    return 0;
  },

  async graph(args, flags) {
    const host = await hostFor(flags, 'GATE');
    const { db, ledger, store } = stores(flags);
    const text = await host.readFile(CONFIG_PATH, await host.defaultBranch());
    if (text === null) throw new Error(`${CONFIG_PATH} does not exist on the default branch; run \`oafactory init\` and merge it first`);
    const config = parseFactoryConfig(text);
    const { graph, rebuilt } = syncGraph({ db, ledger, store, repo: host.repo, config });
    const [sub, target] = args;
    if (sub === 'export') { out(JSON.stringify(toJsonLd(graph), null, 2)); return 0; }
    if (sub === 'context') {
      if (!target || !existsSync(resolve(target))) throw new Error('usage: oafactory graph context <work-order.yaml>');
      out(runnerContext(graph, parseWorkOrder(await readFile(resolve(target), 'utf8'))));
      return 0;
    }
    if (sub === 'show') {
      const node = target ? graph.node(target) : undefined;
      if (!node) throw new Error(`there is no node "${target ?? ''}" in the graph. Run \`oafactory graph --json\` to list node ids; they look like tier:1, check:test or receipt:0042-1.`);
      if (flags.json) {
        out(JSON.stringify({ ...node, out: graph.edges.filter((e) => e.from === node.id), in: graph.edges.filter((e) => e.to === node.id) }, null, 2));
        return 0;
      }
      out(describeNode(graph, node.id)!);
      return 0;
    }
    if (sub) throw new Error('usage: oafactory graph [--json] | show <node-id> | export | context <work-order.yaml>');
    if (flags.json) { out(JSON.stringify({ repo: graph.repo, nodes: [...graph.nodes.values()], edges: graph.edges, context_effect: contextEffect(graph) }, null, 2)); return 0; }
    out(summarizeGraph(graph));
    out(rebuilt ? '\nRebuilt just now from the config and the Ledger.' : '\nAlready up to date with the config and the Ledger.');
    return 0;
  },

  async ledger(args, flags) {
    const { ledger } = stores(flags);
    if (args[0] === 'export') { process.stdout.write(ledger.exportJsonl()); return 0; }
    const rec = args[1] ? ledger.receipt(args[1]) : undefined;
    if ((args[0] === 'show' || args[0] === 'verify') && !rec) throw new Error(`no receipt ${args[1] ?? ''}`.trim());
    if (args[0] === 'show') { out(JSON.stringify(rec!.record, null, 2)); return 0; }
    if (args[0] === 'verify') {
      const signed = rec!.record.signed;
      if (!signed) { out('This receipt is unsigned (shadow-mode receipts may be).'); return 1; }
      if (signed.method !== 'local-key') { out(`Signed with ${signed.method}. Verify the stored bundle with \`cosign verify-blob-attestation\` or the sigstore library.`); return 0; }
      if (typeof flags.key !== 'string') throw new Error('pass --key <public.pem>');
      const st = verifyEnvelope(signed.envelope!, await readFile(flags.key, 'utf8'));
      const same = JSON.stringify(st) === JSON.stringify(rec!.record.statement);
      out(same ? 'Signature verifies and matches the stored receipt.' : 'Signature verifies but the stored receipt differs from the signed payload.');
      return same ? 0 : 1;
    }
    throw new Error('usage: oafactory ledger export | show <id> | verify <id> --key <public.pem>');
  },

  async keys(args, flags) {
    if (args[0] !== 'generate') throw new Error('usage: oafactory keys generate [--out <dir>]');
    const dir = (flags.out as string | undefined) ?? join(homedir(), '.oafactory');
    const priv = join(dir, 'signing-key.pem'), pub = join(dir, 'signing-key.pub.pem');
    if (existsSync(priv)) throw new Error(`${priv} already exists`);
    const k = LocalKeySigner.generate();
    await mkdir(dir, { recursive: true });
    await writeFile(priv, k.privateKeyPem, { mode: 0o600 });
    await writeFile(pub, k.publicKeyPem);
    out(`Wrote ${priv} and ${pub}.\nUse with: OAFACTORY_SIGNER=local-key (evaluation only).`);
    return 0;
  },

  async gateway(args, flags) {
    const path = (flags['gateway-config'] as string | undefined) ?? process.env.OAFACTORY_GATEWAY_CONFIG ?? join(homedir(), '.oafactory', 'gateway.yaml');
    if (args[0] === 'init') {
      if (existsSync(path) && !flags.force) throw new Error(`${path} already exists`);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, GATEWAY_EXAMPLE, { mode: 0o600 });
      out(`Wrote ${path}. Edit the models and prices, and export the provider keys it names.`);
      return 0;
    }
    if (args[0] === 'serve') {
      const { store } = stores(flags);
      const gw = await loadGateway({ ...flags, verbose: true }, store);
      const s = await gw.listen(flags.listen as string | undefined);
      out(`Gateway listening on ${s.url}`);
      await new Promise(() => {});
    }
    throw new Error('usage: oafactory gateway init | serve');
  },

  async eval(args, flags) {
    const suitePath = args[0];
    if (!suitePath) throw new Error('usage: oafactory eval <suite.yaml> [--trials <k>] [--task <id,id>] [--baseline <results.json>] [--out <results.json>]');
    const suite = parseEvalSuite(await readFile(resolve(suitePath), 'utf8'));
    // Each eval gets a database of its own, so its runs never touch the Ledger's standing or scoreboard.
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
    const dir = join(homedir(), '.oafactory', 'evals');
    await mkdir(dir, { recursive: true });
    const dbPath = (flags.ledger as string | undefined) ?? join(dir, `${suite.name}-${stamp}.db`);
    const outPath = (flags.out as string | undefined) ?? join(dir, `${suite.name}-${stamp}.json`);
    const baseline = flags.baseline ? JSON.parse(await readFile(resolve(flags.baseline as string), 'utf8')) as EvalReport : undefined;
    const trials = flags.trials === undefined ? undefined : Number(flags.trials);
    if (trials !== undefined && (!Number.isInteger(trials) || trials < 1)) throw new Error(`--trials must be a whole number of at least 1, got ${String(flags.trials)}`);

    const { ledger, store } = stores({ ...flags, ledger: dbPath });
    const gateway = await loadGateway({ ...flags, ledger: dbPath }, store);
    const { sandbox, route } = await makeSandbox(flags);
    const server = await gateway.listen(`${route.listenHost}:0`);
    let link: { url: string; close(): Promise<void> } | undefined;
    try {
      link = await route.connect(server.port);
      const report = await runEval(suite, dirname(resolve(suitePath)), {
        gateway, gatewayUrl: link.url, sandbox, ledger, store, runTag: stamp.toLowerCase(), log: flags.verbose ? err : (m) => { if (m.startsWith('eval ')) err(m); },
      }, { trials, only: typeof flags.task === 'string' ? flags.task.split(',') : undefined, baseline });
      await writeFile(outPath, JSON.stringify(report, null, 2) + '\n');
      out(flags.json ? JSON.stringify(report, null, 2) : renderEvalReport(report));
      if (!flags.json) out(`\nResults: ${outPath}\nTranscripts: oafactory transcript <run-id> --ledger ${dbPath}`);
      return report.pass_pow_k === report.tasks.length ? 0 : 1;
    } finally {
      await link?.close();
      await server.close();
    }
  },

  async conformance(_a, flags) {
    if (!flags.live) {
      out('The conformance suite is the test suite: run `npm test` in packages/oafactory.\nEach test is named after its ID in spec section 12 (C1.1 to C3.8).\n\n`oafactory conformance --live --sandbox docker --image <image>` probes C1.1 to C1.3 in your real Sandbox.');
      return 0;
    }
    const { store } = stores({ ...flags, ledger: ':memory:' });
    const { sandbox, route } = await makeSandbox(flags);
    const gwPath = (flags['gateway-config'] as string | undefined) ?? join(homedir(), '.oafactory', 'gateway.yaml');
    const gwConfig = parseGatewayConfig(existsSync(gwPath) ? await readFile(gwPath, 'utf8') : 'models: {}');
    const gw = new Gateway(gwConfig, store);
    const server = await gw.listen(`${route.listenHost}:0`);
    const dir = await mkdtemp(join(tmpdir(), 'oafactory-probe-'));
    let link: { url: string; close(): Promise<void> } | undefined;
    try {
      link = await route.connect(server.port);
      const url = link.url;
      const secrets = [process.env.OAFACTORY_HARNESS_TOKEN, process.env.OAFACTORY_GATE_TOKEN, process.env.OAFACTORY_WATCHER_TOKEN, process.env.OAFACTORY_ORIGINATOR_TOKEN, process.env.GH_TOKEN, process.env.GITLAB_TOKEN,
        ...Object.values(gwConfig.models).map((m) => process.env[m.key_env])].filter((s): s is string => !!s);
      const probes = await liveProbes(sandbox, dir, url, secrets);
      for (const p of probes) out(`${p.pass ? col(32, 'pass') : col(31, 'FAIL')}  ${p.id}  ${p.detail}`);
      if (!sandbox.contained) out(col(33, 'The local sandbox is not contained; these results say little. Use --sandbox docker.'));
      return probes.every((p) => p.pass) ? 0 : 1;
    } finally {
      await link?.close();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
};

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: false,
    options: {
      json: { type: 'boolean' }, csv: { type: 'boolean' }, force: { type: 'boolean' }, live: { type: 'boolean' }, verbose: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      'no-comment': { type: 'boolean' }, 'merge-reverts': { type: 'boolean' }, 'no-context': { type: 'boolean' },
      repo: { type: 'string' }, host: { type: 'string' }, ledger: { type: 'string' }, base: { type: 'string' }, scope: { type: 'string' }, wait: { type: 'string' },
      issue: { type: 'string' }, sandbox: { type: 'string' }, image: { type: 'string' }, network: { type: 'string' }, signer: { type: 'string' }, 'signing-key': { type: 'string' },
      'gateway-config': { type: 'string' }, listen: { type: 'string' }, every: { type: 'string' }, plugin: { type: 'string' }, promote: { type: 'string' }, confirm: { type: 'string' }, reason: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, key: { type: 'string' }, out: { type: 'string' }, trials: { type: 'string' }, task: { type: 'string' }, baseline: { type: 'string' }, port: { type: 'string' }, evals: { type: 'string' },
    },
  });
  if (values.version) { out(VERSION); return 0; }
  // Credentials come from the private env file outside every repository; the shell wins over it.
  // The shell wins; then a project's .env, only when git ignores it; then ~/.oafactory/.env.
  envLoad = mergeLoads([loadProjectEnv(process.cwd()), loadEnvFile(envFilePath())]);
  for (const w of envLoad.warnings) err(`${col(33, 'warning:')} ${w}`);
  const [name, ...rest] = positionals;
  if (!name || values.help || name === 'help') { out(HELP); return 0; }
  const cmd = commands[name];
  if (!cmd) { err(`Unknown command "${name}".\n`); err(HELP); return 2; }
  try {
    return await cmd(rest, values as Flags);
  } catch (e) {
    err(`${col(31, 'error:')} ${(e as Error).message}`);
    return 1;
  }
}
