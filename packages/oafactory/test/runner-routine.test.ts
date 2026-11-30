import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOLS, runAgent, runTool } from '../src/agent.js';
import { gate } from '../src/gate.js';
import { retryFeedback } from '../src/harness.js';
import { DOC_EDIT, SRC_EDIT, propose, rig } from './helpers.js';

// From the research review: Anthropic's "Effective harnesses for long-running agents" (run the
// tests before starting, verify before finishing) and "Writing effective tools for agents"
// (return only what matters: search instead of reading whole files).

function project() {
  const cwd = mkdtempSync(join(tmpdir(), 'oaf-routine-'));
  mkdirSync(join(cwd, 'src'));
  writeFileSync(join(cwd, 'src', 'temperature.js'), 'export const toFahrenheit = (c) => c * 9 / 5 + 32;\nexport const toCelsius = (f) => (f - 32) * 5 / 9;\n');
  writeFileSync(join(cwd, 'README.md'), '# temperature\n\nCall toFahrenheit(100).\n');
  writeFileSync(join(cwd, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x74, 0x6f, 0x46]));
  return cwd;
}

/** A scripted model: each entry is one turn's tool calls. Records every request body. */
function scripted(turns: Array<Array<{ name: string; input: Record<string, unknown> }>>) {
  const bodies: Array<{ system?: string; tools?: Array<{ name: string }> }> = [];
  let i = 0;
  const fetchStub = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init!.body)));
    const calls = turns[i++] ?? [];
    return new Response(JSON.stringify({ content: calls.map((c, n) => ({ type: 'tool_use', id: `t${i}-${n}`, name: c.name, input: c.input })) }));
  }) as typeof fetch;
  return { fetchStub, bodies };
}

describe('the built-in Runner\'s routine', () => {
  it('is told to run the tests before changing anything, to check every claim, and to verify after its last edit', async () => {
    const m = scripted([[{ name: 'finish', input: { summary: 'nothing to do' } }]]);
    await runAgent({ task: 't', model: 'm', gatewayUrl: 'http://gw', key: 'k', style: 'anthropic', cwd: project(), fetch: m.fetchStub });
    const system = m.bodies[0]!.system!;
    expect(system).toContain('run them once before changing anything');
    expect(system).toContain('Check every claim you write');
    expect(system).toContain('After your last edit, run the tests again');
    expect(m.bodies[0]!.tools!.map((t) => t.name)).toContain('search_files');
  });

  it('adds the agent\'s verification to its summary', async () => {
    const m = scripted([[{ name: 'finish', input: { summary: 'Documented it.', verification: 'npm test: 3 passed' } }]]);
    const res = await runAgent({ task: 't', model: 'm', gatewayUrl: 'http://gw', key: 'k', style: 'anthropic', cwd: project(), fetch: m.fetchStub });
    expect(res.summary).toBe('Documented it.\n\nVerification: npm test: 3 passed');
  });

  it('notes in its log, never as evidence, a finish with nothing run after the last edit', async () => {
    const logs: string[] = [];
    const edit = { name: 'write_file', input: { path: 'NOTES.md', content: 'x' } };
    const unverified = scripted([[edit], [{ name: 'finish', input: { summary: 'done' } }]]);
    await runAgent({ task: 't', model: 'm', gatewayUrl: 'http://gw', key: 'k', style: 'anthropic', cwd: project(), fetch: unverified.fetchStub, log: (l) => logs.push(l) });
    expect(logs).toContain('finished without running anything after the last edit');

    logs.length = 0;
    const verified = scripted([[edit], [{ name: 'run_command', input: { command: 'true' } }], [{ name: 'finish', input: { summary: 'done' } }]]);
    await runAgent({ task: 't', model: 'm', gatewayUrl: 'http://gw', key: 'k', style: 'anthropic', cwd: project(), fetch: verified.fetchStub, log: (l) => logs.push(l) });
    expect(logs).not.toContain('finished without running anything after the last edit');
  });
});

