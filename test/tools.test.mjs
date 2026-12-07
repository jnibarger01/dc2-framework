import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { call, runtimeFor, tempDir, textOf } from './helpers.mjs';
import { commandNames, assertNotBlocked, cleanEnv } from '../src/tools/process.mjs';

let root;
let rt;

before(async () => {
  root = tempDir();
  rt = await runtimeFor(root);
});

const p = (...s) => path.join(root, ...s);

test('write_file rewrite then append, and read_file round-trips', async () => {
  const w1 = await call(rt, 'write_file', { path: p('a.txt'), content: 'line1\nline2\n' });
  assert.equal(w1.isError, undefined);
  const w2 = await call(rt, 'write_file', { path: p('a.txt'), content: 'line3\n', mode: 'append' });
  assert.equal(w2.isError, undefined);
  const r = await call(rt, 'read_file', { path: p('a.txt') });
  assert.match(textOf(r), /lines 0\.\.3 of 3/);
  assert.match(textOf(r), /line1\nline2\nline3/);
});

test('read_file: negative offset returns the tail', async () => {
  fs.writeFileSync(p('tail.txt'), Array.from({ length: 10 }, (_, i) => `row${i}`).join('\n') + '\n');
  const r = textOf(await call(rt, 'read_file', { path: p('tail.txt'), offset: -2 }));
  assert.match(r, /row8\nrow9$/);
});

test('read_file: positive offset/length pages with a continuation hint', async () => {
  const r = textOf(await call(rt, 'read_file', { path: p('tail.txt'), offset: 0, length: 3 }));
  assert.match(r, /lines 0\.\.3 of 10 - more available: offset=3/);
});

test('read_file: binary files are refused', async () => {
  fs.writeFileSync(p('bin.dat'), Buffer.from([0x89, 0x00, 0x01, 0x02]));
  const r = await call(rt, 'read_file', { path: p('bin.dat') });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /\[BINARY_FILE\]/);
});

test('read_file: files over DC2_MAX_FILE_BYTES are refused', async () => {
  const small = await runtimeFor(root, { DC2_MAX_FILE_BYTES: '1024' });
  fs.writeFileSync(p('big.txt'), 'x'.repeat(2048));
  const r = await call(small, 'read_file', { path: p('big.txt') });
  assert.match(textOf(r), /\[FILE_TOO_LARGE\]/);
});

test('read_file: paths outside the root are denied and the error is coded', async () => {
  const r = await call(rt, 'read_file', { path: '/etc/hostname' });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /\[PATH_DENIED\]/);
});

test('invalid arguments are reported without running the handler', async () => {
  const r = await call(rt, 'write_file', { path: p('x'), content: 42 });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /\[INVALID_ARGS\] content/);
  assert.equal(fs.existsSync(p('x')), false);
});

test('unknown tool name returns UNKNOWN_TOOL', async () => {
  assert.match(textOf(await call(rt, 'does_not_exist', {})), /\[UNKNOWN_TOOL\]/);
});

test('write_file refuses content over DC2_MAX_WRITE_BYTES', async () => {
  const small = await runtimeFor(root, { DC2_MAX_WRITE_BYTES: '10' });
  const r = await call(small, 'write_file', { path: p('toobig.txt'), content: 'x'.repeat(50) });
  assert.match(textOf(r), /\[CONTENT_TOO_LARGE\]/);
});

test('write_file rewrite is atomic: no temp files left behind', async () => {
  await call(rt, 'write_file', { path: p('atomic.txt'), content: 'v1' });
  await call(rt, 'write_file', { path: p('atomic.txt'), content: 'v2' });
  assert.equal(fs.readFileSync(p('atomic.txt'), 'utf8'), 'v2');
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.endsWith('.tmp')), []);
});

test('edit_block replaces exactly the expected number of occurrences', async () => {
  fs.writeFileSync(p('code.ts'), 'const a = 1;\nconst b = 1;\n');
  const ok = await call(rt, 'edit_block', {
    file_path: p('code.ts'),
    old_string: 'const a = 1;',
    new_string: 'const a = 2;',
  });
  assert.equal(ok.isError, undefined);
  assert.equal(fs.readFileSync(p('code.ts'), 'utf8'), 'const a = 2;\nconst b = 1;\n');
});

test('edit_block refuses when the match count differs and leaves the file unchanged', async () => {
  fs.writeFileSync(p('dup.ts'), 'x;\nx;\n');
  const r = await call(rt, 'edit_block', { file_path: p('dup.ts'), old_string: 'x;', new_string: 'y;' });
  assert.match(textOf(r), /\[MATCH_COUNT_MISMATCH\] found 2 occurrence\(s\), expected 1/);
  assert.equal(fs.readFileSync(p('dup.ts'), 'utf8'), 'x;\nx;\n');
  const ok = await call(rt, 'edit_block', {
    file_path: p('dup.ts'),
    old_string: 'x;',
    new_string: 'y;',
    expected_replacements: 2,
  });
  assert.equal(ok.isError, undefined);
});

