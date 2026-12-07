// Adversarial regression tests for findings in the V2 technical review.
// Each test is written to fail on the vulnerable behaviour and pass once it is fixed.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { call, runtimeFor, tempDir, textOf } from './helpers.mjs';
import { Policy, PolicyError } from '../src/core/policy.mjs';
import { redact } from '../src/core/audit.mjs';

let root;
let rt;

before(async () => {
  root = tempDir('dc2-adv-');
  rt = await runtimeFor(root);
});

// P1: dangling symlink inside a root must not let writes land outside it.
test('P1 dangling symlink: append through a dangling link cannot create a file outside the root', async () => {
  const outside = tempDir('dc2-adv-out-');
  const target = path.join(outside, 'created-by-attack.txt');
  const link = path.join(root, 'dangling');
  fs.symlinkSync(target, link); // target does not exist: the link dangles
  const r = await call(rt, 'write_file', { path: link, content: 'pwned', mode: 'append' });
  assert.equal(r.isError, true, 'append through a dangling link must be refused');
  assert.equal(fs.existsSync(target), false, 'nothing may be created outside the root');
});

test('P1 dangling symlink: rewrite through a dangling link is refused too', async () => {
  const outside = tempDir('dc2-adv-out-');
  const target = path.join(outside, 'rewrite-target.txt');
  const link = path.join(root, 'dangling-rw');
  fs.symlinkSync(target, link);
  const r = await call(rt, 'write_file', { path: link, content: 'pwned' });
  assert.equal(r.isError, true);
  assert.equal(fs.existsSync(target), false);
});

test('P1 dangling symlink in an intermediate component is refused', async () => {
  const outside = tempDir('dc2-adv-out-');
  const link = path.join(root, 'dangling-dir');
  fs.symlinkSync(path.join(outside, 'missing-dir'), link);
  const r = await call(rt, 'write_file', { path: path.join(link, 'x.txt'), content: 'x' });
  assert.equal(r.isError, true);
  assert.equal(fs.existsSync(path.join(outside, 'missing-dir')), false);
});

// P1: a protected directory must not be relocated by moving it or an ancestor.
test('P1 protected dir: moving the protected directory itself is refused', async () => {
  const dir = path.join(root, 'protected-dir');
  fs.mkdirSync(dir);
  const audit = path.join(dir, 'audit.jsonl');
  const guarded = await runtimeFor(root, { DC2_AUDIT_LOG: audit });
  fs.writeFileSync(audit, '{"phase":"seed"}\n');
  const r = await call(guarded, 'move_file', { source: dir, destination: path.join(root, 'moved-away') });
  assert.equal(r.isError, true);
  assert.equal(fs.existsSync(audit), true, 'audit log must stay where it is');
});

test('P1 protected dir: moving an ancestor of the protected path is refused', async () => {
  const parent = path.join(root, 'parent-of-audit');
  fs.mkdirSync(path.join(parent, 'logs'), { recursive: true });
  const audit = path.join(parent, 'logs', 'audit.jsonl');
  fs.writeFileSync(audit, '{"phase":"seed"}\n');
  const guarded = await runtimeFor(root, { DC2_AUDIT_LOG: audit });
  const r = await call(guarded, 'move_file', { source: parent, destination: path.join(root, 'elsewhere') });
  assert.equal(r.isError, true);
  assert.equal(fs.existsSync(audit), true);
});

test('P1 protected dir: moving something INTO a protected directory is refused', async () => {
  const dir = path.join(root, 'plugin-like');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(root, 'planted.mjs'), 'export default {}');
  const guarded = await runtimeFor(root, { DC2_PLUGIN_DIR: dir });
  const r = await call(guarded, 'move_file', { source: path.join(root, 'planted.mjs'), destination: path.join(dir, 'plugin.mjs') });
  assert.equal(r.isError, true);
  assert.equal(fs.existsSync(path.join(dir, 'plugin.mjs')), false);
});

