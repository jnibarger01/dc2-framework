// Regression tests for the second review (findings 4-7 and the get_config path exposure).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { call, runtimeFor, tempDir, textOf } from './helpers.mjs';
import { loadPlugins } from '../src/core/loader.mjs';
import { ToolRegistry } from '../src/core/registry.mjs';
import { redact } from '../src/core/audit.mjs';
import { cleanEnv } from '../src/tools/process.mjs';

let root;
before(() => {
  root = tempDir('dc2-rev2-');
});

// Finding 4: the top level of list_directory must be capped too.
test('list_directory: the top-level directory is capped, with a warning', async () => {
  const dir = path.join(root, 'wide-top');
  fs.mkdirSync(dir);
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), '');
  const rt = await runtimeFor(root, { DC2_MAX_LIST_ENTRIES: '3' });
  const out = textOf(await call(rt, 'list_directory', { path: dir, depth: 1 }));
  assert.equal(out.split('\n').filter((l) => l.startsWith('[FILE]')).length, 3);
  assert.match(out, /\[WARNING\] \.: 5 items hidden \(showing first 3 of 8\)/);
});

// Finding 6: read_multiple_files must bound total output.
test('read_multiple_files: total returned text is capped by DC2_OUTPUT_CAP_BYTES', async () => {
  const dir = path.join(root, 'multi');
  fs.mkdirSync(dir);
  const paths = [];
  for (let i = 0; i < 6; i++) {
    const p = path.join(dir, `big${i}.txt`);
    fs.writeFileSync(p, 'y'.repeat(4000));
    paths.push(p);
  }
  const rt = await runtimeFor(root, { DC2_OUTPUT_CAP_BYTES: '1024' });
  const out = textOf(await call(rt, 'read_multiple_files', { paths }));
  assert.ok(Buffer.byteLength(out, 'utf8') < 1024 + 600, `output was ${Buffer.byteLength(out, 'utf8')} bytes`);
  assert.match(out, /TRUNCATED at total output cap|SKIPPED total output cap/);
});

// Finding 5: an untrusted plugin ROOT must disable plugins, not throw.
test('loader: a group-writable plugin root returns a failed report instead of throwing', async () => {
  const pluginRoot = path.join(root, 'plugins-open');
  fs.mkdirSync(pluginRoot);
  fs.chmodSync(pluginRoot, 0o777);
  const report = await loadPlugins({ dir: pluginRoot, registry: new ToolRegistry() });
  assert.equal(report.length, 1);
  assert.equal(report[0].status, 'failed');
  assert.match(report[0].error, /plugin root refused: .*group- or world-writable/);
});

test('startup: a bad plugin root does not stop core tools from starting', async () => {
  const pluginRoot = path.join(root, 'plugins-open-2');
  fs.mkdirSync(pluginRoot);
  fs.chmodSync(pluginRoot, 0o777);
  const rt = await runtimeFor(root, { DC2_PLUGIN_DIR: pluginRoot });
  assert.equal(rt.registry.has('read_file'), true);
  const out = textOf(await call(rt, 'read_file', { path: path.join(root, 'nothing-here.txt') }));
  assert.match(out, /\[(ENOENT|TOOL_ERROR)\]|no such file/i);
});

// Finding 7: redaction must catch bare key names, not only api_key.
test('audit: bare key-style field names are redacted', () => {
  const out = redact({ args: { accessKey: 'AK1', github_key: 'GH1', encryption_key: 'EK1', keyName: 'ok-visible-is-fine-to-hide' } });
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /AK1|GH1|EK1/);
});

test('env filter: bare KEY variables are not passed to commands', () => {
  const env = cleanEnv({ PATH: '/bin', GPG_KEY: 'x', ENCRYPTION_KEY: 'y', HOME: '/h' });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
});

// Protected locations must not be disclosed by get_config.
test('get_config: does not reveal the audit log or plugin directory', async () => {
  const dir = tempDir('dc2-rev2-cfg-');
  const audit = path.join(dir, 'secret-audit-location.jsonl');
  const rt = await runtimeFor(dir, { DC2_AUDIT_LOG: audit, DC2_PLUGIN_DIR: path.join(dir, 'secret-plugin-location') });
  const out = textOf(await call(rt, 'get_config', {}));
  assert.doesNotMatch(out, /secret-audit-location|secret-plugin-location/);
  assert.match(out, /"maxFileBytes"/);
});
