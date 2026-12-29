import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { describeFetchError } from './gateway.js';

/**
 * One private file for the factory's credentials and settings, kept outside
 * every repository (default ~/.oafactory/.env, next to the Gateway config) so a
 * key can never be committed or land in a checkout the Worker sees. Values
 * already set in the shell win over the file.
 */

export interface EnvVar {
  name: string;
  group: string;
  purpose: string;
  secret: boolean;
  /** Where to get it, shown in the template. */
  how?: string;
}

export const ENV_VARS: EnvVar[] = [
  { name: 'ANTHROPIC_API_KEY', group: 'Model providers (held by the Gateway, never by the agent)', secret: true,
    purpose: 'Anthropic API key, for model aliases with provider: anthropic', how: 'console.anthropic.com > Settings > API keys. Starts with sk-ant-api' },
  { name: 'OPENAI_API_KEY', group: 'Model providers (held by the Gateway, never by the agent)', secret: true,
    purpose: 'OpenAI API key, for model aliases with provider: openai', how: 'platform.openai.com > API keys' },
  { name: 'OAFACTORY_HARNESS_TOKEN', group: 'Git host role tokens (three distinct credentials; earned mode refuses to start otherwise)', secret: true,
    purpose: 'Pushes the run\'s branch and opens the change', how: 'GitHub fine-grained token for the repository: Contents and Pull requests read/write' },
  { name: 'OAFACTORY_GATE_TOKEN', group: 'Git host role tokens (three distinct credentials; earned mode refuses to start otherwise)', secret: true,
    purpose: 'Reads checks and merges', how: 'GitHub fine-grained token: Contents, Pull requests and Issues read/write; Actions and Checks read' },
  { name: 'OAFACTORY_WATCHER_TOKEN', group: 'Git host role tokens (three distinct credentials; earned mode refuses to start otherwise)', secret: true,
    purpose: 'Reruns checks and opens reverts', how: 'GitHub fine-grained token: Contents, Pull requests and Actions read/write' },
  { name: 'GITLAB_TOKEN', group: 'Git host role tokens (three distinct credentials; earned mode refuses to start otherwise)', secret: true,
    purpose: 'GitLab token used when no role token is set (shadow mode)', how: 'GitLab project access token with the api scope' },
  { name: 'OAFACTORY_ORIGINATOR_TOKEN', group: 'Originator token (only for oafactory originate; must differ from the three role tokens)', secret: true,
    purpose: 'Reads checks and opens proposal issues', how: 'GitHub fine-grained token: Contents, Actions and Checks read; Issues read/write' },
  { name: 'OAFACTORY_SIGNER', group: 'Receipt signing', secret: false,
    purpose: 'sigstore, or local-key for evaluation. Required before any automatic merge' },
  { name: 'OAFACTORY_SIGNING_KEY', group: 'Receipt signing', secret: false,
    purpose: 'Path to the local signing key, when OAFACTORY_SIGNER=local-key' },
  { name: 'OAFACTORY_GATEWAY_CONFIG', group: 'Paths and images', secret: false, purpose: 'Gateway config. Default ~/.oafactory/gateway.yaml' },
  { name: 'OAFACTORY_LEDGER', group: 'Paths and images', secret: false, purpose: 'Ledger database. Default ~/.oafactory/ledger.db' },
  { name: 'OAFACTORY_SANDBOX_IMAGE', group: 'Paths and images', secret: false, purpose: 'Sandbox image. Default node:26-slim' },
  { name: 'OAFACTORY_RELAY_IMAGE', group: 'Paths and images', secret: false, purpose: 'Gateway relay image on Docker Desktop. Default node:26-slim' },
];

export function envFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.OAFACTORY_ENV_FILE ? resolve(env.OAFACTORY_ENV_FILE) : join(homedir(), '.oafactory', '.env');
}