// P1: recursive search must not return content from protected files.
test('P1 search: content search does not read the protected audit log', async () => {
  const secretRoot = tempDir('dc2-adv-search-');
  const audit = path.join(secretRoot, 'audit.jsonl');
  fs.writeFileSync(audit, '{"tool":"write_file","args":{"path":"SEARCHMARKER-42"}}\n');
  const guarded = await runtimeFor(secretRoot, { DC2_AUDIT_LOG: audit });
  const r = await call(guarded, 'search_files', { path: secretRoot, pattern: 'SEARCHMARKER', searchType: 'content' });
  assert.doesNotMatch(textOf(r), /SEARCHMARKER/);
});

test('P1 search: file-name search does not list the protected audit file', async () => {
  const secretRoot = tempDir('dc2-adv-search2-');
  const audit = path.join(secretRoot, 'audit-name-visible.jsonl');
  fs.writeFileSync(audit, '{}\n');
  const guarded = await runtimeFor(secretRoot, { DC2_AUDIT_LOG: audit });
  const r = await call(guarded, 'search_files', { path: secretRoot, pattern: 'audit-name-visible' });
  assert.doesNotMatch(textOf(r), /audit-name-visible/);
});

// P2: audit redaction must cover secret values inside strings, not only secret field names.
test('P2 audit: secrets inside a command string are scrubbed from the record', () => {
  const out = redact({ command: 'curl -H "Authorization: Bearer abc123SECRETxyz" --data password=hunter2' });
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /abc123SECRETxyz/);
  assert.doesNotMatch(s, /hunter2/);
});

test('P2 audit: write_file content is recorded as length and hash, not text', () => {
  const out = redact({ tool: 'write_file', args: { path: 'a.txt', content: 'TOP-SECRET-BODY' } }, 0, 'write_file');
  assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET-BODY/);
});

test('P2 audit: AWS-style access key ids are scrubbed', () => {
  const out = redact({ note: 'key AKIAIOSFODNN7EXAMPLE used' });
  assert.doesNotMatch(JSON.stringify(out), /AKIAIOSFODNN7EXAMPLE/);
});

// P2: a timed-out command whose descendant escapes the process group must not hang the call.
test('P1 termination: an escaped descendant holding the output pipe cannot hang run_command', async () => {
  const shellOn = await runtimeFor(root, { DC2_ENABLE_SHELL: '1' });
  const started = Date.now();
  try {
    const r = await call(shellOn, 'run_command', {
      command: "setsid sh -c 'sleep 4243' & sleep 100",
      timeout_ms: 300,
    });
    const parsed = JSON.parse(textOf(r));
    assert.equal(parsed.timedOut, true);
    assert.ok(Date.now() - started < 10000, `returned after ${Date.now() - started} ms`);
  } finally {
    try {
      execFileSync('pkill', ['-f', 'sleep 4243']);
    } catch {
      /* already gone */
    }
  }
});

// P2: search must not read a huge file just to find out it is too large.
test('P2 search: oversized files are skipped by stat, before being read', async () => {
  const big = tempDir('dc2-adv-big-');
  fs.writeFileSync(path.join(big, 'huge.txt'), 'needle\n'.repeat(1000));
  const small = await runtimeFor(big, { DC2_MAX_FILE_BYTES: '100' });
  const r = await call(small, 'search_files', { path: big, pattern: 'needle', searchType: 'content' });
  assert.doesNotMatch(textOf(r), /huge\.txt/);
});

// P2: audit tail must not load the whole log into memory for a small tail request.
test('P2 audit tail: returns the last N records of a large log', async () => {
  const dir = tempDir('dc2-adv-tail-');
  const guarded = await runtimeFor(dir, { DC2_AUDIT_LOG: path.join(dir, '..', `${path.basename(dir)}-audit.jsonl`) });
  for (let i = 0; i < 200; i++) guarded.audit.record({ phase: 'intent', n: i });
  const tail = guarded.audit.tail(3);
  assert.deepEqual(tail.map((r) => r.n), [197, 198, 199]);
});

// Sanity: the policy class itself, used directly.
test('Policy.isProtected is exposed so walkers can check descendants', () => {
  const r = tempDir();
  const p = new Policy([r], { protect: [path.join(r, 'x.log')] });
  assert.equal(typeof p.isProtected, 'function');
  assert.equal(p.isProtected(path.join(r, 'x.log')), true);
  assert.equal(p.isProtected(path.join(r, 'y.log')), false);
  assert.throws(() => p.check(path.join(r, 'x.log')), PolicyError);
});
