import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkEnv, envTemplate, gitIgnoreState, loadEnvFile, loadProjectEnv, mergeLoads } from '../src/envfile.js';

// A project may keep its credentials in .env, as long as git ignores it; the repository checks in
// .env.example instead. A .env git would commit is never loaded.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const KEY = 'sk-ant-api03-project-secret';

function repo(gitignore?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'oaf-envrepo-'));
  execFileSync('git', ['init', '-q', dir]);
  if (gitignore !== undefined) writeFileSync(join(dir, '.gitignore'), gitignore);
  writeFileSync(join(dir, '.env'), `ANTHROPIC_API_KEY=${KEY}\nOAFACTORY_SANDBOX_IMAGE=from-project\n`, { mode: 0o600 });
  return dir;
}

describe('the repository\'s own template', () => {
  it('checks in .env.example, which is exactly what `oafactory env init` writes', () => {
    expect(readFileSync(join(ROOT, '.env.example'), 'utf8')).toBe(envTemplate());
  });

  it('ignores .env files and keeps .env.example', () => {
    expect(gitIgnoreState(join(ROOT, '.env'))).toBe('ignored');
    expect(gitIgnoreState(join(ROOT, '.env.local'))).toBe('ignored');
    expect(gitIgnoreState(join(ROOT, '.env.example'))).toBe('not-ignored');
  });
});

describe('a project .env', () => {
  it('is loaded when git ignores it, without a warning about being in a repository', () => {
    const env: NodeJS.ProcessEnv = {};
    const r = loadProjectEnv(repo('.env\n'), env);
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
    expect(r.warnings).toEqual([]);
  });

  it('is never loaded when git would commit it, and says how to fix that', () => {
    const env: NodeJS.ProcessEnv = {};
    const dir = repo('');
    const r = loadProjectEnv(dir, env);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(r.found).toBe(true);
    expect(r.warnings.join()).toContain('was not loaded: git does not ignore it');
    expect(r.warnings.join()).toContain('.env.example');
  });

  it('is never loaded when it is tracked, even if .gitignore names it now', () => {
    const dir = repo('');
    execFileSync('git', ['-C', dir, 'add', '-f', '.env']);
    writeFileSync(join(dir, '.gitignore'), '.env\n');
    const env: NodeJS.ProcessEnv = {};
    loadProjectEnv(dir, env);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('is loaded outside any git repository, where it cannot be committed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oaf-norepo-'));
    writeFileSync(join(dir, '.env'), 'OAFACTORY_LEDGER=/tmp/x.db\n', { mode: 0o600 });
    const env: NodeJS.ProcessEnv = {};
    loadProjectEnv(dir, env, () => 'no-repo');
    expect(env.OAFACTORY_LEDGER).toBe('/tmp/x.db');
  });

  it('wins over ~/.oafactory/.env, the shell wins over both, and check says where each value came from', async () => {
    const project = repo('.env\n');
    const homeEnv = join(mkdtempSync(join(tmpdir(), 'oaf-home-')), '.env');
    writeFileSync(homeEnv, 'OAFACTORY_SANDBOX_IMAGE=from-home\nOAFACTORY_LEDGER=/home/ledger.db\nOPENAI_API_KEY=from-home\n', { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { OPENAI_API_KEY: 'from-shell' };
    const merged = mergeLoads([loadProjectEnv(project, env), loadEnvFile(homeEnv, env)]);
    expect(env).toMatchObject({ OAFACTORY_SANDBOX_IMAGE: 'from-project', OAFACTORY_LEDGER: '/home/ledger.db', OPENAI_API_KEY: 'from-shell', ANTHROPIC_API_KEY: KEY });
    expect(merged.sources).toMatchObject({ OAFACTORY_SANDBOX_IMAGE: join(project, '.env'), OAFACTORY_LEDGER: homeEnv });
    const lines = await checkEnv({ env, load: merged });
    expect(lines.find((l) => l.name === 'ANTHROPIC_API_KEY')!.note).toContain(`from ${join(project, '.env')}`);
    expect(lines.find((l) => l.name === 'OAFACTORY_LEDGER')!.note).toContain(`from ${homeEnv}`);
    expect(lines.find((l) => l.name === 'OPENAI_API_KEY')!.note).toContain('from the shell');
    expect(JSON.stringify(lines)).not.toContain(KEY);
  });
});
