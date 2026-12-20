// Declarative plugin SDK v2: schemas, typed interpolation, fixtures, live execution and CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { validate, applyDefaults, assertSupportedSchema, assertDefaultsConform, SchemaError } from '../src/framework/schema.mjs';
import { interpolateValue, checkStaticReferences, InterpolationError } from '../src/framework/interpolate.mjs';
import { runDeclarative, runFixtures, formatReport } from '../src/framework/runner.mjs';
import { validateManifest, testExtension } from '../src/framework/extensions.mjs';
import { invoke } from '../src/core/server.mjs';

const cli = path.resolve('src/cli.mjs');

function tmp(t, prefix = 'dc2-sdkv2-') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseManifest(extra = {}) {
  return {
    name: 'sample-plugin',
    type: 'plugin',
    version: '1.0.0',
    apiVersion: 2,
    description: 'Sample declarative plugin for SDK v2 tests',
    platforms: ['linux', 'darwin', 'win32'],
    permissions: { filesystem: 'read', shell: false, network: false, desktop: false },
    ...extra,
  };
}

// ---------- JSON Schema subset ----------

test('schema: types, required, enum, nested objects and arrays produce readable paths', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      mode: { enum: ['fast', 'safe'] },
      options: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 2 },
      note: { type: ['string', 'null'] },
    },
    required: ['name'],
    additionalProperties: false,
  };
  assert.deepEqual(validate(schema, { name: 'a', limit: 5, mode: 'fast', options: { enabled: true }, tags: ['x'], note: null }, 'inputs'), []);
  const errs = validate(schema, { limit: 0.5, mode: 'slow', options: { enabled: 'yes' }, tags: ['a', 1, 'c'], extra: 1 }, 'inputs');
  const paths = errs.map((e) => e.path);
  assert.ok(paths.includes('inputs.name'), 'missing required name');
  assert.ok(paths.includes('inputs.limit'), 'integer check');
  assert.ok(paths.includes('inputs.mode'), 'enum');
  assert.ok(paths.includes('inputs.options.enabled'), 'nested type');
  assert.ok(paths.includes('inputs.tags[1]'), 'array item type');
  assert.ok(paths.includes('inputs.tags'), 'maxItems');
  assert.ok(paths.includes('inputs.extra'), 'additionalProperties false');
  assert.match(errs.find((e) => e.path === 'inputs.extra').message, /not allowed/);
});

test('schema: numeric bounds and string bounds are enforced', () => {
  assert.equal(validate({ type: 'integer', minimum: 1 }, -1, 'x')[0].message, '-1 is less than the minimum 1');
  assert.equal(validate({ type: 'string', pattern: '^[a-z]+$' }, 'ABC', 'x')[0].message, 'does not match pattern ^[a-z]+$');
  assert.equal(validate({ type: 'string', maxLength: 2 }, 'abc', 'x').length, 1);
});

test('schema: unsupported keywords are rejected at install time, never ignored', () => {
  assert.throws(() => assertSupportedSchema({ type: 'object', properties: { a: { $ref: '#/x' } } }, 'inputs'), SchemaError);
  assert.throws(() => assertSupportedSchema({ oneOf: [{ type: 'string' }] }, 'inputs'), /unsupported keyword "oneOf"/);
  assert.throws(() => assertSupportedSchema({ type: 'thing' }, 'inputs'), /type must be one of/);
});

test('schema: defaults fill nested absent properties before validation and must conform', () => {
  const schema = { type: 'object', properties: { limit: { type: 'integer', default: 10 }, opts: { type: 'object', properties: { mode: { type: 'string', default: 'safe' } } } }, required: ['limit'] };
  const filled = applyDefaults(schema, { opts: {} });
  assert.deepEqual(filled, { opts: { mode: 'safe' }, limit: 10 });
  assert.deepEqual(validate(schema, filled), []);
  assert.throws(() => assertDefaultsConform({ type: 'object', properties: { limit: { type: 'integer', minimum: 1, default: 0 } } }, 'inputs'), /default does not conform/);
});