/** The nearest directory above `path` that holds a .git entry, if any. */
export function enclosingRepo(path: string): string | null {
  let dir = dirname(resolve(path));
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function envTemplate(vars: EnvVar[] = ENV_VARS): string {
  const out = [
    '# OAFactory credentials and settings.',
    '# Copy this file to ~/.oafactory/.env, or to .env in a project where git ignores it. Never commit it.',
    '# Keep it readable only by you (chmod 600). Leave a value empty to skip it.',
    '# A variable set in your shell wins over a project .env, which wins over ~/.oafactory/.env.',
    '# Check it with: oafactory env check --live',
  ];
  let group = '';
  for (const v of vars) {
    if (v.group !== group) { group = v.group; out.push('', `# --- ${group}`); }
    out.push(`# ${v.purpose}.${v.how ? ` ${v.how}.` : ''}`, `${v.name}=`);
  }
  return out.join('\n') + '\n';
}

export interface InitResult { path: string; created: boolean; added: string[] }

/** Write the template, or add only the names an existing file lacks. Never overwrites a value. */
export function initEnvFile(path: string, vars: EnvVar[] = ENV_VARS): InitResult {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, envTemplate(vars), { mode: 0o600 });
    chmodSync(path, 0o600);
    return { path, created: true, added: vars.map((v) => v.name) };
  }
  const present = new Set(Object.keys(parseEnv(readFileSync(path, 'utf8'))));
  const missing = vars.filter((v) => !present.has(v.name));
  if (missing.length) {
    const text = readFileSync(path, 'utf8');
    writeFileSync(path, `${text.endsWith('\n') ? text : `${text}\n`}\n# --- Added by oafactory env init\n${missing.map((v) => `# ${v.purpose}.\n${v.name}=`).join('\n')}\n`);
  }
  return { path, created: false, added: missing.map((v) => v.name) };
}

export interface LoadResult { path: string; found: boolean; loaded: string[]; shell: string[]; warnings: string[] }

/**
 * Whether git ignores a path: 'ignored', 'not-ignored' (including a tracked file, which ignore
 * rules do not cover), or 'no-repo' when the path is not inside a git repository.
 */
export function gitIgnoreState(path: string): 'ignored' | 'not-ignored' | 'no-repo' {
  if (!enclosingRepo(path)) return 'no-repo';
  const r = spawnSync('git', ['check-ignore', '-q', '--', resolve(path)], { cwd: dirname(resolve(path)), stdio: 'ignore' });
  return r.status === 0 ? 'ignored' : r.status === 1 ? 'not-ignored' : 'no-repo';
}

/**
 * A project's .env, in the directory the command runs in. Loaded only when git ignores it, so a
 * committed or committable .env is never read: a key there could be pushed, and a .env someone
 * else committed could change where OAFactory sends things.
 */
export function loadProjectEnv(cwd: string, target: NodeJS.ProcessEnv = process.env, ignoreState = gitIgnoreState): LoadResult {
  const path = join(cwd, '.env');
  if (!existsSync(path)) return { path, found: false, loaded: [], shell: [], warnings: [] };
  const state = ignoreState(path);
  if (state === 'not-ignored') {
    return { path, found: true, loaded: [], shell: [], warnings: [`${path} was not loaded: git does not ignore it, so it could be committed. Add .env to .gitignore (and check in .env.example instead).`] };
  }
  return loadEnvFile(path, target, { insideRepoOk: state === 'ignored' });
}

/** Several loads, as one: the first file to set a variable is where it came from. */
export function mergeLoads(loads: LoadResult[]): LoadResult & { sources: Record<string, string> } {
  const sources: Record<string, string> = {};
  for (const l of loads) for (const k of l.loaded) sources[k] ??= l.path;
  return {
    path: loads.filter((l) => l.found).map((l) => l.path).join(', '), found: loads.some((l) => l.found),
    loaded: Object.keys(sources), shell: [...new Set(loads.flatMap((l) => l.shell))].filter((k) => !(k in sources)), warnings: loads.flatMap((l) => l.warnings), sources,
  };
}

/** Load the file into `target` without overriding anything already set there. */
export function loadEnvFile(path: string, target: NodeJS.ProcessEnv = process.env, opts: { insideRepoOk?: boolean } = {}): LoadResult {
  const result: LoadResult = { path, found: false, loaded: [], shell: [], warnings: [] };
  if (!existsSync(path)) return result;
  result.found = true;
  if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) {
    result.warnings.push(`${path} can be read by other users on this machine. Run: chmod 600 ${path}`);
  }
  const repo = opts.insideRepoOk ? null : enclosingRepo(path);
  if (repo) result.warnings.push(`${path} is inside the git repository ${repo}. Keep credentials outside every repository, so they cannot be committed.`);
  let values: Record<string, string>;
  try {
    values = parseEnv(readFileSync(path, 'utf8')) as Record<string, string>;
  } catch (e) {
    result.warnings.push(`could not read ${path}: ${(e as Error).message}`);
    return result;
  }
  for (const [k, v] of Object.entries(values)) {
    if (v === '') continue;
    if (target[k] !== undefined && target[k] !== '') { result.shell.push(k); continue; }
    target[k] = v;
    result.loaded.push(k);
  }
  return result;
}

export type Status = 'ok' | 'missing' | 'problem' | 'unchecked';
export interface CheckLine { name: string; status: Status; note: string }

