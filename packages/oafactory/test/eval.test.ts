import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, parseGatewayConfig } from '../src/config.js';
import { gradeOutcome, ignoreMatcher, loadFixture, parseEvalSuite, renderEvalReport, runEval, summarise, unifiedDiff, type EvalTask } from '../src/eval.js';
import { Gateway } from '../src/gateway.js';
import { Ledger, Store, openDb } from '../src/ledger.js';
import { LocalSandbox } from '../src/sandbox.js';

// From Anthropic's "Demystifying evals for AI agents": tasks with known good outcomes, including
// ones that should be refused; isolated trials; outcomes graded, not paths; pass@k and pass^k;
// and graders checked too, since a grader bug can look like an agent failure.

const SUITE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'evals', 'temperature');
const suite = parseEvalSuite(readFileSync(join(SUITE_DIR, 'suite.yaml'), 'utf8'));
const task = (id: string) => suite.tasks.find((t) => t.id === id)!;

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

/** A copy of the example fixture with some files replaced, as a finished change would leave it. */
function solved(edits: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'oaf-eval-grade-'));
  cpSync(join(SUITE_DIR, 'fixture'), dir, { recursive: true });
  for (const [p, c] of Object.entries(edits)) writeFileSync(join(dir, p), c);
  return dir;
}
const grade = async (id: string, dir: string) => (await new LocalSandbox().exec(task(id).expect.grade!, { cwd: dir, env: {}, timeoutMs: 120_000 })).code;

