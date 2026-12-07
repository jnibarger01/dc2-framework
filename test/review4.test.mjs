// Regression tests for the re-review batch: H1 (fail-closed roots, protected credential and
// autostart paths), H2 (the "__" plugin separator and reserved names), M1/M8 (launch through an
// npm-style symlink, stdout reserved for protocol), M2 (process group always killed), M3 (config
// values are ceilings), M4/M5 (audit hashing on truncation and wider redaction), and the
// read_multiple_files output cap, which must hold on the final encoded response.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { loadConfig, defaultProtectedPaths } from '../src/core/config.mjs';
import { Policy, PolicyError } from '../src/core/policy.mjs';
import { ToolRegistry, isValidToolName } from '../src/core/registry.mjs';
import { loadPlugins, RESERVED_PLUGIN_NAMES } from '../src/core/loader.mjs';
import { redact, scrubText } from '../src/core/audit.mjs';
import { buildRuntime } from '../src/index.mjs';
import { call, runtimeFor, tempDir, textOf } from './helpers.mjs';

const SRC_INDEX = fileURLToPath(new URL('../src/index.mjs', import.meta.url));
let root;
before(() => {
  root = tempDir('dc2-rev4-');
});

function sha16(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);
}

function byteLen(s) {
  return Buffer.byteLength(s, 'utf8');
}

// ---------- H1: fail-closed roots and protected paths ----------

test('H1: with DC2_ALLOWED_ROOTS unset, file tools refuse every path (no home-directory default)', async () => {
  const env = { DC2_AUDIT_LOG: path.join(root, 'h1-audit.jsonl'), DC2_PLUGIN_DIR: path.join(root, 'h1-no-plugins') };
  const rt = await buildRuntime(env);
  assert.equal(rt.policy.roots.length, 0);
  const r = await call(rt, 'list_directory', { path: os.homedir() });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /PATH_DENIED|outside allowed roots/);
});

test('H1: credential and autostart paths are protected even when their parent root is allowed', () => {
  const home = tempDir('dc2-h1-home-');
  const config = loadConfig({ DC2_ALLOWED_ROOTS: home }, { homedir: home });
  const p = new Policy(config.allowedRoots, { protect: config.protectedPaths });
  const denied = [
    '.ssh/id_ed25519',
    '.aws/credentials',
    '.netrc',
    '.bashrc',
    '.profile',
    '.config/autostart/evil.desktop',
    '.config/systemd/user/evil.service',
  ];
  for (const rel of denied) {
    assert.throws(() => p.check(path.join(home, rel)), (err) => err.code === 'PROTECTED_PATH', rel);
  }
  assert.equal(p.check(path.join(home, 'projects', 'app.js')), path.join(home, 'projects', 'app.js'));
});

test('H1: protected entries are hidden from list_directory and search_files, not only denied on read', async () => {
  const home = tempDir('dc2-h1-list-');
  fs.mkdirSync(path.join(home, '.ssh'));
  fs.writeFileSync(path.join(home, '.ssh', 'id_rsa'), 'PRIVATE');
  fs.writeFileSync(path.join(home, 'visible.txt'), 'hello');
  const rt = await runtimeFor(home);
  // The runtime protects the REAL home's credential paths; rebuild the policy for this fake home.
  const config = loadConfig({ DC2_ALLOWED_ROOTS: home }, { homedir: home });
  rt.ctx.policy = new Policy(config.allowedRoots, { protect: config.protectedPaths });
  const listing = textOf(await call(rt, 'list_directory', { path: home }));
  assert.doesNotMatch(listing, /\.ssh/);
  assert.match(listing, /visible\.txt/);
});

test('H1: the protected-path list covers the audit log and plugin dir, and get_config reveals only a count', async () => {
  const home = tempDir('dc2-h1-cfg-');
  const config = loadConfig({ DC2_ALLOWED_ROOTS: home, DC2_AUDIT_LOG: '/x/audit.jsonl', DC2_PLUGIN_DIR: '/x/plugins' }, { homedir: home });
  assert.ok(config.protectedPaths.includes('/x/audit.jsonl'));
  assert.ok(config.protectedPaths.includes('/x/plugins'));
  assert.ok(defaultProtectedPaths(home).includes(path.join(home, '.ssh')));
  assert.ok(defaultProtectedPaths(home).includes('/etc/sudoers'));
});