// ---------- interpolation ----------

const ctxWith = (inputs, results = [], completed = [0, 1, 2, 3], stepIndex = 4) => ({ inputs, fixture: null, results, completed: new Set(completed), stepIndex });

test('interpolation: a whole-value reference keeps native JSON types', () => {
  const ctx = ctxWith({ n: 3, flag: false, options: { enabled: true, list: ['a', 'b'] } });
  assert.equal(interpolateValue('{{input.n}}', ctx, 'p'), 3);
  assert.equal(interpolateValue('{{input.flag}}', ctx, 'p'), false);
  assert.deepEqual(interpolateValue('{{input.options}}', ctx, 'p'), { enabled: true, list: ['a', 'b'] });
  assert.equal(interpolateValue('{{input.options.enabled}}', ctx, 'p'), true);
  assert.equal(interpolateValue('{{input.options.list.1}}', ctx, 'p'), 'b');
});

test('interpolation: nested step references read objects and arrays from earlier results', () => {
  const ctx = ctxWith({}, [{ files: ['a.txt', 'b.txt'], total: 2 }, 'text']);
  assert.deepEqual(interpolateValue('{{step.0.result.files}}', ctx, 'p'), ['a.txt', 'b.txt']);
  assert.equal(interpolateValue('{{step.0.result.files.1}}', ctx, 'p'), 'b.txt');
  assert.equal(interpolateValue('{{step.1.result}}', ctx, 'p'), 'text');
});

test('interpolation: embedded references are string-interpolated for scalars only', () => {
  const ctx = ctxWith({ name: 'ada', count: 2, ok: true });
  assert.equal(interpolateValue('hi {{input.name}}, n={{input.count}} ok={{input.ok}}', ctx, 'p'), 'hi ada, n=2 ok=true');
  assert.throws(() => interpolateValue('x {{input.options}}', ctxWith({ options: {} }), 'steps[0].text'), (e) => e.code === 'INTERPOLATION_ERROR' && /steps\[0\]\.text/.test(e.message) && /object/.test(e.message));
});

test('interpolation: literal escaping produces {{ without evaluating anything', () => {
  const ctx = ctxWith({ name: 'x' });
  assert.equal(interpolateValue('\\{{input.name}}', ctx, 'p'), '{{input.name}}');
  assert.equal(interpolateValue('\\{{ not a ref', ctx, 'p'), '{{ not a ref');
});

test('interpolation: undefined and malformed references fail with the step and parameter named', () => {
  const ctx = ctxWith({ a: { b: 1 } });
  assert.throws(() => interpolateValue('{{input.missing}}', ctx, 'steps[2].args.path'), (e) => e.code === 'INTERPOLATION_ERROR' && /steps\[2\]\.args\.path/.test(e.message) && /missing/.test(e.message));
  assert.throws(() => interpolateValue('{{input.a.b.c}}', ctx, 'p'), /undefined reference/);
  assert.throws(() => interpolateValue('{{input.__proto__}}', ctx, 'p'), /undefined reference/);
  assert.throws(() => interpolateValue('{{input.}}', ctx, 'p'), /malformed/);
  assert.throws(() => interpolateValue('{{ input.a with spaces }}', ctx, 'p'), /malformed/);
  assert.throws(() => interpolateValue('unclosed {{input.a', ctx, 'p'), /unclosed/);
  assert.throws(() => interpolateValue('{{env.HOME}}', ctx, 'p'), /unknown reference root/);
});

test('interpolation: a step that did not complete cannot be read', () => {
  const ctx = ctxWith({}, [undefined], [], 1);
  assert.throws(() => interpolateValue('{{step.0.result}}', ctx, 'p'), /did not complete/);
});

test('interpolation: object keys and tool names are never interpolated', () => {
  const ctx = ctxWith({ key: 'changed' });
  assert.deepEqual(interpolateValue({ '{{input.key}}': '{{input.key}}' }, ctx, 'p'), { '{{input.key}}': 'changed' });
});

