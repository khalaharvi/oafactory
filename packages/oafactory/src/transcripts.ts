import type { DatabaseSync } from 'node:sqlite';

/**
 * Every model exchange of a run, recorded by the Gateway outside the Sandbox.
 * The Worker cannot read or alter it. Used for audits ("read the transcripts")
 * and to turn real runs into eval tasks.
 *
 * A chat request repeats the whole conversation each turn, so storing requests
 * as sent grows quadratically. Each row stores only the messages that are new
 * since the previous request of the same run and source, and the system prompt
 * only when it changes. The conversation is the concatenation, in order.
 *
 * Kept in its own table in the Ledger's database file; it is operational
 * detail, not part of the append-only Ledger.
 */

export interface TranscriptRow {
  run_id: string;
  seq: number;
  at: string;
  /** 'worker' for requests proxied for the Runner, 'reviewer' for the Gateway's own completions. */
  source: string;
  alias: string;
  model: string;
  style: 'anthropic' | 'openai';
  /** Set only when it differs from the previous row of the same run and source. */
  system: string | null;
  /** Messages new since the previous request. */
  messages: unknown[];
  status: number;
  /** The provider's response body as received: JSON, or server-sent events when streamed. */
  response: string;
}

/** Where the Gateway sends each exchange. `messages` is the full list the request carried. */
export interface TranscriptSink {
  record(row: Omit<TranscriptRow, 'seq'>): void;
}

/** Messages in a request after removing the system message an OpenAI-style request carries first. */
export function splitSystem(style: 'anthropic' | 'openai', body: Record<string, unknown>): { system: string | null; messages: unknown[] } {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (style === 'anthropic') {
    const sys = body.system;
    return { system: sys === undefined ? null : typeof sys === 'string' ? sys : JSON.stringify(sys), messages };
  }
  const first = messages[0] as { role?: string; content?: unknown } | undefined;
  if (first?.role === 'system') return { system: typeof first.content === 'string' ? first.content : JSON.stringify(first.content), messages: messages.slice(1) };
  return { system: null, messages };
}

export class TranscriptStore implements TranscriptSink {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS transcripts (
      run_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, source TEXT NOT NULL, alias TEXT NOT NULL, model TEXT NOT NULL,
      style TEXT NOT NULL, system TEXT, messages TEXT NOT NULL, total INTEGER NOT NULL, status INTEGER NOT NULL, response TEXT NOT NULL,
      PRIMARY KEY (run_id, seq))`);
  }

  /** `messages` here is the full list the request carried; only the new tail is stored. */
  record(row: Omit<TranscriptRow, 'seq'>): void {
    const prev = this.db.prepare('SELECT system, total FROM transcripts WHERE run_id = ? AND source = ? ORDER BY seq DESC LIMIT 1').get(row.run_id, row.source) as { system: string | null; total: number } | undefined;
    const lastSystem = prev ? (this.db.prepare('SELECT system FROM transcripts WHERE run_id = ? AND source = ? AND system IS NOT NULL ORDER BY seq DESC LIMIT 1').get(row.run_id, row.source) as { system: string } | undefined)?.system ?? null : null;
    // A request that does not extend the previous one (a new conversation) is stored whole.
    const extends_ = prev !== undefined && row.messages.length >= prev.total;
    const fresh = extends_ ? row.messages.slice(prev!.total) : row.messages;
    const seq = ((this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM transcripts WHERE run_id = ?').get(row.run_id) as { n: number }).n) + 1;
    this.db.prepare('INSERT INTO transcripts (run_id, seq, at, source, alias, model, style, system, messages, total, status, response) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      row.run_id, seq, row.at, row.source, row.alias, row.model, row.style,
      row.system !== null && row.system !== lastSystem ? row.system : null,
      JSON.stringify(extends_ ? fresh : { restart: true, messages: fresh }), row.messages.length, row.status, row.response);
  }

  rows(runId: string): TranscriptRow[] {
    const rows = this.db.prepare('SELECT * FROM transcripts WHERE run_id = ? ORDER BY seq').all(runId) as Array<Omit<TranscriptRow, 'messages'> & { messages: string }>;
    return rows.map((r) => {
      const m = JSON.parse(r.messages) as unknown[] | { restart: true; messages: unknown[] };
      return { ...r, messages: Array.isArray(m) ? m : m.messages };
    });
  }
}

// --- Reading a transcript back ---

interface Block { type: string; text?: string; name?: string; input?: unknown; content?: unknown; tool_use_id?: string }

/** Rebuild an assistant reply from a JSON body or a stream of server-sent events. */
export function replyFromResponse(style: 'anthropic' | 'openai', body: string): { text: string; tools: Array<{ name: string; input: string }> } {
  const out = { text: '', tools: [] as Array<{ name: string; input: string }> };
  const trimmed = body.trim();
  if (trimmed.startsWith('{')) {
    try {
      const j = JSON.parse(trimmed) as { content?: Block[]; choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }> } }>; error?: { message?: string } };
      if (j.error) { out.text = `[error] ${j.error.message ?? ''}`; return out; }
      if (style === 'anthropic') {
        for (const c of j.content ?? []) {
          if (c.type === 'text') out.text += c.text ?? '';
          if (c.type === 'tool_use') out.tools.push({ name: c.name ?? '?', input: JSON.stringify(c.input ?? {}) });
        }
      } else {
        const msg = j.choices?.[0]?.message;
        out.text = msg?.content ?? '';
        for (const t of msg?.tool_calls ?? []) out.tools.push({ name: t.function.name, input: t.function.arguments });
      }
    } catch { out.text = trimmed.slice(0, 2000); }
    return out;
  }
  // Server-sent events: assemble text and tool calls from the deltas.
  const tools = new Map<number, { name: string; input: string }>();
  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(data) as Record<string, unknown>; } catch { continue; }
    if (style === 'anthropic') {
      const index = Number(e.index ?? 0);
      if (e.type === 'content_block_start') {
        const b = e.content_block as Block | undefined;
        if (b?.type === 'tool_use') tools.set(index, { name: b.name ?? '?', input: '' });
      } else if (e.type === 'content_block_delta') {
        const d = e.delta as { type?: string; text?: string; partial_json?: string } | undefined;
        if (d?.type === 'text_delta') out.text += d.text ?? '';
        if (d?.type === 'input_json_delta' && tools.has(index)) tools.get(index)!.input += d.partial_json ?? '';
      }
    } else {
      const delta = (e.choices as Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index: number; function?: { name?: string; arguments?: string } }> } }> | undefined)?.[0]?.delta;
      if (delta?.content) out.text += delta.content;
      for (const t of delta?.tool_calls ?? []) {
        const cur = tools.get(t.index) ?? { name: '', input: '' };
        if (t.function?.name) cur.name = t.function.name;
        if (t.function?.arguments) cur.input += t.function.arguments;
        tools.set(t.index, cur);
      }
    }
  }
  out.tools = [...tools.values()];
  return out;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)} … [${s.length - n} more characters]` : s);

