// A complete OAFactory plugin, as a package would export it. Loaded by test/plugins.test.ts
// through the same import() the command line uses.
//
// It adds: a delivery adapter that reads deployments from a JSON file, a signal kind that
// reads a number from a JSON file, a runner and a reviewer.
import { readFileSync, writeFileSync } from 'node:fs';

const load = (file) => JSON.parse(readFileSync(file, 'utf8'));

function fileDelivery(environment) {
  const file = environment.observe.file;
  if (typeof file !== 'string') throw new Error(`environment "${environment.id}" needs observe.file`);
  return {
    async listDeployments() { return load(file).deployments; },
    async getDeployment(_env, id) {
      const d = load(file).deployments.find((x) => x.id === id);
      if (!d) throw new Error(`no deployment ${id}`);
      return d;
    },
    async readSignal(_env, signal) { return { value: load(file).signals?.[signal.id] ?? null, source: `file:${file}#${signal.id}` }; },
    async requestRollback(_env, to) {
      const state = load(file);
      const at = state.deployments.findIndex((d) => d.id === to);
      if (at < 0) throw new Error(`no deployment ${to}`);
      for (const d of state.deployments.slice(0, at)) d.state = 'rolled_back';
      writeFileSync(file, JSON.stringify(state));
    },
  };
}

export default {
  name: 'oafactory-plugin-example',
  api: 1,
  delivery: { 'json-file': fileDelivery },
  signals: {
    'queue-depth': {
      async read(signal) { return { value: load(signal.with.file).depth ?? null, source: `file:${signal.with.file}` }; },
      judge(signal, reading) { return reading.value <= signal.with.max ? 'healthy' : 'unhealthy'; },
    },
  },
  runners: { 'example-agent': 'example-agent --model "$OAFACTORY_MODEL" --task "$OAFACTORY_TASK"' },
  reviewers: { 'example-reviewer': 'example-review "$OAFACTORY_DIFF_FILE"' },
};