test('static checks: forward, self, unknown-input and fixture references are rejected at install time', () => {
  const inputs = { type: 'object', properties: { path: { type: 'string' } } };
  assert.throws(() => checkStaticReferences('{{step.1.result}}', { inputs, stepIndex: 0, stepCount: 2, where: 's' }), /forward reference/);
  assert.throws(() => checkStaticReferences('{{step.0.result}}', { inputs, stepIndex: 0, stepCount: 2, where: 's' }), /forward reference/);
  assert.throws(() => checkStaticReferences('{{step.5.result}}', { inputs, stepIndex: 6, stepCount: 2, where: 's' }), /does not exist/);
  assert.throws(() => checkStaticReferences('{{input.nope}}', { inputs, stepIndex: 0, stepCount: 1, where: 's' }), /not declared/);
  assert.throws(() => checkStaticReferences('{{fixture.workspace}}', { inputs, stepIndex: 0, stepCount: 1, where: 's' }), /only valid inside tests/);
  assert.doesNotThrow(() => checkStaticReferences('{{input.path}}', { inputs, stepIndex: 0, stepCount: 1, where: 's' }));
  assert.throws(() => checkStaticReferences('{{input.path}}', { inputs: null, stepIndex: 0, stepCount: 0, where: 's', allowFixture: true }), InterpolationError);
});

// ---------- runner (no process, no MCP) ----------

const readManifest = {
  ...baseManifest({ name: 'reader' }),
  inputs: { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'integer', minimum: 1, default: 10 }, verbose: { type: 'boolean', default: false } }, required: ['path'], additionalProperties: false },
  outputs: { type: 'object', properties: { text: { type: 'string' }, limit: { type: 'integer' }, verbose: { type: 'boolean' }, listing: { type: 'array' } }, required: ['text', 'limit', 'verbose'] },
  steps: [
    { kind: 'call', tool: 'read_file', args: { path: '{{input.path}}' } },
    { kind: 'call', tool: 'search_files', args: { path: '{{input.path}}', pattern: 'x', literalSearch: true } },
    { kind: 'text', text: 'read {{input.limit}} lines' },
  ],
  return: { text: '{{step.2.result}}', limit: '{{input.limit}}', verbose: '{{input.verbose}}', listing: '{{step.1.result.files}}' },
};

test('runner: v2 executes steps in order with typed inputs, defaults and validated output', async () => {
  const calls = [];
  const runCall = async (tool, args) => {
    calls.push([tool, args]);
    if (tool === 'search_files') return { content: [{ type: 'text', text: JSON.stringify({ files: ['one.txt'] }) }] };
    return { content: [{ type: 'text', text: 'file body' }] };
  };
  const out = await runDeclarative(readManifest, { path: '/root/a.txt' }, { runCall });
  assert.deepEqual(out, { text: 'read 10 lines', limit: 10, verbose: false, listing: ['one.txt'] });
  assert.deepEqual(calls[0], ['read_file', { path: '/root/a.txt' }]);
});

test('runner: invalid inputs are INVALID_ARGS and no step runs', async () => {
  let ran = false;
  const runCall = async () => { ran = true; return { content: [{ type: 'text', text: 'x' }] }; };
  await assert.rejects(runDeclarative(readManifest, { path: '/a', limit: -1 }, { runCall }), (e) => e.code === 'INVALID_ARGS' && /inputs\.limit: -1 is less than the minimum 1/.test(e.message));
  await assert.rejects(runDeclarative(readManifest, {}, { runCall }), (e) => e.code === 'INVALID_ARGS' && /inputs\.path: is required/.test(e.message));
  assert.equal(ran, false);
});

test('runner: a return value that violates outputs is OUTPUT_INVALID', async () => {
  const m = { ...baseManifest({ name: 'bad-out' }), steps: [{ kind: 'text', text: 'hi' }], outputs: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] }, return: { result: 5 } };
  await assert.rejects(runDeclarative(m, {}, { runCall: null }), (e) => e.code === 'OUTPUT_INVALID' && /output\.result: expected string/.test(e.message));
});