describe('search_files', () => {
  it('returns matching lines with their path and line number', async () => {
    const cwd = project();
    expect(await runTool(cwd, 'search_files', { pattern: 'toFahrenheit' })).toBe('README.md:3: Call toFahrenheit(100).\nsrc/temperature.js:1: export const toFahrenheit = (c) => c * 9 / 5 + 32;');
    expect(await runTool(cwd, 'search_files', { pattern: 'toFahrenheit', path: 'src' })).toBe('src/temperature.js:1: export const toFahrenheit = (c) => c * 9 / 5 + 32;');
    expect(await runTool(cwd, 'search_files', { pattern: 'to(F|C)\\w+ =', regex: true, path: 'src/temperature.js' })).toContain('src/temperature.js:2:');
  });

  it('skips binary files, reports no matches plainly, and refuses a bad pattern or a path outside the project', async () => {
    const cwd = project();
    expect(await runTool(cwd, 'search_files', { pattern: 'toF' })).not.toContain('logo.png');
    expect(await runTool(cwd, 'search_files', { pattern: 'nothing like this' })).toBe('no matches');
    expect(await runTool(cwd, 'search_files', { pattern: '(', regex: true })).toMatch(/^error: pattern is not a valid regular expression/);
    expect(await runTool(cwd, 'search_files', { pattern: 'x', path: '../..' })).toMatch(/^error: path .* is outside the project/);
    expect(await runTool(cwd, 'search_files', { pattern: '' })).toBe('error: pattern must be a non-empty string');
  });

  it('caps the matches and says how to narrow the search', async () => {
    const cwd = project();
    writeFileSync(join(cwd, 'big.txt'), Array.from({ length: 250 }, (_, i) => `match ${i}`).join('\n'));
    const out = await runTool(cwd, 'search_files', { pattern: 'match' });
    expect(out.split('\n').filter((l) => l.startsWith('big.txt:'))).toHaveLength(200);
    expect(out).toContain('[50 more matches not shown; narrow the pattern or the path]');
  });

  it('is described as a tool the model can call', () => {
    expect(TOOLS.find((t) => t.name === 'search_files')!.schema).toMatchObject({ required: ['pattern'] });
  });
});

describe('feedback for the next attempt', () => {
  it('names what the Gate needed, the failed checks and the reviewer\'s comments, from the receipt', async () => {
    const r = rig();
    const { change } = propose(r, SRC_EDIT, { checks: false, review: 'request_changes' });
    r.store.putReview({ ...r.store.getReview(r.host.repo, change.number, change.headSha)!, comments: ['The README example for toCelsius(0) is wrong: it returns -17.77777777777778.'] });
    const res = await gate(r.deps, change.number);
    const text = retryFeedback(res.statement.predicate, r.store.getReview(r.host.repo, change.number, change.headSha), 1, change.number)!;
    expect(text).toContain(`Attempt 1 (change #${change.number}) was not accepted. The Gate's reason:`);
    expect(text).toMatch(/What the Gate needed and did not get:\n- checks: \w+ \w+/);
    expect(text).toContain('- review');
    expect(text).toContain('- The README example for toCelsius(0) is wrong: it returns -17.77777777777778.');
    expect(text).toContain('starts again from the base branch');
  });

  it('tells the Runner which checks failed and not to touch existing tests', async () => {
    const r = rig();
    const { change } = propose(r, SRC_EDIT);
    r.host.setCheck(change.headSha, 'test', 'failure');
    const res = await gate(r.deps, change.number);
    const text = retryFeedback(res.statement.predicate, undefined, 2, change.number)!;
    expect(text).toContain('Failed checks: test.');
    expect(text).toContain('do not edit or skip existing tests');
  });

  it('starts no new attempt when nothing is the Runner\'s to fix', async () => {
    const r = rig();
    const { change } = propose(r, DOC_EDIT, { review: false });
    const res = await gate(r.deps, change.number);
    expect(retryFeedback(res.statement.predicate, undefined, 1, change.number)).toBeNull();
  });

  it('starts no new attempt for a Tier 3 change, which always goes to a person', async () => {
    const r = rig();
    const { change } = propose(r, { '.github/workflows/ci.yml': 'on: push\n' });
    r.host.setCheck(change.headSha, 'test', 'failure');
    const res = await gate(r.deps, change.number);
    expect(res.statement.predicate.tier.value).toBe(3);
    expect(retryFeedback(res.statement.predicate, undefined, 1, change.number)).toBeNull();
  });
});