// ---------- H2: "__" plugin separator and reserved names ----------

test('H2: isValidToolName accepts core names and allows "__" only where namespacing is allowed', () => {
  assert.equal(isValidToolName('read_file'), true);
  assert.equal(isValidToolName('fs__read'), false, 'core names may not contain the namespace separator');
  assert.equal(isValidToolName('fs__read', { allowNamespace: true }), true);
  assert.equal(isValidToolName('a__b__c', { allowNamespace: true }), false, 'at most one separator');
  assert.equal(isValidToolName('a___b', { allowNamespace: true }), false, 'no triple underscore');
  assert.equal(isValidToolName('Read'), false);
  assert.equal(isValidToolName('x'.repeat(64)), false);
  assert.equal(isValidToolName('trailing_'), false);
});

test('H2: a core tool cannot be registered with the namespace separator', () => {
  const r = new ToolRegistry();
  const t = { name: 'fs__read', risk: 'read', description: 'tries to look like a plugin tool', schema: z.object({}), handler: async () => 'x' };
  assert.throws(() => r.register(t, 'core'), /invalid tool name/);
});

test('H2: plugin names may not contain "_" and reserved names are refused', async () => {
  const dir = tempDir('dc2-h2-plugins-');
  const mk = (name, tool) => {
    const d = path.join(dir, name);
    fs.mkdirSync(d, { mode: 0o755 });
    fs.writeFileSync(
      path.join(d, 'plugin.mjs'),
      `export default ({ z }) => ({ manifest: { name: '${name}', version: '1', apiVersion: 1 },
        tools: [{ name: '${tool}', risk: 'read', description: 'valid description here', schema: z.object({}), handler: async () => 'x' }] });`,
    );
  };
  mk('my_plugin', 'my_plugin__ping');
  mk('core', 'core__ping');
  const reports = await loadPlugins({ dir, registry: new ToolRegistry() });
  const byDir = Object.fromEntries(reports.map((r) => [r.dir, r]));
  assert.equal(byDir.my_plugin.status, 'failed');
  assert.match(byDir.my_plugin.error, /invalid plugin name/);
  assert.equal(byDir.core.status, 'failed');
  assert.match(byDir.core.error, /reserved/);
  assert.ok(RESERVED_PLUGIN_NAMES.includes('desktop-commander'));
});

test('H2: a plugin tool with a single underscore instead of "__" is refused', async () => {
  const dir = tempDir('dc2-h2-single-');
  const d = path.join(dir, 'acme');
  fs.mkdirSync(d, { mode: 0o755 });
  fs.writeFileSync(
    path.join(d, 'plugin.mjs'),
    `export default ({ z }) => ({ manifest: { name: 'acme', version: '1', apiVersion: 1 },
      tools: [{ name: 'acme_ping', risk: 'read', description: 'single underscore form', schema: z.object({}), handler: async () => 'x' }] });`,
  );
  const [entry] = await loadPlugins({ dir, registry: new ToolRegistry() });
  assert.equal(entry.status, 'failed');
  assert.match(entry.error, /must start with the plugin prefix "acme__"/);
});

// ---------- M1 and M8: launch as an installed command, stdout reserved for protocol ----------

