import { afterEach, describe, expect, it } from 'vitest';
import { parseGatewayConfig } from '../src/config.js';
import { Gateway } from '../src/gateway.js';
import { openDb, Store } from '../src/ledger.js';
import { TranscriptStore, renderTranscript, replyFromResponse } from '../src/transcripts.js';

const GW = parseGatewayConfig(`
models:
  oafactory/coder: { provider: anthropic, model: real-coder, key_env: K1, usd_per_mtok: { input: 1, output: 1 } }
  oafactory/reviewer: { provider: openai, model: real-reviewer, key_env: K2, usd_per_mtok: { input: 1, output: 1 } }
`);
const PROVIDER_KEY = 'sk-provider-secret-must-not-be-recorded';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

function setup(reply: (body: Record<string, unknown>) => Response) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const transcripts = new TranscriptStore(db);
  const fetch = (async (_url: string, init?: RequestInit) => reply(JSON.parse(String(init!.body)) as Record<string, unknown>)) as typeof globalThis.fetch;
  const gw = new Gateway(GW, store, { env: { K1: PROVIDER_KEY, K2: PROVIDER_KEY }, fetch, transcripts, retryDelaysMs: [0, 0] });
  return { gw, transcripts, db };
}

const anthropicReply = (text: string, tool?: { name: string; input: unknown }) => new Response(JSON.stringify({
  content: [{ type: 'text', text }, ...(tool ? [{ type: 'tool_use', id: 't1', ...tool }] : [])], usage: { input_tokens: 10, output_tokens: 5 },
}));

describe('Gateway transcripts', () => {
  it('records each Worker exchange, storing only the messages new since the previous request', async () => {
    const { gw, transcripts } = setup(() => anthropicReply('Looking at the README.', { name: 'read_file', input: { path: 'README.md' } }));
    const server = await gw.listen('127.0.0.1:0');
    closers.push(server.close);
    const key = gw.issueKey('run-1', 5);
    const send = (messages: unknown[]) => fetch(`${server.url}/v1/messages`, {
      method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'oafactory/coder', max_tokens: 100, system: 'You are a coding agent.', messages }),
    }).then((r) => r.text());

    const turn1 = [{ role: 'user', content: 'Add a usage section.' }];
    await send(turn1);
    const turn2 = [...turn1, { role: 'assistant', content: [{ type: 'text', text: 'Looking at the README.' }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '# temperature' }] }];
    await send(turn2);

    const rows = transcripts.rows('run-1');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ seq: 1, source: 'worker', alias: 'oafactory/coder', model: 'anthropic/real-coder', system: 'You are a coding agent.', status: 200 });
    expect(rows[0]!.messages).toEqual(turn1);
    // The second row holds only the two new messages, and no repeated system prompt.
    expect(rows[1]!.system).toBeNull();
    expect(rows[1]!.messages).toEqual(turn2.slice(1));
    // The provider key never appears; the run key does not either.
    const all = JSON.stringify(rows);
    expect(all).not.toContain(PROVIDER_KEY);
    expect(all).not.toContain(key);
  });

  it('records the Reviewer\'s completion as its own conversation', async () => {
    const { gw, transcripts } = setup(() => new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"approve","comments":[]}' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } })));
    await gw.complete('oafactory/reviewer', 'run-1', 'Review this.', 'diff --git a/x b/x');
    const [row] = transcripts.rows('run-1');
    expect(row).toMatchObject({ source: 'reviewer', style: 'openai', system: 'Review this.' });
    expect(row!.messages).toEqual([{ role: 'user', content: 'diff --git a/x b/x' }]);
  });

  it('never lets a broken transcript store break the run', async () => {
    const db = openDb(':memory:');
    const broken = { record: () => { throw new Error('disk full'); } };
    const logs: string[] = [];
    const gw = new Gateway(GW, new Store(db), { env: { K1: 'a', K2: 'b' }, fetch: (async () => anthropicReply('ok')) as typeof fetch, transcripts: broken, log: (m) => logs.push(m) });
    expect(await gw.complete('oafactory/coder', 'run-1', 's', 'u')).toBe('ok');
    expect(logs.join('\n')).toContain('could not record the transcript');
  });

  it('stores a request that starts a new conversation whole', () => {
    const t = new TranscriptStore(openDb(':memory:'));
    const base = { run_id: 'r', at: 'now', source: 'worker', alias: 'a', model: 'm', style: 'anthropic' as const, system: 's', status: 200, response: '{}' };
    t.record({ ...base, messages: [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'x' }, { role: 'user', content: 'two' }] });
    t.record({ ...base, messages: [{ role: 'user', content: 'fresh start' }] });
    expect(t.rows('r')[1]!.messages).toEqual([{ role: 'user', content: 'fresh start' }]);
  });
});

describe('reading a transcript', () => {
  it('rebuilds replies from JSON and from streamed events, for both API styles', () => {
    expect(replyFromResponse('anthropic', JSON.stringify({ content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'finish', input: { summary: 'done' } }] })))
      .toEqual({ text: 'hi', tools: [{ name: 'finish', input: '{"summary":"done"}' }] });
    const sse = [
      'event: content_block_start', 'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}',
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","name":"Bash","input":{}}}',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"command\\":"}}',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"ls\\"}"}}',
    ].join('\n');
    expect(replyFromResponse('anthropic', sse)).toEqual({ text: 'Hello', tools: [{ name: 'Bash', input: '{"command":"ls"}' }] });
    const oai = [
      'data: {"choices":[{"delta":{"content":"Hi "}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"run","arguments":"{\\"a\\""}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":1}"}}]}}]}',
      'data: [DONE]',
    ].join('\n');
    expect(replyFromResponse('openai', oai)).toEqual({ text: 'Hi ', tools: [{ name: 'run', input: '{"a":1}' }] });
  });

  it('renders the conversation once, in order, without repeating the model\'s own messages', async () => {
    const { gw, transcripts } = setup(() => anthropicReply('Reading it.', { name: 'read_file', input: { path: 'README.md' } }));
    const server = await gw.listen('127.0.0.1:0');
    closers.push(server.close);
    const key = gw.issueKey('run-2', 5);
    const post = (messages: unknown[]) => fetch(`${server.url}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key }, body: JSON.stringify({ model: 'oafactory/coder', system: 'sys', messages }) }).then((r) => r.text());
    await post([{ role: 'user', content: 'Task.' }]);
    await post([{ role: 'user', content: 'Task.' }, { role: 'assistant', content: [{ type: 'text', text: 'Reading it.' }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '# temperature' }] }]);
    const text = renderTranscript(transcripts.rows('run-2'));
    expect(text).toContain('=== Runner (anthropic/real-coder) ===');
    expect(text).toContain('user: Task.');
    expect(text).toContain('assistant calls read_file({"path":"README.md"})');
    expect(text).toContain('tool result: # temperature');
    expect(text.split('assistant: Reading it.').length - 1).toBe(2);
    expect(text.indexOf('user: Task.')).toBeLessThan(text.indexOf('tool result: # temperature'));
    expect(renderTranscript([])).toBe('No transcript was recorded for this run.');
  });
});
