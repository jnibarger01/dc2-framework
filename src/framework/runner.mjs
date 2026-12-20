// Execution for declarative plugins (SDK v2) and their manifest-defined fixtures.
//
// One execution path serves both live calls (`<name>__run` through the MCP server) and fixture
// tests, so a passing fixture exercises the same code as production. Every call step still goes
// through the server's invoke(), which applies argument validation, path policy, the audit log and
// the mode/shell gates. Declarative steps cannot widen their permissions: the tool name is fixed at
// install time and is never interpolated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyDefaults, validate, deepEqual } from './schema.mjs';
import { interpolateValue } from './interpolate.mjs';

export const MAX_TESTS = 32;

export function codedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * A call step's result is the parsed JSON when its single text item is a JSON object or array,
 * otherwise the raw text (single text item) or the content array (anything else). This is fixed
 * and deterministic, so {{step.N.result.field}} works for tools that return JSON.
 */
export function parseStepResult(content) {
  if (content.length === 1 && content[0].type === 'text') {
    const text = content[0].text;
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        // Not JSON after all: keep the text.
      }
    }
    return text;
  }
  return structuredClone(content);
}

/**
 * Runs a v2 declarative plugin. `runCall(tool, args)` must resolve to an MCP-style result
 * ({ isError, content }). `mocks` maps call-step indexes to { result } or { error: { code, message } }.
 * `fixture` is only present inside fixture tests.
 */
export async function runDeclarative(m, rawInputs, { runCall, mocks = {}, fixture = null }) {
  let inputs = null;
  if (m.inputs) {
    inputs = applyDefaults(m.inputs, rawInputs ?? {});
    const problems = validate(m.inputs, inputs, 'inputs');
    if (problems.length) {
      throw codedError('INVALID_ARGS', problems.map((p) => `${p.path}: ${p.message}`).join('; '));
    }
  }
  const ctx = { inputs, fixture, results: [], completed: new Set(), stepIndex: 0 };
  const out = [];
  for (let i = 0; i < m.steps.length; i++) {
    const step = m.steps[i];
    const where = `steps[${i}]`;
    ctx.stepIndex = i;
    if (step.kind === 'text') {
      const text = interpolateValue(step.text, ctx, `${where}.text`);
      ctx.results[i] = text;
      ctx.completed.add(i);
      out.push(text);
      continue;
    }
    const args = interpolateValue(step.args, ctx, `${where}.args`);
    if (Object.hasOwn(mocks, i)) {
      const mock = mocks[i];
      if (Object.hasOwn(mock, 'error')) {
        throw codedError(mock.error.code ?? 'STEP_FAILED', `${where} (${step.tool}): ${mock.error.message}`);
      }
      ctx.results[i] = structuredClone(mock.result);
      ctx.completed.add(i);
      out.push([{ type: 'text', text: JSON.stringify(mock.result) }]);
      continue;
    }
    const r = await runCall(step.tool, args);
    if (r.isError) {
      const text = r.content[0].text;
      const code = /^\[([A-Z_]+)\]/.exec(text)?.[1] ?? 'STEP_FAILED';
      throw codedError(code, `${where} (${step.tool}): ${text}`);
    }
    ctx.results[i] = parseStepResult(r.content);
    ctx.completed.add(i);
    out.push(r.content);
  }
  if (!Object.hasOwn(m, 'return')) return out;
  ctx.stepIndex = m.steps.length;
  const value = interpolateValue(m.return, ctx, 'return');
  if (m.outputs) {
    const problems = validate(m.outputs, value, 'output');
    if (problems.length) throw codedError('OUTPUT_INVALID', problems.map((p) => `${p.path}: ${p.message}`).join('; '));
  }
  return value;
}