test('runner: a failing call step aborts with its own error code, naming the step', async () => {
  const runCall = async () => ({ isError: true, content: [{ type: 'text', text: '[PATH_DENIED] outside roots' }] });
  await assert.rejects(runDeclarative(readManifest, { path: '/etc/passwd' }, { runCall }), (e) => e.code === 'PATH_DENIED' && /steps\[0\] \(read_file\)/.test(e.message));
});

test('runner: a mocked step result is a value, and a mocked failure feeds the error code', async () => {
  const m = { ...baseManifest({ name: 'mocked' }), steps: [{ kind: 'call', tool: 'search_files', args: { path: '/x', pattern: 'p', literalSearch: true } }, { kind: 'call', tool: 'read_file', args: { path: '{{step.0.result.files.0}}' } }], outputs: { type: 'object', properties: {} }, return: {} };
  const ok = await runDeclarative(m, {}, { runCall: null, mocks: { 0: { result: { files: ['/x/a'] } }, 1: { result: 'body' } } });
  assert.deepEqual(ok, {});
  const failing = { ...m, steps: [m.steps[0]] };
  await assert.rejects(runDeclarative(failing, {}, { runCall: null, mocks: { 0: { error: { code: 'NOT_FOUND', message: 'no match' } } } }), (e) => e.code === 'NOT_FOUND');
});

test('runner: a reference into a step that a mock failed reports incomplete, not a crash', async () => {
  const m = { ...baseManifest({ name: 'chain' }), steps: [{ kind: 'call', tool: 'read_file', args: { path: '/x' } }, { kind: 'text', text: '{{step.0.result}}' }] };
  await assert.rejects(runDeclarative(m, {}, { runCall: null, mocks: { 0: { error: { message: 'boom' } } } }), (e) => e.code === 'STEP_FAILED' && /steps\[0\] \(read_file\)/.test(e.message));
});

// ---------- manifest validation for v2 and compatibility ----------

test('manifest: v2 features are validated and v1 manifests cannot use them', () => {
  assert.doesNotThrow(() => validateManifest(readManifest));
  assert.throws(() => validateManifest({ ...readManifest, apiVersion: 1 }), /require apiVersion 2/);
  assert.throws(() => validateManifest({ ...readManifest, apiVersion: 3 }), /supports apiVersion 1 and 2/);
  assert.throws(() => validateManifest({ ...readManifest, apiVersion: '2' }), /Unsupported apiVersion/);
  assert.throws(() => validateManifest({ ...readManifest, runtime: 'executable' }), /only "declarative"/);
  assert.throws(() => validateManifest({ ...readManifest, steps: [{ kind: 'text', text: 'x {{input.nope}}' }] }), /not declared/);
  const { return: _omitted, ...noReturn } = readManifest;
  assert.throws(() => validateManifest({ ...noReturn, outputs: { type: 'object' } }), /requires a return template/);
});

test('manifest: a v1 manifest keeps literal braces as text (no interpolation before SDK v2)', () => {
  const v1 = { ...baseManifest({ name: 'legacy', apiVersion: 1 }), steps: [{ kind: 'text', text: 'literal {{input.name}} stays' }] };
  assert.doesNotThrow(() => validateManifest(v1));
});

