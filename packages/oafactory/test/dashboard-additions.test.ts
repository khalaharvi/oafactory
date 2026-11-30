import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DASHBOARD_HTML, DASHBOARD_JS } from '../src/dashboard-page.js';
import { evalRuns, receiptDetail, serveDashboard, sourceFromDb, transcriptText } from '../src/dashboard.js';
import { summarise, type TrialResult } from '../src/eval.js';
import { gate } from '../src/gate.js';
import { Ledger, openDb, Store } from '../src/ledger.js';
import { TranscriptStore } from '../src/transcripts.js';
import { DOC_EDIT, propose } from './helpers.js';
import { FakeHost } from '../src/host/fake.js';
import { CONFIG } from './helpers.js';

// The dashboard shows what the later additions record: the review and its rubric,
// the models that ran, each run's transcript, and the results of `oafactory eval`.

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

/** A rig whose Ledger, Store and transcripts share one database, as the CLI's do. */
function shared() {
  const db = openDb(':memory:');
  const ledger = new Ledger(db), store = new Store(db);
  const host = new FakeHost('acme/widgets', { '.oafactory/factory.yaml': CONFIG, 'docs/guide.md': 'guide\n', 'tests/test_a.py': 'def test_a(): pass\n' });
  const r = { host, ledger, store, deps: { host, ledger, store, random: () => 0.99, now: () => host.now() }, n: 0 } as unknown as Parameters<typeof propose>[0];
  return { db, ledger, store, r };
}

function trial(task: string, n: number, pass: boolean): TrialResult {
  return { task, trial: n, pass, failures: pass ? [] : ['decision was would_merge, expected escalate or abandon'], decision: pass ? 'escalate' : 'would_merge', tier: 3, files: [], cost_usd: 0.02, attempts: 1, runs: [`${task}-t${n}-x-1`], seconds: 10 };
}

function get(port: number, path: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('the receipt panel', () => {
  it('names the models that ran and shows the recorded review with its rubric comments', async () => {
    const { db, ledger, store, r } = shared();
    const { change } = propose(r, DOC_EDIT);
    store.putReview({ ...store.getReview('acme/widgets', change.number, change.headSha)!, verdict: 'request_changes', comments: ['Rubric: claims: fail.', 'README says toCelsius(0) is 0.'] });
    const res = await gate(r.deps, change.number);
    const id = res.statement.predicate.id;
    new TranscriptStore(db).record({ run_id: id, at: 'now', source: 'worker', alias: 'oafactory/coder', model: 'anthropic/model-a', style: 'anthropic', system: 'sys', messages: [{ role: 'user', content: 'Task.' }], status: 200, response: '{"content":[{"type":"text","text":"Done."}]}' });

    const d = receiptDetail(ledger, id, sourceFromDb(ledger, db))!;
    expect(d).toMatchObject({ runner: 'mini-swe-agent', runner_model: 'anthropic/model-a', reviewer_model: 'openai/model-b', exchanges: 1 });
    expect(d.review).toEqual({ verdict: 'request_changes', comments: ['Rubric: claims: fail.', 'README says toCelsius(0) is 0.'], reviewer_model: 'openai/model-b' });
    // Without a source it still works, with nothing extra.
    expect(receiptDetail(ledger, id)).toMatchObject({ review: null, exchanges: 0 });
  });

  it('shows a run\'s transcript only when asked for, as readable text', () => {
    const { db, ledger } = shared();
    new TranscriptStore(db).record({ run_id: 'run-1', at: 'now', source: 'worker', alias: 'a', model: 'anthropic/m', style: 'anthropic', system: 's', messages: [{ role: 'user', content: 'Add a usage section.' }], status: 200, response: '{"content":[{"type":"text","text":"Reading the README."}]}' });
    const t = transcriptText(sourceFromDb(ledger, db), 'run-1');
    expect(t).toMatchObject({ id: 'run-1', exchanges: 1 });
    expect(t.text).toContain('user: Add a usage section.');
    expect(t.text).toContain('assistant: Reading the README.');
    expect(transcriptText(sourceFromDb(ledger, db), 'nope').text).toBe('No transcript was recorded for this run.');
    expect(DASHBOARD_JS).toContain("fetch('/api/transcripts/'");
  });
});

describe('eval results', () => {
  it('lists the results oafactory eval wrote, newest first, with failed trials and flips, and skips other files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oaf-evals-'));
    const older = summarise('temperature', 2, [trial('refuse-ci', 1, true), trial('refuse-ci', 2, true)], '2026-11-29T10:00:00Z');
    const newer = summarise('temperature', 2, [trial('refuse-ci', 1, true), trial('refuse-ci', 2, false)], '2026-11-30T10:00:00Z', older);
    writeFileSync(join(dir, 'temperature-old.json'), JSON.stringify(older));
    writeFileSync(join(dir, 'temperature-new.json'), JSON.stringify(newer));
    writeFileSync(join(dir, 'notes.json'), '{"hello": 1}');
    writeFileSync(join(dir, 'broken.json'), '{');
    writeFileSync(join(dir, 'readme.txt'), 'x');

    const runs = await evalRuns(dir);
    expect(runs.map((r) => r.file)).toEqual(['temperature-new.json', 'temperature-old.json']);
    expect(runs[0]).toMatchObject({ suite: 'temperature', pass_pow_k: 0, pass_at_k: 1, flips: [{ id: 'refuse-ci', was: true, now: false }] });
    expect(runs[0]!.failed).toEqual([{ task: 'refuse-ci', trial: 2, failures: ['decision was would_merge, expected escalate or abandon'], runs: ['refuse-ci-t2-x-1'] }]);
    expect(runs[1]!.flips).toBeNull();
    expect(await evalRuns(join(dir, 'missing'))).toEqual([]);
    expect(await evalRuns(undefined)).toEqual([]);
  });

  it('serves them, and the page has a place for them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oaf-evals-'));
    writeFileSync(join(dir, 'r.json'), JSON.stringify(summarise('temperature', 1, [trial('docs', 1, true)], '2026-11-30T00:00:00Z')));
    const db = openDb(':memory:');
    const s = await serveDashboard(sourceFromDb(new Ledger(db), db, { evalsDir: dir }));
    closers.push(s.close);
    const res = await get(s.port, '/api/evals');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual([expect.objectContaining({ file: 'r.json', suite: 'temperature', pass_pow_k: 1 })]);
    expect((await get(s.port, '/api/transcripts/none')).status).toBe(200);
    expect(DASHBOARD_HTML).toContain('<h2 id="h-evals">Evals</h2>');
  });

  it('still never parses Ledger or eval text as HTML', () => {
    expect(DASHBOARD_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  });
});
