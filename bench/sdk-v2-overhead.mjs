// Measures SDK v2 overhead: input validation + defaults + interpolation + output validation,
// compared with executing the same steps without them. Tool calls are stubbed (no I/O), so the
// numbers isolate the declarative layer. Run: node bench/sdk-v2-overhead.mjs
import { performance } from 'node:perf_hooks';
import { validateManifest } from '../src/framework/extensions.mjs';
import { runDeclarative } from '../src/framework/runner.mjs';

const STEPS = 20;
const inputs = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1 },
    limit: { type: 'integer', minimum: 1, maximum: 1000, default: 10 },
    verbose: { type: 'boolean', default: false },
    options: { type: 'object', properties: { mode: { enum: ['fast', 'safe'], default: 'safe' }, tags: { type: 'array', items: { type: 'string' }, maxItems: 20 } } },
  },
  required: ['path'],
  additionalProperties: false,
};
const outputs = { type: 'object', properties: { text: { type: 'string' }, limit: { type: 'integer' }, verbose: { type: 'boolean' } }, required: ['text', 'limit', 'verbose'] };
const steps = Array.from({ length: STEPS }, (_, i) =>
  i % 2 === 0
    ? { kind: 'call', tool: 'read_file', args: { path: '{{input.path}}', note: `step ${i} of {{input.options.mode}}` } }
    : { kind: 'text', text: `line ${i}: {{input.limit}} lines, verbose={{input.verbose}}` },
);
const manifestV2 = {
  name: 'bench-plugin', type: 'plugin', version: '1.0.0', apiVersion: 2, description: 'Benchmark manifest for SDK v2 overhead',
  platforms: ['linux', 'darwin', 'win32'], permissions: { filesystem: 'read', shell: false, network: false, desktop: false },
  inputs, outputs, steps, return: { text: '{{step.1.result}}', limit: '{{input.limit}}', verbose: '{{input.verbose}}' },
};
const manifestV1 = { ...manifestV2, apiVersion: 1, inputs: undefined, outputs: undefined, return: undefined, steps: steps.map((s) => (s.kind === 'text' ? { ...s, text: 'fixed text' } : { ...s, args: { path: '/fixed', note: 'fixed' } })) };
for (const k of Object.keys(manifestV1)) if (manifestV1[k] === undefined) delete manifestV1[k];

const stubCall = async () => ({ content: [{ type: 'text', text: 'file body' }] });
const input = { path: '/root/notes.txt', options: { mode: 'fast', tags: ['a', 'b'] } };

function time(label, n, fn) {
  for (let i = 0; i < Math.min(n, 2000); i++) fn(); // warm-up
  const samples = [];
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) fn();
    samples.push(((performance.now() - t0) * 1000) / n); // microseconds per op
  }
  samples.sort((a, b) => a - b);
  const median = samples[2];
  console.log(`${label.padEnd(58)} median ${median.toFixed(2).padStart(9)} µs/op  (min ${samples[0].toFixed(2)}, max ${samples[4].toFixed(2)}, n=${n}×5)`);
  return median;
}

const N = 20000;
console.log(`Node ${process.version}, ${STEPS} steps (half call, half text), stubbed tool calls\n`);
const install = time('install-time validateManifest (v2, 20 steps)', 2000, () => validateManifest(manifestV2));
const v1Install = time('install-time validateManifest (v1, same step count)', 2000, () => validateManifest(manifestV1));
const v1Run = time('v1-style execution (literal args, no interpolation)', N, () => {
  // Same loop shape as the v1 handler in extensions.mjs.
  for (const step of manifestV1.steps) if (step.kind === 'text') void step.text;
  else void stubCall(step.tool, step.args);
});
const v2Run = await (async () => {
  const fn = () => runDeclarative(manifestV2, input, { runCall: stubCall });
  for (let i = 0; i < 2000; i++) await fn();
  const samples = [];
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    for (let i = 0; i < N; i++) await fn();
    samples.push(((performance.now() - t0) * 1000) / N);
  }
  samples.sort((a, b) => a - b);
  console.log(`${'v2 execution (inputs, interpolation, outputs)'.padEnd(58)} median ${samples[2].toFixed(2).padStart(9)} µs/op  (min ${samples[0].toFixed(2)}, max ${samples[4].toFixed(2)}, n=${N}×5)`);
  return samples[2];
})();
console.log(`\nv1-style row is a LOWER BOUND, not like-for-like: it has no await, cloning, or result parsing.`);
console.log(`Absolute v2 cost per run of this 20-step manifest, excluding real tool I/O: ${v2Run.toFixed(2)} µs (difference from the bare loop: ${(v2Run - v1Run).toFixed(2)} µs).`);
console.log(`Install-time validation: ${install.toFixed(2)} µs (v2) vs ${v1Install.toFixed(2)} µs (v1)`);