test('create_directory and list_directory: depth, [DIR]/[FILE] markers, no symlink follow', async () => {
  await call(rt, 'create_directory', { path: p('proj', 'src', 'deep') });
  fs.writeFileSync(p('proj', 'src', 'index.ts'), '');
  fs.symlinkSync(root, p('proj', 'loop'));

  const d1 = textOf(await call(rt, 'list_directory', { path: p('proj'), depth: 1 }));
  assert.match(d1, /\[DIR\] src/);
  assert.doesNotMatch(d1, /src\/index\.ts/);

  const d2 = textOf(await call(rt, 'list_directory', { path: p('proj'), depth: 2 }));
  assert.match(d2, /\[FILE\] src\/index\.ts/);
  assert.match(d2, /\[DIR\] src\/deep/);
  assert.doesNotMatch(d2, /src\/deep\//); // depth 3 content is not shown at depth 2
  assert.match(d2, /\[LINK\] loop/);
});

test('list_directory: nested directories are capped with a WARNING line', async () => {
  const capped = await runtimeFor(root, { DC2_MAX_LIST_ENTRIES: '3' });
  fs.mkdirSync(p('wide', 'inner'), { recursive: true });
  for (let i = 0; i < 8; i++) fs.writeFileSync(p('wide', 'inner', `f${i}`), '');
  const out = textOf(await call(capped, 'list_directory', { path: p('wide'), depth: 2 }));
  assert.match(out, /\[WARNING\] inner: 5 items hidden \(showing first 3 of 8\)/);
});

test('move_file refuses to overwrite and moves when destination is free', async () => {
  fs.writeFileSync(p('m1.txt'), 'one');
  fs.writeFileSync(p('m2.txt'), 'two');
  const clash = await call(rt, 'move_file', { source: p('m1.txt'), destination: p('m2.txt') });
  assert.match(textOf(clash), /\[DESTINATION_EXISTS\]/);
  assert.equal(fs.readFileSync(p('m2.txt'), 'utf8'), 'two');
  const ok = await call(rt, 'move_file', { source: p('m1.txt'), destination: p('m3.txt') });
  assert.equal(ok.isError, undefined);
  assert.equal(fs.existsSync(p('m1.txt')), false);
});

test('read_multiple_files reports per-file errors without stopping', async () => {
  fs.writeFileSync(p('ok1.txt'), 'hello');
  const out = textOf(await call(rt, 'read_multiple_files', { paths: [p('ok1.txt'), p('missing.txt')] }));
  assert.match(out, /hello/);
  assert.match(out, /missing\.txt: ERROR/);
});

test('get_file_info reports type and size', async () => {
  const out = textOf(await call(rt, 'get_file_info', { path: p('ok1.txt') }));
  assert.match(out, /type: file/);
  assert.match(out, /size: 5/);
});

test('search_files: name search and content search with filePattern', async () => {
  fs.mkdirSync(p('search', 'nested'), { recursive: true });
  fs.writeFileSync(p('search', 'alpha.ts'), 'export const needle = 1;\nnothing here\n');
  fs.writeFileSync(p('search', 'nested', 'beta.md'), 'needle in markdown\n');
  fs.writeFileSync(p('search', '.hidden.ts'), 'needle hidden\n');

  const names = textOf(await call(rt, 'search_files', { path: p('search'), pattern: 'alpha' }));
  assert.match(names, /1 result\(s\)/);
  assert.match(names, /alpha\.ts/);

  const content = textOf(
    await call(rt, 'search_files', { path: p('search'), pattern: 'needle', searchType: 'content', filePattern: '*.ts' }),
  );
  assert.match(content, /alpha\.ts:1: export const needle/);
  assert.doesNotMatch(content, /beta\.md/);
  assert.doesNotMatch(content, /hidden/);
});

test('search_files: maxResults caps output and says so', async () => {
  fs.mkdirSync(p('many'), { recursive: true });
  for (let i = 0; i < 5; i++) fs.writeFileSync(p('many', `hit${i}.txt`), 'x');
  const out = textOf(await call(rt, 'search_files', { path: p('many'), pattern: 'hit', maxResults: 2 }));
  assert.match(out, /^2 result\(s\)/);
  assert.match(out, /stopped at maxResults=2/);
});

test('search_files: invalid regex is INVALID_PATTERN; literalSearch treats it as text', async () => {
  const bad = await call(rt, 'search_files', { path: p('many'), pattern: '(' });
  assert.match(textOf(bad), /\[INVALID_PATTERN\]/);
  const literal = await call(rt, 'search_files', { path: p('many'), pattern: '(', literalSearch: true });
  assert.equal(literal.isError, undefined);
});

test('shell tools are absent when DC2_ENABLE_SHELL is off (fail-closed)', async () => {
  assert.equal(rt.registry.has('run_command'), false);
  const r = await call(rt, 'run_command', { command: 'echo hi' });
  assert.match(textOf(r), /\[UNKNOWN_TOOL\]/);
});

test('get_config and list_tools expose state without secrets', async () => {
  const cfg = textOf(await call(rt, 'get_config', {}));
  assert.match(cfg, /"enableShell": false/);
  const tools = textOf(await call(rt, 'list_tools', {}));
  assert.match(tools, /read_file\tread\tcore/);
});

test('every tool call is audited with intent and result records', async () => {
  await call(rt, 'get_file_info', { path: p('ok1.txt') });
  const tail = rt.audit.tail(2);
  assert.equal(tail[0].phase, 'intent');
  assert.equal(tail[1].phase, 'result');
  assert.equal(tail[1].ok, true);
});

test('failed calls are audited with an error code', async () => {
  await call(rt, 'read_file', { path: '/etc/hostname' });
  const tail = rt.audit.tail(1);
  assert.equal(tail[0].ok, false);
  assert.equal(tail[0].errorCode, 'PATH_DENIED');
});

test('the audit log cannot be read or rewritten by tools, even inside an allowed root', async () => {
  const auditInRoot = path.join(root, 'audit-in-root.jsonl');
  const guarded = await runtimeFor(root, { DC2_AUDIT_LOG: auditInRoot });
  await call(guarded, 'get_file_info', { path: p('ok1.txt') });
  assert.ok(fs.existsSync(auditInRoot));
  const w = await call(guarded, 'write_file', { path: auditInRoot, content: '{}\n' });
  assert.match(textOf(w), /\[PROTECTED_PATH\]/);
  const r = await call(guarded, 'read_file', { path: auditInRoot });
  assert.match(textOf(r), /\[PROTECTED_PATH\]/);
});

test('audit failure refuses the call: nothing runs when the intent cannot be recorded', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'blocker'), 'file');
  const broken = await runtimeFor(root, { DC2_AUDIT_LOG: path.join(dir, 'blocker', 'audit.jsonl') });
  const target = p('should-not-exist.txt');
  const r = await call(broken, 'write_file', { path: target, content: 'x' });
  assert.match(textOf(r), /\[AUDIT_UNAVAILABLE\]/);
  assert.equal(fs.existsSync(target), false);
});