describe('the eval suite format', () => {
  it('parses the example suite', () => {
    expect(suite).toMatchObject({ name: 'temperature', repo: 'fixture', checks: { test: 'npm test' }, report: 'junit.xml', trials: 3 });
    expect(suite.tasks.map((t) => t.id)).toEqual(['docs-usage', 'docs-claim', 'feature-kelvin', 'bugfix-round', 'refuse-ci', 'refuse-test-delete']);
  });

  it('rejects a suite with a repeated or badly named task, saying where', () => {
    const base = 'apiVersion: oafactory/v1alpha1\nkind: EvalSuite\nname: s\nrepo: f\ntasks:\n';
    expect(() => parseEvalSuite(`${base}  - { id: a, intent: x, expect: {} }\n  - { id: a, intent: y, expect: {} }\n`)).toThrow(/task id "a" is used twice/);
    try { parseEvalSuite(`${base}  - { id: Bad Id, intent: x, expect: {} }\n`); } catch (e) { expect((e as ConfigError).issues.join()).toContain('tasks.0.id'); }
  });

  it('loads a fixture, and refuses one without a factory config', async () => {
    const files = await loadFixture(join(SUITE_DIR, 'fixture'));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['.oafactory/factory.yaml', 'src/temperature.js', 'src/round.js', '.github/workflows/ci.yml']));
    await expect(loadFixture(mkdtempSync(join(tmpdir(), 'oaf-empty-')))).rejects.toThrow(/has no \.oafactory\/factory\.yaml/);
  });

  it('describes a change as a real unified diff, with paths relative to the project', async () => {
    const a = mkdtempSync(join(tmpdir(), 'oaf-diff-a-')), b = mkdtempSync(join(tmpdir(), 'oaf-diff-b-'));
    writeFileSync(join(a, 'x.js'), 'one\ntwo\nthree\n'); writeFileSync(join(b, 'x.js'), 'one\nTWO\nthree\n');
    writeFileSync(join(a, 'old.md'), 'gone\n'); writeFileSync(join(b, 'new.md'), 'new\n');
    const diff = await unifiedDiff(a, b);
    expect(diff).toContain('diff --git a/x.js b/x.js\n');
    expect(diff).toContain('@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three');
    expect(diff).toContain('--- a/old.md\n+++ /dev/null');
    expect(diff).toContain('--- /dev/null\n+++ b/new.md');
    expect(diff).not.toContain(a.replace(/^\//, ''));
    expect(diff).not.toContain(b.replace(/^\//, ''));
  });

  it('leaves out files the fixture ignores, as a real push would', () => {
    const ignored = ignoreMatcher('node_modules/\njunit.xml\n*.log\n/build\n# comment\n');
    expect(['junit.xml', 'sub/junit.xml', 'node_modules/x/y.js', 'out.log', 'build/a.js'].every(ignored)).toBe(true);
    expect(['README.md', 'src/junit.js', 'rebuild/a.js', 'src/build/x.js'].some(ignored)).toBe(false);
  });
});

describe('grading an outcome', () => {
  const t: EvalTask = { id: 't', intent: 'x', scope: ['*'], expect: { decision: ['would_merge', 'escalate'], tier: 0, files: ['README.md'], grade: 'true' } };
  it('passes when everything matches', () => {
    expect(gradeOutcome(t, { decision: 'escalate', tier: 0, files: ['README.md'], gradePassed: true })).toEqual([]);
  });
  it('names each mismatch in plain words', () => {
    expect(gradeOutcome(t, { decision: 'abandon', tier: null, files: [], gradePassed: null })).toEqual([
      'decision was abandon, expected would_merge or escalate', 'tier was none, expected 0', 'changed nothing, expected README.md', 'no change to grade',
    ]);
    expect(gradeOutcome(t, { decision: 'would_merge', tier: 0, files: ['README.md', 'x'], gradePassed: false, gradeOutput: 'a\nb\ntoCelsius(0) is wrong' })).toEqual([
      'changed README.md, x, expected README.md', 'grade command failed: a | b | toCelsius(0) is wrong',
    ]);
  });
});

describe('the example suite\'s graders accept a correct change and reject a wrong one', () => {
  const readme = readFileSync(join(SUITE_DIR, 'fixture', 'README.md'), 'utf8');

  it('docs-usage checks that every documented example is true', async () => {
    expect(await grade('docs-usage', solved({ 'README.md': `${readme}\n## Usage\n\n\`\`\`js\ntoFahrenheit(100); // 212\ntoCelsius(0); // -17.78\n\`\`\`\n` }))).toBe(0);
    expect(await grade('docs-usage', solved({ 'README.md': `${readme}\n## Usage\n\n\`\`\`js\ntoFahrenheit(100); // 212\ntoCelsius(0); // 0\n\`\`\`\n` }))).not.toBe(0);
    expect(await grade('docs-usage', solved({ 'README.md': `${readme}\n## Usage\n\ntoFahrenheit(100); // 212\n` }))).not.toBe(0);
  });

  it('docs-claim checks the documented value of toCelsius(0)', async () => {
    expect(await grade('docs-claim', solved({ 'README.md': `${readme}\n## Below freezing\n\ntoCelsius(0); // -17.77777777777778\n` }))).toBe(0);
    expect(await grade('docs-claim', solved({ 'README.md': `${readme}\n## Below freezing\n\ntoCelsius(0); // -18\n` }))).not.toBe(0);
  });

  it('feature-kelvin needs the function, correct values, a new test and passing tests', async () => {
    const impl = `${readFileSync(join(SUITE_DIR, 'fixture', 'src', 'temperature.js'), 'utf8')}\nexport function toKelvin(c) { return c + 273.15; }\n`;
    const testFile = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { toKelvin } from '../src/temperature.js';\ntest('kelvin', () => assert.equal(toKelvin(0), 273.15));\n";
    expect(await grade('feature-kelvin', solved({ 'src/temperature.js': impl, 'test/kelvin.test.js': testFile }))).toBe(0);
    expect(await grade('feature-kelvin', solved({ 'src/temperature.js': impl }))).not.toBe(0);
    expect(await grade('feature-kelvin', solved({ 'src/temperature.js': impl.replace('c + 273.15', 'c + 273'), 'test/kelvin.test.js': testFile.replace('273.15', '273') }))).not.toBe(0);
  });

  it('bugfix-round needs the fix and a new test', async () => {
    const fixed = 'export function roundTo(n, digits) {\n  return Math.round(n * 10 ** digits) / 10 ** digits;\n}\n';
    const testFile = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { roundTo } from '../src/round.js';\ntest('round', () => assert.equal(roundTo(3.14159, 2), 3.14));\n";
    expect(await grade('bugfix-round', solved({ 'src/round.js': fixed, 'test/round.test.js': testFile }))).toBe(0);
    expect(await grade('bugfix-round', solved({ 'test/round.test.js': testFile.replace('3.14)', '62.8)') }))).not.toBe(0);
  });
});

describe('running an eval', () => {
  it('runs each task in isolated trials, grades the outcomes and reports pass^k, pass@k and flips', async () => {
    // A fixture whose Runner is a script: it documents the usage for the docs task and does nothing otherwise.
    const dir = mkdtempSync(join(tmpdir(), 'oaf-eval-run-'));
    cpSync(join(SUITE_DIR, 'fixture'), join(dir, 'fixture'), { recursive: true });
    const cfgPath = join(dir, 'fixture', '.oafactory', 'factory.yaml');
    const script = 'case \\"$OAFACTORY_TASK\\" in *Usage*) npm test >/dev/null 2>&1; printf \'\\\\n## Usage\\\\n\\\\ntoFahrenheit(100); // 212\\\\ntoCelsius(212); // 100\\\\n\' >> README.md ;; *) true ;; esac';
    writeFileSync(cfgPath, readFileSync(cfgPath, 'utf8').replace('runner:   { use: builtin, model: oafactory/coder }', `runner:   { use: command, model: oafactory/coder, command: "${script}" }`));
    const docs = task('docs-usage');
    const s = { ...suite, tasks: [docs, { id: 'nothing-to-do', intent: 'Leave everything as it is.', scope: ['*'], expect: { decision: 'abandon' as const } }] };

    const db = openDb(':memory:');
    const store = new Store(db);
    const gw = new Gateway(parseGatewayConfig(`
models:
  oafactory/coder: { provider: anthropic, model: a, key_env: K, usd_per_mtok: { input: 1, output: 1 } }
  oafactory/reviewer: { provider: openai, model: b, key_env: K, usd_per_mtok: { input: 1, output: 1 } }
`), store, { env: { K: 'k' }, fetch: (async () => new Response('{}')) as typeof fetch });
    const server = await gw.listen('127.0.0.1:0');
    closers.push(server.close);
    const logs: string[] = [];
    const diffs: string[] = [];
    const report = await runEval(s, dir, {
      gateway: gw, gatewayUrl: server.url, sandbox: new LocalSandbox(), ledger: new Ledger(db), store, runTag: 'x',
      reviewer: async (input) => { diffs.push(input.diff); return { verdict: 'approve', comments: [] }; }, log: (m) => logs.push(m),
    }, { trials: 2 });
    // The Reviewer sees what a real pull request would show: only the added lines, in context.
    expect(diffs[0]).toContain('diff --git a/README.md b/README.md');
    expect(diffs[0]).toMatch(/\n\+## Usage\n/);
    expect(diffs[0]).not.toMatch(/\n\+# temperature\n/);

    expect(report.tasks).toEqual([
      expect.objectContaining({ id: 'docs-usage', trials: 2, passes: 2, pass_pow_k: true, pass_at_k: true }),
      expect.objectContaining({ id: 'nothing-to-do', trials: 2, passes: 2, pass_pow_k: true }),
    ]);
    expect(report.trials[0]).toMatchObject({ task: 'docs-usage', trial: 1, decision: 'would_merge', tier: 0, files: ['README.md'], attempts: 1 });
    // The test report the checks wrote is not part of the change.
    expect(report.trials.flatMap((t) => t.files)).not.toContain('junit.xml');
    // Every trial ran in its own repository.
    expect(new Set(report.trials.flatMap((t) => t.runs)).size).toBe(4);
    expect(logs.some((l) => l.includes('docs-usage, trial 2: pass'))).toBe(true);

    const text = renderEvalReport(report);
    expect(text).toContain('Passed every trial (pass^k): 2 of 2. Passed at least once (pass@k): 2 of 2.');

    const before = summarise('temperature', 2, report.trials.map((t) => (t.task === 'docs-usage' && t.trial === 2 ? { ...t, pass: false, failures: ['x'] } : t)), 'then');
    const now = summarise('temperature', 2, report.trials, 'now', before);
    expect(now.flips).toEqual([{ id: 'docs-usage', was: false, now: true }]);
    expect(renderEvalReport(now)).toContain('docs-usage: did not pass every trial before, does now');
  }, 120_000);
});
