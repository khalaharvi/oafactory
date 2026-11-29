import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENV_VARS, checkEnv, enclosingRepo, envFilePath, envTemplate, initEnvFile, loadEnvFile } from '../src/envfile.js';

const dir = () => mkdtempSync(join(tmpdir(), 'oaf-env-'));
const KEY = 'sk-ant-api03-secret-value-that-must-never-be-printed';

describe('the env file template', () => {
  it('names every variable, with empty values and where to get each key', () => {
    const t = envTemplate();
    for (const v of ENV_VARS) expect(t).toMatch(new RegExp(`^${v.name}=$`, 'm'));
    expect(t).toContain('console.anthropic.com');
    expect(t).toContain('outside every repository');
  });

  it('defaults to ~/.oafactory/.env and can be moved with OAFACTORY_ENV_FILE', () => {
    expect(envFilePath({})).toMatch(/\.oafactory[/\\]\.env$/);
    expect(envFilePath({ OAFACTORY_ENV_FILE: '/x/y.env' })).toBe('/x/y.env');
  });
});

describe('oafactory env init', () => {
  it('writes the template readable only by its owner', () => {
    const path = join(dir(), 'conf', '.env');
    const r = initEnvFile(path);
    expect(r.created).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(envTemplate());
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('never overwrites a value, and adds only the names a file lacks', () => {
    const path = join(dir(), '.env');
    writeFileSync(path, `ANTHROPIC_API_KEY=${KEY}\n`, { mode: 0o600 });
    const r = initEnvFile(path);
    expect(r.created).toBe(false);
    expect(r.added).not.toContain('ANTHROPIC_API_KEY');
    expect(r.added).toContain('OPENAI_API_KEY');
    const text = readFileSync(path, 'utf8');
    expect(text.startsWith(`ANTHROPIC_API_KEY=${KEY}\n`)).toBe(true);
    expect(initEnvFile(path).added).toEqual([]);
  });
});

describe('loading the env file', () => {
  it('fills in what the shell does not set, and the shell wins', () => {
    const path = join(dir(), '.env');
    writeFileSync(path, `ANTHROPIC_API_KEY=${KEY}\nOPENAI_API_KEY="from-file"\nGITLAB_TOKEN=\n# a comment\n`, { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { OPENAI_API_KEY: 'from-shell' };
    const r = loadEnvFile(path, env);
    expect(r.found).toBe(true);
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
    expect(env.OPENAI_API_KEY).toBe('from-shell');
    expect(env.GITLAB_TOKEN).toBeUndefined();
    expect(r.loaded).toEqual(['ANTHROPIC_API_KEY']);
    expect(r.shell).toEqual(['OPENAI_API_KEY']);
  });

  it('is fine when there is no file', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(loadEnvFile(join(dir(), 'none.env'), env)).toMatchObject({ found: false, loaded: [] });
    expect(env).toEqual({});
  });

  it('warns when other users can read the file', () => {
    if (process.platform === 'win32') return;
    const path = join(dir(), '.env');
    writeFileSync(path, 'OAFACTORY_LEDGER=/tmp/l.db\n');
    chmodSync(path, 0o644);
    expect(loadEnvFile(path, {}).warnings.join('\n')).toContain(`chmod 600 ${path}`);
  });

  it('warns when the file sits inside a git repository, where it could be committed', () => {
    const root = dir();
    mkdirSync(join(root, '.git'));
    const path = join(root, 'app', '.env');
    mkdirSync(join(root, 'app'));
    writeFileSync(path, 'OAFACTORY_LEDGER=/tmp/l.db\n', { mode: 0o600 });
    expect(enclosingRepo(path)).toBe(root);
    expect(loadEnvFile(path, {}).warnings.join('\n')).toContain('inside the git repository');
  });
});

describe('oafactory env check', () => {
  const load = { path: '/x/.env', found: true, loaded: ['ANTHROPIC_API_KEY'], shell: [], warnings: [] };

  it('says what is set and where from, and never shows a secret', async () => {
    const lines = await checkEnv({ env: { ANTHROPIC_API_KEY: KEY, OAFACTORY_LEDGER: '/tmp/l.db' }, load });
    const text = JSON.stringify(lines);
    expect(text).not.toContain(KEY);
    expect(lines.find((l) => l.name === 'ANTHROPIC_API_KEY')).toMatchObject({ status: 'unchecked', note: expect.stringContaining('from the env file') });
    expect(lines.find((l) => l.name === 'OPENAI_API_KEY')!.status).toBe('missing');
    // Paths and image names are not secrets and are shown.
    expect(lines.find((l) => l.name === 'OAFACTORY_LEDGER')!.note).toContain('/tmp/l.db');
  });

  it('flags role tokens that are not three distinct credentials', async () => {
    const lines = await checkEnv({ env: { OAFACTORY_HARNESS_TOKEN: 'same', OAFACTORY_GATE_TOKEN: 'same', OAFACTORY_WATCHER_TOKEN: 'other' }, load });
    expect(lines.filter((l) => l.status === 'problem').map((l) => l.name)).toEqual(['OAFACTORY_HARNESS_TOKEN', 'OAFACTORY_GATE_TOKEN', 'OAFACTORY_WATCHER_TOKEN']);
  });

  it('recognises a subscription login token given as an Anthropic API key', async () => {
    const lines = await checkEnv({ env: { ANTHROPIC_API_KEY: 'sk-ant-oat01-xyz' }, load });
    expect(lines.find((l) => l.name === 'ANTHROPIC_API_KEY')).toMatchObject({ status: 'problem', note: expect.stringContaining('not an API key') });
  });

  it('with --live, tries each credential against its own service only', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init!.headers as Record<string, string> });
      if (url.includes('openai')) return new Response('{}', { status: 401 });
      if (url.includes('/repos/')) return new Response(JSON.stringify({ permissions: { push: true } }));
      if (url.includes('gitlab')) return new Response(JSON.stringify({ username: 'kh' }));
      return new Response('{}');
    }) as typeof fetch;
    const env = { ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: 'sk-openai', OAFACTORY_HARNESS_TOKEN: 'a', OAFACTORY_GATE_TOKEN: 'b', OAFACTORY_WATCHER_TOKEN: 'glpat-c', GITLAB_TOKEN: 'glpat-d' };
    const lines = await checkEnv({ env, load, live: true, repo: 'acme/widgets', fetch: fake });
    const by = (n: string) => lines.find((l) => l.name === n)!;
    expect(by('ANTHROPIC_API_KEY').status).toBe('ok');
    expect(by('OPENAI_API_KEY')).toMatchObject({ status: 'problem', note: expect.stringContaining('rejected with 401') });
    expect(by('OAFACTORY_GATE_TOKEN').note).toContain('can write to acme/widgets');
    expect(by('OAFACTORY_WATCHER_TOKEN').note).toContain('GitLab, as kh');
    expect(by('GITLAB_TOKEN').note).toContain('as kh');
    // Each secret goes only to the service it belongs to.
    for (const c of calls) {
      const sent = JSON.stringify(c.headers);
      if (sent.includes(KEY)) expect(c.url).toBe('https://api.anthropic.com/v1/models');
      if (sent.includes('sk-openai')) expect(c.url).toBe('https://api.openai.com/v1/models');
      if (sent.includes('glpat-')) expect(c.url.startsWith('https://gitlab.com/')).toBe(true);
    }
    expect(JSON.stringify(lines)).not.toContain(KEY);
  });

  it('skips the live check for anything already known to be wrong', async () => {
    let called = 0;
    const fake = (async () => { called++; return new Response('{}'); }) as typeof fetch;
    await checkEnv({ env: { ANTHROPIC_API_KEY: 'sk-ant-oat01-xyz' }, load, live: true, fetch: fake });
    expect(called).toBe(0);
  });

  it('tries once more after a network error, and names the cause if it fails again', async () => {
    let n = 0;
    const flaky = (async () => { n++; if (n === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } }); return new Response('{}'); }) as typeof fetch;
    const ok = await checkEnv({ env: { ANTHROPIC_API_KEY: KEY }, load, live: true, fetch: flaky });
    expect(ok.find((l) => l.name === 'ANTHROPIC_API_KEY')!.status).toBe('ok');
    const down = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ETIMEDOUT' } }); }) as typeof fetch;
    const bad = await checkEnv({ env: { ANTHROPIC_API_KEY: KEY }, load, live: true, fetch: down });
    expect(bad.find((l) => l.name === 'ANTHROPIC_API_KEY')!.note).toContain('could not reach api.anthropic.com: fetch failed (ETIMEDOUT)');
  });
});