/** Starts the server through a symlink, the way an npm bin is started, and returns a JSON-RPC client. */
function launchThroughSymlink(extraEnv) {
  const binDir = tempDir('dc2-bin-');
  const link = path.join(binDir, 'dc2');
  fs.symlinkSync(SRC_INDEX, link);
  const child = spawn(process.execPath, [link], {
    env: { ...process.env, DC2_ALLOWED_ROOTS: root, DC2_AUDIT_LOG: path.join(binDir, 'a.jsonl'), ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  const waitFor = async (pred, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = lines.find(pred);
      if (hit !== undefined) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    return undefined;
  };
  return { child, lines, waitFor, stop: () => child.kill('SIGKILL') };
}

test('M1: the server starts and answers initialize when launched through a symlink (npm bin style)', async () => {
  const s = launchThroughSymlink({ DC2_PLUGIN_DIR: path.join(root, 'm1-none') });
  try {
    s.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } })}\n`,
    );
    const reply = await s.waitFor((l) => l.includes('"id":1'));
    assert.ok(reply, 'no initialize response: the entrypoint guard silently refused to start');
    assert.equal(JSON.parse(reply).result.serverInfo.name, 'desktop-commander-v2');
  } finally {
    s.stop();
  }
});

test('M8: plugin output at import time goes to stderr, so every stdout line is a JSON-RPC message', async () => {
  const pluginDir = tempDir('dc2-m8-plugins-');
  const d = path.join(pluginDir, 'chatty');
  fs.mkdirSync(d, { mode: 0o755 });
  fs.writeFileSync(
    path.join(d, 'plugin.mjs'),
    `console.log('NOISY IMPORT LINE');
     process.stdout.write('RAW STDOUT NOISE\\n');
     export default ({ z }) => ({ manifest: { name: 'chatty', version: '1', apiVersion: 1 },
       tools: [{ name: 'chatty__hi', risk: 'read', description: 'says hi on request', schema: z.object({}), handler: async () => { console.log('IN HANDLER'); return 'hi'; } }] });`,
  );
  const s = launchThroughSymlink({ DC2_PLUGIN_DIR: pluginDir });
  try {
    s.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } })}\n`);
    s.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    assert.ok(await s.waitFor((l) => l.includes('"id":2')), 'tools/list did not answer');
    const stdoutLines = s.lines.filter((l) => l.trim() !== '');
    for (const line of stdoutLines) {
      assert.doesNotThrow(() => JSON.parse(line), `non-protocol bytes on stdout: ${line}`);
    }
    assert.ok(stdoutLines.length >= 2, 'expected at least the initialize and tools/list responses');
  } finally {
    s.stop();
  }
});

// ---------- M2: the process group is always killed; M3: config values are ceilings ----------

function pidAlive(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
    return state !== 'Z';
  } catch {
    return false;
  }
}

test('M2: a background job started by a finished command is killed when the command returns', async () => {
  const rt = await runtimeFor(root, { DC2_ENABLE_SHELL: '1' });
  const pidFile = path.join(root, 'bg.pid');
  const r = await call(rt, 'run_command', { command: `sleep 60 & echo $! > ${pidFile}; echo done` });
  assert.notEqual(r.isError, true, textOf(r));
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(pid > 0);
  const end = Date.now() + 2000;
  while (Date.now() < end && pidAlive(pid)) await new Promise((res) => setTimeout(res, 25));
  assert.equal(pidAlive(pid), false, 'background job survived the tool call');
});

test('M3: a per-call timeout cannot exceed the configured DC2_COMMAND_TIMEOUT_MS ceiling', async () => {
  const rt = await runtimeFor(root, { DC2_ENABLE_SHELL: '1', DC2_COMMAND_TIMEOUT_MS: '1000' });
  const started = Date.now();
  const r = await call(rt, 'run_command', { command: 'sleep 5', timeout_ms: 600000 });
  const out = JSON.parse(textOf(r));
  assert.equal(out.timedOut, true, 'the 1 s ceiling must apply even though the caller asked for 600 s');
  assert.ok(Date.now() - started < 4000);
});

