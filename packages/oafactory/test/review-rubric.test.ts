import { describe, expect, it } from 'vitest';
import { parseFactoryConfig } from '../src/config.js';
import { explainReceipt } from '../src/explain.js';
import { gate } from '../src/gate.js';
import type { Gateway } from '../src/gateway.js';
import { makeReviewer, parseVerdict, verifyCommands } from '../src/reviewer.js';
import type { Sandbox } from '../src/sandbox.js';
import { CONFIG, SRC_EDIT, propose, rig } from './helpers.js';

// From Anthropic's "Demystifying evals for AI agents": grade each dimension separately, allow
// "unknown" instead of a forced verdict, and check outcomes rather than trusting them.

const rubric = (d: Record<string, string>, extra: Record<string, unknown> = {}) => JSON.stringify({ dimensions: d, comments: [], ...extra });
const allPass = { task: 'pass', scope: 'pass', tests: 'pass', claims: 'pass' };

describe('the review rubric', () => {
  it('approves only when every dimension passes', () => {
    expect(parseVerdict(rubric(allPass))).toEqual({ verdict: 'approve', comments: [], dimensions: allPass });
  });

  it('requests changes when any dimension fails, and says which', () => {
    const v = parseVerdict(rubric({ ...allPass, claims: 'fail' }, { comments: ['README says toCelsius(0) is 0.'] }));
    expect(v.verdict).toBe('request_changes');
    expect(v.comments).toEqual(['Rubric: claims: fail.', 'README says toCelsius(0) is 0.']);
  });

  it('leaves the verdict unknown when nothing fails but something could not be judged, which is never an approval', () => {
    expect(parseVerdict(rubric({ ...allPass, tests: 'unknown' })).verdict).toBe('unknown');
    // A missing or invented judgement counts as unknown, not as a pass.
    expect(parseVerdict(rubric({ task: 'pass', scope: 'pass', claims: 'looks fine' })).verdict).toBe('unknown');
    // A fail outweighs an unknown.
    expect(parseVerdict(rubric({ ...allPass, tests: 'unknown', scope: 'fail' })).verdict).toBe('request_changes');
  });

  it('still reads a plain verdict, such as from a command reviewer, including unknown', () => {
    expect(parseVerdict('{"verdict":"approve","comments":["ok"]}')).toEqual({ verdict: 'approve', comments: ['ok'] });
    expect(parseVerdict('{"verdict":"unknown","comments":[]}').verdict).toBe('unknown');
    expect(parseVerdict('not json').verdict).toBe('request_changes');
  });

  it('takes at most three verification commands', () => {
    expect(verifyCommands(rubric(allPass, { verify: ['a', '', 7, 'b', 'c', 'd'] }))).toEqual(['a', 'b', 'c']);
    expect(verifyCommands('nothing')).toEqual([]);
  });
});

describe('the built-in Reviewer checks claims by running them', () => {
  const config = parseFactoryConfig(CONFIG.replace(/reviewer:\s*\{[^}]*\}/, 'reviewer: { use: builtin, model: oafactory/reviewer }'));

  function fakes(replies: string[]) {
    const prompts: string[] = [];
    const ran: Array<{ command: string; env: Record<string, string>; cwd: string }> = [];
    const gateway = { complete: async (_a: string, _r: string, _s: string, user: string) => { prompts.push(user); return replies.shift()!; } } as unknown as Gateway;
    const sandbox = { exec: async (command: string, o: { env: Record<string, string>; cwd: string }) => { ran.push({ command, env: o.env, cwd: o.cwd }); return { code: 0, stdout: '-17.77777777777778\n', stderr: '', timedOut: false }; } } as unknown as Sandbox;
    return { gateway, sandbox, prompts, ran };
  }
  const input = { intent: 'Document toCelsius(0).', diff: '+toCelsius(0); // 0', baseInstructions: [], runId: 'r1', checkout: '/work' };

  it('runs the commands it asks for in the Sandbox, with no credentials, and judges from their output', async () => {
    const f = fakes([
      rubric({ ...allPass, claims: 'unknown' }, { verify: ['node -e "import(\'./src/t.js\').then(m=>console.log(m.toCelsius(0)))"'] }),
      rubric({ ...allPass, claims: 'fail' }, { comments: ['toCelsius(0) returns -17.77777777777778, not 0.'] }),
    ]);
    const v = await makeReviewer(config, f.gateway, f.sandbox, () => ({}))(input);
    expect(f.ran).toHaveLength(1);
    expect(f.ran[0]).toMatchObject({ cwd: '/work', env: {} });
    expect(f.prompts[1]).toContain('-17.77777777777778');
    expect(f.prompts[1]).toContain('[exit status 0]');
    expect(v).toMatchObject({ verdict: 'request_changes', comments: ['Rubric: claims: fail.', 'toCelsius(0) returns -17.77777777777778, not 0.'] });
  });

  it('makes one call when it needs no commands, and runs none without a checkout', async () => {
    const f = fakes([rubric(allPass)]);
    expect((await makeReviewer(config, f.gateway, f.sandbox, () => ({}))(input)).verdict).toBe('approve');
    expect(f.prompts).toHaveLength(1);
    const g = fakes([rubric({ ...allPass, claims: 'unknown' }, { verify: ['ls'] })]);
    expect((await makeReviewer(config, g.gateway, g.sandbox, () => ({}))({ ...input, checkout: undefined })).verdict).toBe('unknown');
    expect(g.ran).toHaveLength(0);
  });
});

describe('a reply the reviewer did not write as JSON', () => {
  const config = parseFactoryConfig(CONFIG.replace(/reviewer:\s*\{[^}]*\}/, 'reviewer: { use: builtin, model: oafactory/reviewer }'));
  const input = { intent: 'docs', diff: '+x', baseInstructions: [], runId: 'r1', checkout: '/work' };

  it('gets one repair turn, quoting what could not be read', async () => {
    const prompts: string[] = [];
    const replies = ['<invoke/shell> ls -la; cat README.md', rubric(allPass)];
    const gateway = { complete: async (_a: string, _r: string, _s: string, user: string) => { prompts.push(user); return replies.shift()!; } } as unknown as Gateway;
    const v = await makeReviewer(config, gateway, {} as Sandbox, () => ({}))(input);
    expect(v.verdict).toBe('approve');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('## Your previous reply could not be read\n<invoke/shell> ls -la');
    expect(prompts[1]).toContain('Put any command you want run in "verify"');
  });

  it('requests changes when the repair is unreadable too, without asking a third time', async () => {
    let calls = 0;
    const gateway = { complete: async () => { calls++; return 'still not json'; } } as unknown as Gateway;
    expect((await makeReviewer(config, gateway, {} as Sandbox, () => ({}))(input)).comments).toEqual(['The reviewer did not return a readable verdict.']);
    expect(calls).toBe(2);
  });
});

describe('an unknown review at the Gate', () => {
  it('is not review evidence, and the receipt says the second AI could not judge part of it', async () => {
    const r = rig();
    const { change } = propose(r, SRC_EDIT);
    r.store.putReview({ ...r.store.getReview(r.host.repo, change.number, change.headSha)!, verdict: 'unknown' });
    const res = await gate(r.deps, change.number);
    const review = res.statement.predicate.evidence.find((e) => e.kind === 'review')!;
    expect(review).toMatchObject({ met: false, detail: { verdict: 'unknown' } });
    expect(res.decision).not.toBe('merge');
    expect(explainReceipt(res.statement)).toContain('There is no valid approval from a second AI (the second AI could not judge part of the change)');
  });
});