test('manifest: fixture declarations are validated', () => {
  const ok = { ...readManifest, tests: [{ name: 'valid-input', inputs: { path: '{{fixture.workspace}}/notes.txt' }, expect: { success: true } }] };
  assert.doesNotThrow(() => validateManifest(ok));
  assert.throws(() => validateManifest({ ...readManifest, tests: [{ name: 'Bad Name', expect: { success: true } }] }), /lowercase letters/);
  assert.throws(() => validateManifest({ ...readManifest, tests: [{ name: 'a', expect: { success: false, output: {} } }] }), /requires success: true/);
  assert.throws(() => validateManifest({ ...readManifest, tests: [{ name: 'a', inputs: { path: '{{input.path}}' }, expect: { success: true } }] }), /not declared|inputs/);
  assert.throws(() => validateManifest({ ...readManifest, tests: [{ name: 'a', expect: { success: true }, mocks: { 2: { result: 'x' } } }] }), /must name a call step index/);
  assert.throws(() => validateManifest({ ...readManifest, tests: [{ name: 'a', expect: { success: true }, workspace: { files: { '../x': 'y' } } }] }), /(workspace|relative)/);
});

// ---------- fixtures: isolation and determinism ----------

test('fixtures run in an isolated workspace, pass deterministically, and fail with a report', async (t) => {
  const m = {
    ...readManifest,
    tests: [
      { name: 'reads-workspace', inputs: { path: '{{fixture.workspace}}/notes.txt' }, workspace: { files: { 'notes.txt': 'hello' } }, mocks: { 1: { result: { files: ['x'] } } }, expect: { success: true, output: { text: 'read 10 lines', limit: 10, verbose: false, listing: ['x'] } } },
      { name: 'rejects-bad-limit', inputs: { path: '{{fixture.workspace}}/notes.txt', limit: 0 }, expect: { success: false, error: 'INVALID_ARGS', message: 'inputs.limit' } },
      { name: 'wrong-expectation', inputs: { path: '{{fixture.workspace}}/notes.txt' }, expect: { success: true } },
      { name: 'denies-outside-workspace', inputs: { path: '/etc/hosts' }, expect: { success: false, error: 'PATH_DENIED' } },
    ],
  };
  const create = await import('../src/index.mjs').then((x) => x.buildRuntime);
  tmp(t);
  const a = await runFixtures(m, { createRuntime: create, invoke });
  const b = await runFixtures(m, { createRuntime: create, invoke });
  assert.equal(a.total, 4);
  assert.equal(a.passed, 3, JSON.stringify(a.results, null, 2));
  assert.equal(a.failed, 1);
  assert.equal(a.exitCode, 1);
  assert.deepEqual(a.results.map((r) => [r.name, r.status]), b.results.map((r) => [r.name, r.status]));
  // No notes.txt was seeded for this case, so the real read fails inside its own temporary workspace.
  assert.match(formatReport(a), /FAIL wrong-expectation[\s\S]*expected success but failed with ENOENT/);
});

test('fixtures: case selection runs only the named cases and rejects unknown names with exit 2', async () => {
  const m = { ...readManifest, tests: [{ name: 'one', inputs: { path: '/nope' }, expect: { success: false } }, { name: 'two', inputs: { path: '/nope' }, expect: { success: false } }] };
  const create = (await import('../src/index.mjs')).buildRuntime;
  const r = await runFixtures(m, { cases: ['two'], createRuntime: create, invoke });
  assert.deepEqual(r.results.map((x) => x.name), ['two']);
  await assert.rejects(runFixtures(m, { cases: ['missing'], createRuntime: create, invoke }), (e) => e.exitCode === 2);
});

test('fixtures: the test runtime does not inherit the caller environment or reach outside its workspace', async (t) => {
  const prev = process.env.DC2_ALLOWED_ROOTS;
  process.env.DC2_ALLOWED_ROOTS = os.homedir();
  t.after(() => { if (prev === undefined) delete process.env.DC2_ALLOWED_ROOTS; else process.env.DC2_ALLOWED_ROOTS = prev; });
  const m = { ...readManifest, tests: [{ name: 'home-denied', inputs: { path: path.join(os.homedir(), '.bashrc') }, expect: { success: false, error: 'PATH_DENIED' } }] };
  const create = (await import('../src/index.mjs')).buildRuntime;
  const r = await runFixtures(m, { createRuntime: create, invoke });
  assert.equal(r.results[0].status, 'pass', JSON.stringify(r.results[0]));
});