function isSafeRelative(rel) {
  return rel.length > 0 && !path.isAbsolute(rel) && !rel.includes('\\') && rel.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

function seedWorkspace(workspace, files) {
  for (const [rel, content] of Object.entries(files)) {
    if (!isSafeRelative(rel)) throw Error(`workspace file "${rel}" must be a relative path inside the workspace`);
    const target = path.join(workspace, rel);
    if (!target.startsWith(workspace + path.sep)) throw Error(`workspace file "${rel}" escapes the workspace`);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
  }
}

function judge(expect, outcome) {
  const problems = [];
  if (expect.success) {
    if (!outcome.ok) problems.push(`expected success but failed with ${outcome.code}: ${outcome.message}`);
    else if (Object.hasOwn(expect, 'output') && !deepEqual(expect.output, outcome.output)) {
      problems.push(`output mismatch: expected ${JSON.stringify(expect.output)}, got ${JSON.stringify(outcome.output)}`);
    }
  } else if (outcome.ok) {
    problems.push('expected failure but the plugin succeeded');
  } else {
    if (expect.error !== undefined && expect.error !== outcome.code) problems.push(`expected error ${expect.error} but got ${outcome.code}`);
    if (expect.message !== undefined && !outcome.message.includes(expect.message)) problems.push(`expected message containing "${expect.message}" but got "${outcome.message}"`);
  }
  return problems;
}

/**
 * Runs one fixture in a fresh temporary workspace with its own restricted runtime and audit log.
 * No production credentials or config are read: the environment is built from scratch.
 */
async function runOne(m, t, createRuntime, { invoke }) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dc2-fixture-')));
  try {
    const workspace = path.join(base, 'workspace');
    fs.mkdirSync(workspace, { mode: 0o700 });
    seedWorkspace(workspace, t.workspace?.files ?? {});
    const runtime = await createRuntime({
      DC2_MODE: 'restricted',
      DC2_ALLOWED_ROOTS: workspace,
      DC2_AUDIT_LOG: path.join(base, 'audit.jsonl'),
      DC2_PLUGIN_DIR: path.join(base, 'no-plugins'),
      DC2_ENABLE_SHELL: '0',
      DC2_UNPROTECT: '',
    });
    const fixture = { workspace };
    const inputs = interpolateValue(t.inputs ?? {}, { inputs: null, fixture, results: [], completed: new Set(), stepIndex: 0 }, `tests.${t.name}.inputs`);
    let outcome;
    try {
      const output = await runDeclarative(m, inputs, {
        runCall: (tool, args) => invoke(runtime, tool, args),
        mocks: t.mocks ?? {},
        fixture,
      });
      outcome = { ok: true, output };
    } catch (err) {
      outcome = { ok: false, code: err.code ?? 'TOOL_ERROR', message: err.message };
    }
    const problems = judge(t.expect, outcome);
    return { name: t.name, status: problems.length ? 'fail' : 'pass', problems, code: outcome.ok ? null : outcome.code, output: outcome.ok ? outcome.output : undefined };
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

/** Runs the selected fixtures (all when `cases` is empty). Exit codes: 0 all pass, 1 a failure, 2 usage. */
export async function runFixtures(m, { cases = [], createRuntime, invoke }) {
  const declared = new Set(m.tests.map((t) => t.name));
  const unknown = cases.filter((c) => !declared.has(c));
  if (unknown.length) throw Object.assign(new Error(`unknown test case: ${unknown.join(', ')} (declared: ${[...declared].join(', ')})`), { exitCode: 2 });
  const selected = cases.length ? m.tests.filter((t) => cases.includes(t.name)) : m.tests;
  const results = [];
  for (const t of selected) results.push(await runOne(m, t, createRuntime, { invoke }));
  const failed = results.filter((r) => r.status === 'fail').length;
  return {
    plugin: m.name,
    sdk: m.apiVersion,
    total: results.length,
    passed: results.length - failed,
    failed,
    results,
    exitCode: failed ? 1 : 0,
  };
}

/** Human-readable report. Machine-readable output is the JSON report itself. */
export function formatReport(report) {
  const lines = [`${report.plugin} (SDK v${report.sdk}): ${report.passed} passed, ${report.failed} failed of ${report.total}`];
  for (const r of report.results) {
    lines.push(`${r.status === 'pass' ? 'PASS' : 'FAIL'} ${r.name}`);
    for (const p of r.problems) lines.push(`     - ${p}`);
  }
  return lines.join('\n');
}
