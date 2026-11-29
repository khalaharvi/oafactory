import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CONNECT_ATTEMPT_MS, widenConnectAttempts } from '../src/network.js';

// Found on a network with broken IPv6: Node's 250 ms per connection attempt made
// 5 of 12 requests to the model provider fail with ETIMEDOUT, including the
// built-in Reviewer's request in a live run. With 2 s, none failed.

const original = getDefaultAutoSelectFamilyAttemptTimeout();
afterEach(() => setDefaultAutoSelectFamilyAttemptTimeout(original));

describe('connection attempts', () => {
  it('raises the per-attempt timeout from Node\'s default to 2 seconds', () => {
    setDefaultAutoSelectFamilyAttemptTimeout(250);
    expect(widenConnectAttempts()).toBe(CONNECT_ATTEMPT_MS);
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(2000);
  });

  it('keeps a larger value someone set on purpose', () => {
    setDefaultAutoSelectFamilyAttemptTimeout(5000);
    expect(widenConnectAttempts()).toBe(5000);
  });

  it('is applied by the CLI entry point before any command runs', async () => {
    const { readFileSync } = await import('node:fs');
    const bin = readFileSync(new URL('../src/bin.ts', import.meta.url), 'utf8');
    expect(bin.indexOf('widenConnectAttempts()')).toBeGreaterThan(-1);
    expect(bin.indexOf('widenConnectAttempts()')).toBeLessThan(bin.indexOf("import('./cli.js')"));
  });
});