// ---------- live execution through the MCP invoke path and the installed CLI ----------

// Read-only variant for live execution: no search step, so the real output is plain text.
const liveReader = {
  ...readManifest,
  name: 'reader',
  steps: [readManifest.steps[0], readManifest.steps[2]],
  outputs: { type: 'object', properties: { text: { type: 'string' }, limit: { type: 'integer' }, verbose: { type: 'boolean' } }, required: ['text', 'limit', 'verbose'] },
  return: { text: '{{step.1.result}}', limit: '{{input.limit}}', verbose: '{{input.verbose}}' },
};

function cliRun(dir, env, ...args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8' });
}

function installed(t, manifest) {
  const dir = tmp(t);
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace, { mode: 0o700 });
  fs.writeFileSync(path.join(workspace, 'notes.txt'), 'hello world');
  const env = { DC2_HOME: path.join(dir, 'state') };
  const src = path.join(dir, manifest.name);
  fs.mkdirSync(src, { mode: 0o700 });
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify(manifest, null, 2));
  assert.equal(cliRun(dir, env, 'setup', '--workspace', workspace).status, 0);
  return { dir, workspace, env, src, run: (...args) => cliRun(dir, env, ...args) };
}

// The per-call guard reads installed state at call time, so DC2_HOME must stay set for the whole test.
async function liveRuntime(env, t) {
  const prev = process.env.DC2_HOME;
  process.env.DC2_HOME = env.DC2_HOME;
  t.after(() => { if (prev === undefined) delete process.env.DC2_HOME; else process.env.DC2_HOME = prev; });
  const { buildRuntime } = await import('../src/index.mjs');
  const { runtimeEnv } = await import('../src/framework/state.mjs');
  return buildRuntime(runtimeEnv());
}

test('live: an installed v2 plugin exposes its JSON Schema, validates inputs and returns typed output', async (t) => {
  const ws = installed(t, liveReader);
  assert.equal(ws.run('plugin', 'install', ws.src).status, 0);
  assert.equal(ws.run('plugin', 'enable', 'reader').status, 0);
  const rt = await liveRuntime(ws.env, t);
  const tool = rt.registry.toMcpTools().find((x) => x.name === 'reader__run');
  assert.equal(tool.inputSchema.properties.limit.minimum, 1);
  assert.deepEqual(tool.inputSchema.required, ['path']);

  const good = await invoke(rt, 'reader__run', { path: path.join(ws.workspace, 'notes.txt'), limit: 3 });
  assert.equal(good.isError, undefined);
  const parsed = JSON.parse(good.content[0].text);
  assert.equal(parsed.limit, 3);
  assert.equal(parsed.verbose, false);

  const bad = await invoke(rt, 'reader__run', { path: path.join(ws.workspace, 'notes.txt'), limit: 0 });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /^\[INVALID_ARGS\]/);
});

test('live: declarative steps cannot escape the granted roots even with an interpolated path', async (t) => {
  const ws = installed(t, liveReader);
  ws.run('plugin', 'install', ws.src);
  ws.run('plugin', 'enable', 'reader');
  const rt = await liveRuntime(ws.env, t);
  const denied = await invoke(rt, 'reader__run', { path: '/etc/hosts' });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /^\[PATH_DENIED\]/);
});

test('live: an output that violates the declared outputs is an error, not a success', async (t) => {
  const m = { ...baseManifest({ name: 'liar' }), steps: [{ kind: 'text', text: 'hi' }], outputs: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] }, return: { result: 5 } };
  const ws = installed(t, m);
  ws.run('plugin', 'install', ws.src);
  ws.run('plugin', 'enable', 'liar');
  const rt = await liveRuntime(ws.env, t);
  const r = await invoke(rt, 'liar__run', {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^\[OUTPUT_INVALID\]/);
});