const ROLE_TOKENS = ['OAFACTORY_HARNESS_TOKEN', 'OAFACTORY_GATE_TOKEN', 'OAFACTORY_WATCHER_TOKEN', 'OAFACTORY_ORIGINATOR_TOKEN'];

/**
 * What is set and where from, without ever showing a value. With `live`, each
 * credential is tried against its own service and nowhere else.
 */
export async function checkEnv(opts: {
  env: NodeJS.ProcessEnv; load: LoadResult & { sources?: Record<string, string> }; live?: boolean; repo?: string; fetch?: typeof fetch;
}): Promise<CheckLine[]> {
  const { env, load } = opts;
  const lines: CheckLine[] = [];
  const source = (k: string) => (load.sources?.[k] ? `from ${load.sources[k]}` : load.loaded.includes(k) ? 'from the env file' : 'from the shell');
  for (const v of ENV_VARS) {
    const value = env[v.name];
    if (!value) { lines.push({ name: v.name, status: 'missing', note: 'not set' }); continue; }
    lines.push({ name: v.name, status: 'unchecked', note: v.secret ? `set ${source(v.name)} (${value.length} characters)` : `${source(v.name)}: ${value}` });
  }
  const line = (name: string) => lines.find((l) => l.name === name)!;

  const roles = ROLE_TOKENS.filter((n) => env[n]);
  if (new Set(roles.map((n) => env[n])).size !== roles.length) {
    for (const n of roles) Object.assign(line(n), { status: 'problem', note: `${line(n).note}; the role tokens must be three distinct credentials` });
  }
  const anthropic = env.ANTHROPIC_API_KEY;
  if (anthropic && /^sk-ant-oat/.test(anthropic)) {
    Object.assign(line('ANTHROPIC_API_KEY'), { status: 'problem', note: `${line('ANTHROPIC_API_KEY').note}; this is a Claude subscription login token, not an API key. Create an API key at console.anthropic.com` });
  }

  if (opts.live) {
    const f = opts.fetch ?? fetch;
    const tryIt = async (name: string, url: string, headers: Record<string, string>, ok?: (body: unknown) => string | null) => {
      const l = line(name);
      if (l.status === 'missing' || l.status === 'problem') return;
      try {
        const send = () => f(url, { headers: { 'user-agent': 'oafactory', ...headers } });
        // One retry: a single network timeout should not report a good key as broken.
        const res = await send().catch(() => send());
        if (res.ok) {
          const extra = ok ? ok(await res.json().catch(() => null)) : null;
          Object.assign(l, { status: 'ok', note: `${l.note}; accepted${extra ? `, ${extra}` : ''}` });
        } else {
          Object.assign(l, { status: 'problem', note: `${l.note}; rejected with ${res.status}${res.status === 401 ? ': revoked, mistyped or expired' : ''}` });
        }
      } catch (e) {
        Object.assign(l, { status: 'problem', note: `${l.note}; could not reach ${new URL(url).host}: ${describeFetchError(e)}` });
      }
    };
    await tryIt('ANTHROPIC_API_KEY', 'https://api.anthropic.com/v1/models', { 'x-api-key': anthropic ?? '', 'anthropic-version': '2023-06-01' });
    await tryIt('OPENAI_API_KEY', 'https://api.openai.com/v1/models', { authorization: `Bearer ${env.OPENAI_API_KEY ?? ''}` });
    for (const n of ROLE_TOKENS) {
      if (env[n]?.startsWith('glpat-')) {
        await tryIt(n, 'https://gitlab.com/api/v4/user', { 'private-token': env[n] ?? '' },
          (b) => ((b as { username?: string } | null)?.username ? `GitLab, as ${(b as { username: string }).username}` : 'GitLab'));
      } else if (opts.repo) {
        await tryIt(n, `https://api.github.com/repos/${opts.repo}`, { authorization: `Bearer ${env[n] ?? ''}`, accept: 'application/vnd.github+json' },
          (b) => {
            const p = (b as { permissions?: Record<string, boolean> } | null)?.permissions;
            return p ? `can ${p.push ? 'write to' : 'only read'} ${opts.repo}` : `can see ${opts.repo}`;
          });
      } else {
        await tryIt(n, 'https://api.github.com/rate_limit', { authorization: `Bearer ${env[n] ?? ''}`, accept: 'application/vnd.github+json' });
      }
    }
    await tryIt('GITLAB_TOKEN', 'https://gitlab.com/api/v4/user', { 'private-token': env.GITLAB_TOKEN ?? '' },
      (b) => ((b as { username?: string } | null)?.username ? `as ${(b as { username: string }).username}` : null));
  }
  return lines;
}