function renderMessage(m: unknown, width: number): string[] {
  const msg = m as { role?: string; content?: unknown; tool_calls?: Array<{ function: { name: string; arguments: string } }> };
  const role = msg.role ?? '?';
  if (typeof msg.content === 'string') return [`${role}: ${clip(msg.content, width)}`];
  const lines: string[] = [];
  for (const b of (Array.isArray(msg.content) ? msg.content : []) as Block[]) {
    if (b.type === 'text') lines.push(`${role}: ${clip(b.text ?? '', width)}`);
    else if (b.type === 'tool_result') lines.push(`tool result: ${clip(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), width)}`);
    else if (b.type === 'tool_use') lines.push(`${role} calls ${b.name}(${clip(JSON.stringify(b.input ?? {}), width)})`);
  }
  for (const t of msg.tool_calls ?? []) lines.push(`${role} calls ${t.function.name}(${clip(t.function.arguments, width)})`);
  return lines;
}

/**
 * The run's conversations as plain text. Messages the model wrote are not
 * repeated: each reply is shown from the response, and the next request's copy
 * of it is skipped.
 */
export function renderTranscript(rows: TranscriptRow[], opts: { width?: number } = {}): string {
  const width = opts.width ?? 1200;
  if (!rows.length) return 'No transcript was recorded for this run.';
  const out: string[] = [];
  let source = '';
  for (const r of rows) {
    if (r.source !== source) { source = r.source; out.push('', `=== ${source === 'worker' ? 'Runner' : source === 'reviewer' ? 'Reviewer' : source} (${r.model}) ===`); }
    if (r.system) out.push(`system: ${clip(r.system, width)}`);
    for (const m of r.messages) {
      if ((m as { role?: string }).role === 'assistant') continue;
      out.push(...renderMessage(m, width));
    }
    const reply = replyFromResponse(r.style, r.response);
    out.push(`--- ${r.at}${r.status !== 200 ? ` (status ${r.status})` : ''}`);
    if (reply.text) out.push(`assistant: ${clip(reply.text, width)}`);
    for (const t of reply.tools) out.push(`assistant calls ${t.name}(${clip(t.input, width)})`);
  }
  return out.join('\n').trim();
}
