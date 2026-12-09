// C1.1 on Linux: found by the Linux CI probe. A freshly created Docker bridge has its address but no
// carrier until a container joins, and Node's interface list leaves such interfaces out, so the old
// check sent Linux down the Docker Desktop relay path, where the Sandbox could not reach the Gateway.
import { describe, expect, it } from 'vitest';
import type { ExecResult } from '../src/exec.js';
import { canListenOn, dockerGatewayRoute, type DockerCli } from '../src/sandbox.js';

const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '', timedOut: false });

describe('C1.1 choosing how the Sandbox reaches the Gateway', () => {
  it('C1.1 decides by whether this machine can listen on the address, not by the interface list', async () => {
    expect(await canListenOn('127.0.0.1')).toBe(true);
    // TEST-NET-1 (RFC 5737) is never assigned to a local interface.
    expect(await canListenOn('192.0.2.1')).toBe(false);
  });

  it("C1.1 listens on the internal network's address when it can, even if the interface list omits it", async () => {
    const calls: string[][] = [];
    const run: DockerCli = async (args) => { calls.push(args); return ok('true 172.18.0.1\n'); };
    const route = await dockerGatewayRoute({ network: 'oafactory-sandbox', run, isLocal: async () => true });
    expect(route.listenHost).toBe('172.18.0.1');
    expect(calls.map((c) => c[0])).toEqual(['network']);
  });

  it('C1.1 takes the relay path only when the address cannot be listened on, as on Docker Desktop', async () => {
    const run: DockerCli = async () => ok('true 192.0.2.1\n');
    const route = await dockerGatewayRoute({ network: 'oafactory-sandbox', run });
    expect(route.listenHost).toBe('127.0.0.1');
  });
});