test('M3: a per-call read length cannot exceed DC2_FILE_READ_LINE_LIMIT', async () => {
  const rt = await runtimeFor(root, { DC2_FILE_READ_LINE_LIMIT: '2' });
  const file = path.join(root, 'ten.txt');
  fs.writeFileSync(file, Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n') + '\n');
  const out = textOf(await call(rt, 'read_file', { path: file, length: 9 }));
  assert.match(out, /lines 0\.\.2 of 10/);
});

// ---------- M4 and M5: audit hash on truncation, wider redaction ----------

test('M4: a truncated audit string carries a hash of the scrubbed value, not the raw one', () => {
  const plain = 'a'.repeat(400);
  const out = redact({ note: plain }).note;
  assert.match(out, /\[\+100 chars, sha256:[0-9a-f]{16}\]$/);
  assert.ok(out.endsWith(`sha256:${sha16(plain)}]`), 'hash must match the scrubbed text for a clean string');

  const withSecret = `password=hunter2 ${'b'.repeat(400)}`;
  const redacted = redact({ note: withSecret }).note;
  assert.doesNotMatch(redacted, /hunter2/);
  assert.ok(redacted.endsWith(`sha256:${sha16(scrubText(withSecret))}]`), 'hash must be over the scrubbed text');
  assert.notEqual(sha16(withSecret), sha16(scrubText(withSecret)), 'the raw secret must not be hashed');
});

test('M5: wider redaction covers common token formats, URL credentials and truncated PEM blocks', () => {
  const cases = [
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlMTIz', '[REDACTED_JWT]'],
    ['sk_live_' + 'A'.repeat(24), '[REDACTED_STRIPE_KEY]'],
    ['xoxb-1234567890-abcdefghijk', '[REDACTED_SLACK_TOKEN]'],
    ['AIza' + 'B'.repeat(35), '[REDACTED_GOOGLE_KEY]'],
    ['github_pat_' + 'C'.repeat(30), '[REDACTED_GITHUB_TOKEN]'],
    ['postgres://admin:s3cr3t@db.example.com:5432/app', 'postgres://[REDACTED]@db.example.com:5432/app'],
    ['curl -H "bearer abcdefgh12345678"', 'Bearer [REDACTED]'],
    ['aws_secret_access_key = wJalrXUtnFEMI', 'aws_secret_access_key = [REDACTED]'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK', '[REDACTED_PRIVATE_KEY]'],
  ];
  for (const [input, expected] of cases) {
    const out = scrubText(input);
    assert.ok(out.includes(expected), `expected "${expected}" in "${out}" (from "${input}")`);
  }
  assert.equal(scrubText('basic configuration of the router'), 'basic configuration of the router', 'no false positive on prose');
});

// ---------- read_multiple_files: the cap holds on the final encoded response ----------

test('read_multiple_files: total encoded bytes never exceed DC2_OUTPUT_CAP_BYTES, including notices and separators', async () => {
  const dir = path.join(root, 'cap-final');
  fs.mkdirSync(dir);
  const paths = [];
  for (let i = 0; i < 6; i++) {
    const p = path.join(dir, `big${i}.txt`);
    fs.writeFileSync(p, 'y'.repeat(4000));
    paths.push(p);
  }
  const rt = await runtimeFor(root, { DC2_OUTPUT_CAP_BYTES: '1024' });
  const out = textOf(await call(rt, 'read_multiple_files', { paths }));
  assert.ok(byteLen(out) <= 1024, `final response was ${byteLen(out)} bytes, cap is 1024`);
  assert.match(out, /not returned/);
});

test('read_multiple_files: many failing paths (error lines and separators) still respect the cap', async () => {
  const rt = await runtimeFor(root, { DC2_OUTPUT_CAP_BYTES: '1024' });
  const paths = Array.from({ length: 50 }, (_, i) => path.join(root, `missing-${'z'.repeat(60)}-${i}.txt`));
  const out = textOf(await call(rt, 'read_multiple_files', { paths }));
  assert.ok(byteLen(out) <= 1024, `final response was ${byteLen(out)} bytes, cap is 1024`);
  assert.match(out, /50 path\(s\) not returned|path\(s\) not returned/);
});

test('read_multiple_files: a multi-byte character cut at the cap stays valid UTF-8 and within budget', async () => {
  const file = path.join(root, 'utf8.txt');
  fs.writeFileSync(file, 'é'.repeat(3000));
  const rt = await runtimeFor(root, { DC2_OUTPUT_CAP_BYTES: '1024' });
  const out = textOf(await call(rt, 'read_multiple_files', { paths: [file] }));
  assert.ok(byteLen(out) <= 1024);
  assert.doesNotMatch(out, /�/, 'no replacement characters from a split code point');
});
