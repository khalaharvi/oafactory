import type { Delivery, Deployment, DeploymentState, Signal, SignalReading } from './index.js';

/** An in-memory delivery system. Used by the test suite and the conformance suite. */
export class FakeDelivery implements Delivery {
  private deployments = new Map<string, Deployment[]>();
  private readings = new Map<string, number | null>();
  private seq = 0;
  rollbacks: Array<{ environment: string; from: string; to: string; reason: string }> = [];
  /** Set to make every rollback request fail, as a delivery system that is down would. */
  refuseRollback = false;

  constructor(private now: () => Date) {}

  /** The repository's pipeline deploys a commit. It replaces whatever is live. */
  deploy(environment: string, commit: string, state: DeploymentState = 'ready'): Deployment {
    const list = this.deployments.get(environment) ?? [];
    const live = list.find((d) => d.state === 'ready');
    const d: Deployment = { id: `dpl_${++this.seq}`, environment, commit, state, replaced: live?.commit ?? null, created_at: this.now().toISOString() };
    list.unshift(d);
    this.deployments.set(environment, list);
    return { ...d };
  }
  setState(environment: string, id: string, state: DeploymentState) { this.find(environment, id).state = state; }
  /** Set what a signal reads from now on. `null` means the source has no data. */
  setSignal(environment: string, signal: string, value: number | null) { this.readings.set(`${environment}/${signal}`, value); }

  private find(environment: string, id: string): Deployment {
    const d = (this.deployments.get(environment) ?? []).find((x) => x.id === id);
    if (!d) throw new Error(`unknown deployment ${id} in ${environment}`);
    return d;
  }

  async listDeployments(environment: string): Promise<Deployment[]> { return (this.deployments.get(environment) ?? []).map((d) => ({ ...d })); }
  async getDeployment(environment: string, id: string): Promise<Deployment> { return { ...this.find(environment, id) }; }
  async readSignal(environment: string, signal: Signal): Promise<SignalReading> {
    const key = `${environment}/${signal.id}`;
    return { value: this.readings.get(key) ?? null, source: `fake:${key}` };
  }
  async requestRollback(environment: string, to: string, reason: string): Promise<void> {
    if (this.refuseRollback) throw new Error('the delivery system refused the rollback');
    const target = this.find(environment, to);
    const list = this.deployments.get(environment)!;
    // Everything newer than the target stops being live.
    for (const d of list.slice(0, list.indexOf(target))) {
      if (d.state === 'ready' || d.state === 'failed' || d.state === 'building') {
        this.rollbacks.push({ environment, from: d.id, to, reason });
        d.state = 'rolled_back';
      }
    }
  }
}