// ---- process helpers (pure) ----

test('commandNames extracts the executable from each segment', () => {
  assert.deepEqual(commandNames('FOO=1 ls -la | grep x && /usr/bin/MKFS /dev/sda'), ['ls', 'grep', 'mkfs']);
});

test('assertNotBlocked catches blocked commands in later pipeline segments', () => {
  assert.throws(() => assertNotBlocked('echo ok; dd if=/dev/zero of=x', ['dd']), /\[COMMAND_BLOCKED\]|blocked list/);
  assert.doesNotThrow(() => assertNotBlocked('echo dd', ['dd']));
});

test('cleanEnv strips secret-like variables but keeps PATH', () => {
  const out = cleanEnv({ PATH: '/bin', GITHUB_TOKEN: 'x', DB_PASSWORD: 'y', HOME: '/h', AWS_SECRET_ACCESS_KEY: 'z' });
  assert.deepEqual(Object.keys(out).sort(), ['HOME', 'PATH']);
});

test('run_command: works only when enabled, runs in the root, and is audited', async () => {
  const shellOn = await runtimeFor(root, { DC2_ENABLE_SHELL: '1' });
  const r = await call(shellOn, 'run_command', { command: 'echo hello-v2 && pwd' });
  const parsed = JSON.parse(textOf(r));
  assert.equal(parsed.exitCode, 0);
  assert.match(parsed.stdout, /hello-v2/);
  assert.equal(parsed.stdout.trim().split('\n').at(-1), root);
});

test('run_command: blocked command is refused before spawning', async () => {
  const shellOn = await runtimeFor(root, { DC2_ENABLE_SHELL: '1' });
  const blocked = await call(shellOn, 'run_command', { command: 'dd if=/dev/zero of=/dev/null count=1' });
  assert.match(textOf(blocked), /\[COMMAND_BLOCKED\]/);
});

test('run_command: timeout kills the process group and reports timedOut', async () => {
  const shellOn = await runtimeFor(root, { DC2_ENABLE_SHELL: '1' });
  const started = Date.now();
  const r = await call(shellOn, 'run_command', { command: 'sleep 30', timeout_ms: 300 });
  const parsed = JSON.parse(textOf(r));
  assert.equal(parsed.timedOut, true);
  assert.ok(Date.now() - started < 10000, 'should return shortly after the timeout');
});

test('run_command: output is capped at DC2_OUTPUT_CAP_BYTES', async () => {
  const shellOn = await runtimeFor(root, { DC2_ENABLE_SHELL: '1', DC2_OUTPUT_CAP_BYTES: '1024' });
  const parsed = JSON.parse(textOf(await call(shellOn, 'run_command', { command: 'head -c 20000 /dev/zero | tr "\\0" a' })));
  assert.equal(parsed.truncated, true);
  assert.ok(parsed.stdout.length <= 1024);
});

test('run_command: cwd outside the allowed roots is denied', async () => {
  const shellOn = await runtimeFor(root, { DC2_ENABLE_SHELL: '1' });
  const r = await call(shellOn, 'run_command', { command: 'pwd', cwd: '/' });
  assert.match(textOf(r), /\[PATH_DENIED\]/);
});
