import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { loadConfig, DEFAULT_BLOCKED_COMMANDS } from '../src/core/config.mjs';
import { Policy, PolicyError } from '../src/core/policy.mjs';
import { AuditLog, redact } from '../src/core/audit.mjs';
import { ToolRegistry } from '../src/core/registry.mjs';
import { tempDir } from './helpers.mjs';

const goodTool = (name = 'demo_tool') => ({
  name,
  risk: 'read',
  description: 'A demo tool used by the tests.',
  schema: z.object({ x: z.string() }),
  handler: async () => 'ok',
});

test('config: defaults are fail-closed (shell off, no roots granted)', () => {
  const c = loadConfig({}, { homedir: '/home/alice' });
  assert.equal(c.enableShell, false);
  assert.deepEqual([...c.allowedRoots], [], 'with DC2_ALLOWED_ROOTS unset, nothing is inferred from home');
  assert.deepEqual([...c.blockedCommands], [...DEFAULT_BLOCKED_COMMANDS]);
});

test('config: empty DC2_ALLOWED_ROOTS grants nothing', () => {
  const c = loadConfig({ DC2_ALLOWED_ROOTS: '' }, { homedir: '/home/alice' });
  assert.deepEqual([...c.allowedRoots], []);
});

test('config: malformed numeric and boolean values throw instead of falling back', () => {
  assert.throws(() => loadConfig({ DC2_MAX_FILE_BYTES: 'ten' }), /DC2_MAX_FILE_BYTES/);
  assert.throws(() => loadConfig({ DC2_COMMAND_TIMEOUT_MS: '999999999' }), /between 1 and 600000/);
  assert.throws(() => loadConfig({ DC2_ENABLE_SHELL: 'yes' }), /DC2_ENABLE_SHELL/);
});

test('policy: allows paths inside a root, including not-yet-existing ones', () => {
  const root = tempDir();
  const p = new Policy([root]);
  assert.equal(p.check(path.join(root, 'new', 'file.txt')), path.join(root, 'new', 'file.txt'));
});

test('policy: rejects .. traversal and sibling-prefix tricks', () => {
  const root = tempDir();
  const sibling = `${root}-evil`;
  fs.mkdirSync(sibling);
  const p = new Policy([root]);
  assert.throws(() => p.check(path.join(root, '..', path.basename(sibling), 'x')), PolicyError);
  assert.throws(() => p.check(sibling), PolicyError);
});

test('policy: a symlink inside the root that points outside is denied', () => {
  const root = tempDir();
  const outside = tempDir();
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  fs.symlinkSync(outside, path.join(root, 'link'));
  const p = new Policy([root]);
  assert.throws(() => p.check(path.join(root, 'link', 'secret.txt')), PolicyError);
});

test('policy: protected paths are denied even inside an allowed root', () => {
  const root = tempDir();
  const auditFile = path.join(root, 'audit.jsonl');
  const p = new Policy([root], { protect: [auditFile] });
  assert.throws(() => p.check(auditFile), (err) => err.code === 'PROTECTED_PATH');
  assert.throws(() => p.check(path.join(root, 'audit.jsonl', 'x')), (err) => err.code === 'PROTECTED_PATH');
  assert.equal(p.check(path.join(root, 'other.txt')), path.join(root, 'other.txt'));
});

test('policy: rejects NUL bytes and empty paths', () => {
  const p = new Policy([tempDir()]);
  assert.throws(() => p.check('a\0b'), PolicyError);
  assert.throws(() => p.check(''), PolicyError);
});

test('registry: rejects bad names, missing risk, duplicates', () => {
  const r = new ToolRegistry();
  assert.throws(() => r.validate({ ...goodTool(), name: 'Bad-Name' }), /invalid tool name/);
  const { risk, ...noRisk } = goodTool();
  assert.throws(() => r.validate(noRisk), /risk must be one of/);
  r.register(goodTool(), 'core');
  assert.throws(() => r.register(goodTool(), 'plugin:x'), /duplicate tool name "demo_tool"/);
});

test('registry: exposes JSON schema and derived annotations', () => {
  const r = new ToolRegistry();
  r.register({ ...goodTool(), risk: 'exec' }, 'core');
  const [t] = r.toMcpTools();
  assert.equal(t.inputSchema.type, 'object');
  assert.equal(t.inputSchema.properties.x.type, 'string');
  assert.equal(t.inputSchema.$schema, undefined);
  assert.equal(t.annotations.destructiveHint, true);
  assert.equal(t.annotations.readOnlyHint, false);
});

test('audit: redacts secret-looking keys and truncates long strings', () => {
  const out = redact({ path: 'a', apiKey: 'abc', nested: { Password: 'p', ok: 1 }, big: 'x'.repeat(1000) });
  assert.equal(out.apiKey, '[REDACTED]');
  assert.equal(out.nested.Password, '[REDACTED]');
  assert.equal(out.nested.ok, 1);
  assert.match(out.big, /\[\+700 chars, sha256:[0-9a-f]{16}\]$/);
});

test('audit: writes JSONL with mode 0600 and tails the last lines', () => {
  const dir = tempDir();
  const log = new AuditLog(path.join(dir, 'sub', 'audit.jsonl'));
  log.record({ phase: 'intent', tool: 'a' });
  log.record({ phase: 'result', tool: 'a', ok: true });
  const tail = log.tail(1);
  assert.equal(tail.length, 1);
  assert.equal(tail[0].phase, 'result');
  const mode = fs.statSync(path.join(dir, 'sub', 'audit.jsonl')).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('audit: record() throws when the log cannot be written (fail-closed input)', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'blocker'), 'i am a file');
  const log = new AuditLog(path.join(dir, 'blocker', 'audit.jsonl'));
  assert.throws(() => log.record({ phase: 'intent' }));
});