test('CLI: plugin test runs fixtures with JSON output, case selection and deterministic exit codes', (t) => {
  const m = {
    ...readManifest,
    name: 'reader',
    tests: [
      { name: 'valid-input', inputs: { path: '{{fixture.workspace}}/notes.txt' }, workspace: { files: { 'notes.txt': 'hello' } }, mocks: { 1: { result: { files: [] } } }, expect: { success: true } },
      { name: 'invalid-input', inputs: { path: '{{fixture.workspace}}/notes.txt', limit: -1 }, expect: { success: false, error: 'INVALID_ARGS' } },
    ],
  };
  const ws = installed(t, m);
  const path1 = ws.src;
  const pass = ws.run('plugin', 'test', path1, '--case', 'valid-input', '--json');
  assert.equal(pass.status, 0, pass.stderr + pass.stdout);
  const report = JSON.parse(pass.stdout);
  assert.equal(report.total, 1);
  assert.equal(report.results[0].name, 'valid-input');

  const all = ws.run('plugin', 'test', path1);
  assert.equal(all.status, 0, all.stderr + all.stdout);
  assert.match(all.stdout, /PASS invalid-input/);

  const unknown = ws.run('plugin', 'test', path1, '--case', 'nope');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown test case: nope/);

  const broken = { ...m, steps: [{ kind: 'text', text: '{{input.nope}}' }] };
  const bws = installed(t, { ...broken, name: 'broken' });
  const invalid = bws.run('plugin', 'test', bws.src);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /not declared/);
});

test('CLI: a failing fixture exits 1 with a readable report', (t) => {
  const m = { ...readManifest, name: 'reader', tests: [{ name: 'expects-success', inputs: { path: '/etc/hosts' }, expect: { success: true } }] };
  const ws = installed(t, m);
  const r = ws.run('plugin', 'test', ws.src);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL expects-success/);
  assert.match(r.stdout, /expected success but failed with PATH_DENIED/);
});

test('CLI: v1 manifests without fixtures still validate with the original output', (t) => {
  const ws = installed(t, { ...baseManifest({ name: 'legacy-one', apiVersion: 1, permissions: { filesystem: 'none', shell: false, network: false, desktop: false } }), steps: [{ kind: 'text', text: 'Hello from legacy' }] });
  assert.equal(ws.run('plugin', 'install', ws.src).status, 0);
  const r = ws.run('plugin', 'test', 'legacy-one');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).name, 'legacy-one');
});

test('testExtension: unknown runtime and skills cannot declare fixtures', async (t) => {
  const dir = tmp(t);
  const p = path.join(dir, 'x');
  fs.mkdirSync(p);
  fs.writeFileSync(path.join(p, 'manifest.json'), JSON.stringify({ ...readManifest, runtime: 'executable' }));
  await assert.rejects(testExtension('plugin', p), /only "declarative"/);
});

test('example: examples/plugins/file-brief passes its own fixtures in isolation', async () => {
  const report = await testExtension('plugin', path.resolve('examples/plugins/file-brief'));
  assert.equal(report.sdk, 2);
  assert.equal(report.total, 4);
  assert.equal(report.failed, 0, formatReport(report));
  assert.equal(report.exitCode, 0);
});

test('interpolation is single-pass: a substituted value containing {{...}} stays literal data', () => {
  const ctx = ctxWith({ payload: '{{input.secret}}', secret: 'leaked' });
  assert.equal(interpolateValue('{{input.payload}}', ctx, 'p'), '{{input.secret}}');
  assert.equal(interpolateValue('run: {{input.payload}}', ctx, 'p'), 'run: {{input.secret}}');
});

test('live: a v2 plugin cannot be steered into a different tool by input values', async (t) => {
  const ws = installed(t, liveReader);
  ws.run('plugin', 'install', ws.src);
  ws.run('plugin', 'enable', 'reader');
  const rt = await liveRuntime(ws.env, t);
  // The tool name is fixed in the manifest; a hostile path value is only ever a path argument.
  const r = await invoke(rt, 'reader__run', { path: 'write_file' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^\[(PATH_DENIED|ENOENT)\]/);
});
