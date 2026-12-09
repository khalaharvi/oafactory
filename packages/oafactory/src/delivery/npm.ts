import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import type { Plugin, PluginContext, SignalKind } from '../plugins.js';
import type { Delivery, Deployment, Environment, Signal, SignalReading } from './index.js';

/** What the adapter needs from outside. Replaced in tests. */
export interface NpmDeps {
  fetch?: (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ status: number; json(): Promise<unknown> }>;
  exec?: (file: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
}

const run: NonNullable<NpmDeps['exec']> = (file, args, opts) => new Promise((resolve) => {
  // No shell: every argument is passed as it is, so a version or a reason cannot become a command.
  execFile(file, args, { env: opts.env, cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
  });
});

/** The last thing npm said that is about the failure, not about where its log file is. */
function lastLine(r: { stdout: string; stderr: string }): string {
  const lines = (r.stderr || r.stdout).split('\n').map((l) => l.trim()).filter((l) => l && l !== 'npm error' && !/complete log of this run/i.test(l));
  return lines.at(-1) ?? '';
}

interface Packument {
  'dist-tags'?: Record<string, string>;
  time?: Record<string, string>;
  versions?: Record<string, { gitHead?: string; deprecated?: string }>;
}

interface Options { package: string; registry: string; tag: string; prereleases: boolean }

function options(environment: Environment): Options {
  const o = environment.observe as Record<string, unknown>;
  if (typeof o.package !== 'string' || !/^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/.test(o.package)) {
    throw new Error(`delivery environment "${environment.id}" uses the npm adapter and needs observe.package, the name of the published package`);
  }
  let registry = typeof o.registry === 'string' ? o.registry : 'https://registry.npmjs.org';
  // Not a regular expression: /\/+$/ backtracks on a long run of slashes that does not end the string.
  while (registry.endsWith('/')) registry = registry.slice(0, -1);
  if (!/^https:\/\//.test(registry)) throw new Error(`delivery environment "${environment.id}": observe.registry must be an https URL`);
  return { package: o.package, registry, tag: typeof o.tag === 'string' ? o.tag : 'latest', prereleases: o.prereleases === true };
}

/** Only what a child process needs to find `npm` and `node`. Nothing else from the Watcher's environment is passed on. */
function bare(env: NodeJS.ProcessEnv, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'SystemRoot', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
  return { ...Object.fromEntries(keep.filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), ...extra };
}

/**
 * The Delivery adapter for a package on an npm registry (spec v0.2 section 6).
 * "A deployment is a published version, and a rollback moves the default
 * install tag back to the last healthy version and marks the bad one
 * deprecated." It never publishes and never unpublishes.
 */
export function npmDelivery(environment: Environment, ctx: PluginContext, deps: NpmDeps = {}): Delivery {
  const o = options(environment);
  const fetcher = deps.fetch ?? ((url, init) => fetch(url, init));
  const exec = deps.exec ?? run;

  const list = async (): Promise<Deployment[]> => {
    const res = await fetcher(`${o.registry}/${o.package.replaceAll('/', '%2f')}`, { signal: AbortSignal.timeout(30_000), headers: { accept: 'application/json' } });
    if (res.status === 404) return [];
    if (res.status !== 200) throw new Error(`the registry answered ${res.status} for ${o.package}`);
    const doc = (await res.json()) as Packument;
    const out: Deployment[] = [];
    for (const [version, meta] of Object.entries(doc.versions ?? {})) {
      const at = doc.time?.[version];
      // A version with no recorded commit cannot be tied to a change, so it is not a deployment the Watcher can judge.
      if (!at || !meta.gitHead) continue;
      if (version.includes('-') && !o.prereleases) continue;
      // A deprecated version is one that was withdrawn. The registry does not say by whom.
      out.push({ id: version, environment: environment.id, commit: meta.gitHead, state: meta.deprecated ? 'rolled_back' : 'ready', replaced: null, created_at: at });
    }
    out.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    for (const [i, d] of out.entries()) d.replaced = out[i + 1]?.commit ?? null;
    return out;
  };

  return {
    listDeployments: list,
    async getDeployment(_env, id) {
      const d = (await list()).find((x) => x.id === id);
      if (!d) throw new Error(`${o.package} has no published version ${id} with a recorded commit`);
      return d;
    },
    async readSignal(_env, signal: Signal): Promise<SignalReading> {
      if (signal.use !== 'http' || !signal.url) return { value: null, source: `the npm adapter has no data for a ${signal.use} signal` };
      const res = await fetcher(signal.url, { signal: AbortSignal.timeout(20_000) });
      return { value: res.status, source: `GET ${signal.url}` };
    },
    async requestRollback(_env, to, reason) {
      if (!ctx.env.NPM_TOKEN) throw new Error('NPM_TOKEN is not set in the Watcher\'s environment, so the npm adapter cannot move a tag or deprecate a version');
      const all = await list();
      const at = all.findIndex((d) => d.id === to);
      if (at < 0) throw new Error(`${o.package} has no published version ${to}`);
      const dir = await mkdtemp(join(tmpdir(), 'oafactory-npm-'));
      try {
        // The token stays in the environment: npm fills in ${NPM_TOKEN} itself, so it is never written to disk or put on a command line.
        const rc = join(dir, 'npmrc');
        await writeFile(rc, `${o.registry.replace(/^https:/, '')}/:_authToken=\${NPM_TOKEN}\nregistry=${o.registry}/\n`);
        const env = bare(ctx.env, { NPM_TOKEN: ctx.env.NPM_TOKEN, NPM_CONFIG_USERCONFIG: rc, HOME: dir });
        const npm = async (args: string[]) => {
          const r = await exec('npm', args, { env, cwd: dir, timeoutMs: 60_000 });
          if (r.code !== 0) throw new Error(`npm ${args.slice(0, 2).join(' ')} failed: ${lastLine(r) || `exit ${r.code}`}`);
        };
        // First make installs safe again, then mark what was withdrawn.
        await npm(['dist-tag', 'add', `${o.package}@${to}`, o.tag]);
        for (const d of all.slice(0, at)) {
          if (d.state === 'ready') await npm(['deprecate', `${o.package}@${d.id}`, `Withdrawn by OAFactory; install ${to}. ${reason}`.slice(0, 500)]);
        }
      } finally { await rm(dir, { recursive: true, force: true }); }
    },
  };
}

/**
 * A signal: does the published version install into an empty directory, and
 * does a command from it run? 1 when it does, 0 when it does not.
 *
 * Config: `{ id: installs, use: npm-install, with: { package: oafactory, run: [oafactory, --version] } }`.
 * Install scripts are not run, and the command gets none of the Watcher's environment.
 */
export function npmInstallSignal(deps: NpmDeps = {}): SignalKind {
  const exec = deps.exec ?? run;
  return {
    async read(signal, deployment, ctx) {
      const w = (signal.with ?? {}) as { package?: unknown; run?: unknown; registry?: unknown };
      if (typeof w.package !== 'string') throw new Error(`signal "${signal.id}" needs with.package`);
      const command = Array.isArray(w.run) && w.run.every((x) => typeof x === 'string') ? (w.run as string[]) : [];
      const spec = `${w.package}@${deployment.id}`;
      const dir = await mkdtemp(join(tmpdir(), 'oafactory-install-'));
      try {
        const env = bare(ctx.env, { HOME: dir, npm_config_update_notifier: 'false', ...(typeof w.registry === 'string' ? { npm_config_registry: w.registry } : {}) });
        await writeFile(join(dir, 'package.json'), '{"private":true}\n');
        const install = await exec('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', spec], { env, cwd: dir, timeoutMs: 40_000 });
        if (install.code !== 0) return { value: 0, source: `npm install ${spec} failed: ${lastLine(install)}`.slice(0, 300) };
        if (!command.length) return { value: 1, source: `npm install ${spec} succeeded` };
        if (!/^[A-Za-z0-9._-]+$/.test(command[0]!)) throw new Error(`signal "${signal.id}": with.run must start with the name of a command the package installs`);
        const r = await exec(join(dir, 'node_modules', '.bin', command[0]!), command.slice(1), { env, cwd: dir, timeoutMs: 15_000 });
        return { value: r.code === 0 ? 1 : 0, source: `${spec}: \`${command.join(' ')}\` exited ${r.code}` };
      } finally { await rm(dir, { recursive: true, force: true }); }
    },
    judge: (_signal, reading) => (reading.value === 1 ? 'healthy' : 'unhealthy'),
  };
}

/** Shipped with OAFactory and always loaded. */
export const npmPlugin: Plugin = {
  name: 'oafactory:npm',
  api: 1,
  delivery: { npm: (environment, ctx) => npmDelivery(environment, ctx) },
  signals: { 'npm-install': npmInstallSignal() },
};
