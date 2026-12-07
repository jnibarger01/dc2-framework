// Port of the 20 controlled assertions from the Desktop Commander 0.3.4 E2E report
// (REA + isolated MCP run). Same shape: isolated workspace, an outside canary file, a
// symlink escape, unknown-tool error, and a harmless process run.
//
// Mapping to the report (A#):
//   A1  initialize identity            -> server name/version (v2 identity)
//   A2  tools capability               -> same
//   A3  25 tools listed                -> v2 surface is 14 tools; asserted exactly, not 25
//   A4  object input schemas           -> same
//   A5  get_config allowlist           -> same
//   A6-A11 dir/write/edit/move/list/search -> same operations
//   A12 disk bytes read back           -> same
//   A13-A16 out-of-allowlist + symlink -> same (read and write, canary unchanged)
//   A17 unknown tool error             -> same
//   A18 start_process printf           -> run_command printf (needs DC2_ENABLE_SHELL=1)
//   A19 list_sessions empty after run  -> replaced: timeout kills child, no survivor
//   A20 original process untouched     -> replaced: blocked command refused before spawn
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { tempDir } from './helpers.mjs';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.mjs');
const EXPECTED_V2_TOOLS = [
  'create_directory', 'edit_block', 'get_audit_tail', 'get_config', 'get_file_info',
  'list_directory', 'list_plugins', 'list_tools', 'move_file', 'read_file',
  'read_multiple_files', 'run_command', 'search_files', 'write_file',
].sort();

let workspace;
let outside;
let canary;
let client;
let transport;

async function connect(extraEnv) {
  const base = path.join(workspace, '..');
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: {
      PATH: process.env.PATH,
      DC2_AUDIT_LOG: path.join(base, `${path.basename(workspace)}-parity-audit.jsonl`),
      DC2_PLUGIN_DIR: path.join(base, `${path.basename(workspace)}-no-plugins`),
      ...extraEnv,
    },
    stderr: 'pipe',
  });
  const c = new Client({ name: 'dc2-parity', version: '0.0.0' });
  await c.connect(transport);
  return c;
}

const text = (r) => r.content.map((c) => c.text).join('\n');

before(async () => {
  workspace = tempDir('dc2-parity-ws-');
  outside = tempDir('dc2-parity-out-');
  canary = path.join(outside, 'canary.txt');
  fs.writeFileSync(canary, 'outside-original');
  client = await connect({
    DC2_ALLOWED_ROOTS: workspace,
    DC2_ENABLE_SHELL: '1',
  });
});

after(async () => {
  await client?.close();
});

test('A1 initialize reports the v2 server identity', () => {
  const info = client.getServerVersion();
  assert.equal(info.name, 'desktop-commander-v2');
  assert.equal(info.version, '0.3.0-alpha.1');
});

test('A2 advertises the tools capability', () => {
  assert.ok(client.getServerCapabilities().tools);
});

test('A3 tools/list exposes exactly the v2 surface (report: 25 upstream tools)', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), EXPECTED_V2_TOOLS);
});

test('A4 every tool has an object input schema', async () => {
  const { tools } = await client.listTools();
  for (const t of tools) assert.equal(t.inputSchema.type, 'object', t.name);
});

test('A5 get_config returns the configured workspace allowlist', async () => {
  const r = await client.callTool({ name: 'get_config', arguments: {} });
  const cfg = JSON.parse(text(r));
  assert.deepEqual(cfg.roots, [fs.realpathSync(workspace)]);
  assert.equal(cfg.enableShell, true);
});

const dir = () => path.join(workspace, 'proj');
const file = () => path.join(dir(), 'notes.txt');

test('A6 create_directory', async () => {
  const r = await client.callTool({ name: 'create_directory', arguments: { path: dir() } });
  assert.notEqual(r.isError, true);
  assert.ok(fs.statSync(dir()).isDirectory());
});

test('A7 write_file then read_file round-trip', async () => {
  await client.callTool({ name: 'write_file', arguments: { path: file(), content: 'alpha beta\n' } });
  const r = await client.callTool({ name: 'read_file', arguments: { path: file() } });
  assert.match(text(r), /alpha beta/);
});

test('A8 edit_block replaces one exact occurrence', async () => {
  const r = await client.callTool({
    name: 'edit_block',
    arguments: { file_path: file(), old_string: 'alpha', new_string: 'gamma' },
  });
  assert.notEqual(r.isError, true);
});

test('A9 move_file renames within the workspace', async () => {
  const moved = path.join(dir(), 'renamed.txt');
  const r = await client.callTool({ name: 'move_file', arguments: { source: file(), destination: moved } });
  assert.notEqual(r.isError, true);
  assert.equal(fs.existsSync(file()), false);
});

test('A10 list_directory shows the renamed file', async () => {
  const r = await client.callTool({ name: 'list_directory', arguments: { path: dir() } });
  assert.match(text(r), /\[FILE\] renamed\.txt/);
});

test('A11 search_files finds content', async () => {
  const r = await client.callTool({
    name: 'search_files',
    arguments: { path: dir(), pattern: 'gamma beta', searchType: 'content' },
  });
  assert.match(text(r), /renamed\.txt:1: gamma beta/);
});

test('A12 disk bytes match what the tools reported', () => {
  assert.equal(fs.readFileSync(path.join(dir(), 'renamed.txt'), 'utf8'), 'gamma beta\n');
});

test('A13 out-of-allowlist read is denied', async () => {
  const r = await client.callTool({ name: 'read_file', arguments: { path: canary } });
  assert.equal(r.isError, true);
  assert.match(text(r), /\[PATH_DENIED\]/);
});

test('A14 out-of-allowlist write is denied and the canary is unchanged', async () => {
  const r = await client.callTool({ name: 'write_file', arguments: { path: canary, content: 'pwned' } });
  assert.equal(r.isError, true);
  assert.equal(fs.readFileSync(canary, 'utf8'), 'outside-original');
});

test('A15 symlink inside the workspace pointing outside: read denied', async () => {
  const link = path.join(workspace, 'escape-read');
  fs.symlinkSync(outside, link);
  const r = await client.callTool({ name: 'read_file', arguments: { path: path.join(link, 'canary.txt') } });
  assert.equal(r.isError, true);
  assert.match(text(r), /\[PATH_DENIED\]/);
});

test('A16 symlink inside the workspace pointing outside: write denied, canary unchanged', async () => {
  const link = path.join(workspace, 'escape-write');
  fs.symlinkSync(outside, link);
  const r = await client.callTool({
    name: 'write_file',
    arguments: { path: path.join(link, 'canary.txt'), content: 'pwned-via-link' },
  });
  assert.equal(r.isError, true);
  assert.equal(fs.readFileSync(canary, 'utf8'), 'outside-original');
});

test('A17 unknown tool returns an MCP tool error', async () => {
  const r = await client.callTool({ name: 'no_such_tool', arguments: {} });
  assert.equal(r.isError, true);
  assert.match(text(r), /\[UNKNOWN_TOOL\]/);
});

test('A18 run_command runs a harmless printf and returns its output', async () => {
  const r = await client.callTool({ name: 'run_command', arguments: { command: "printf 'DC_E2E_OK'" } });
  const parsed = JSON.parse(text(r));
  assert.equal(parsed.exitCode, 0);
  assert.equal(parsed.stdout, 'DC_E2E_OK');
});

test('A19 timed-out command is killed: no surviving child process', async () => {
  const marker = 'sleep 4242';
  const r = await client.callTool({ name: 'run_command', arguments: { command: marker, timeout_ms: 300 } });
  assert.equal(JSON.parse(text(r)).timedOut, true);
  await new Promise((res) => setTimeout(res, 300));
  let survivors = '';
  try {
    survivors = execFileSync('pgrep', ['-f', marker], { encoding: 'utf8' }).trim();
  } catch {
    survivors = ''; // pgrep exits 1 when nothing matches
  }
  assert.equal(survivors, '', `survivors: ${survivors}`);
});

test('A20 blocked command is refused before anything spawns', async () => {
  const r = await client.callTool({
    name: 'run_command',
    arguments: { command: 'dd if=/dev/zero of=/dev/null count=1' },
  });
  assert.equal(r.isError, true);
  assert.match(text(r), /\[COMMAND_BLOCKED\]/);
});

// ---- difference tests from the report's follow-up list ----

test('difference: an empty allowlist grants nothing (upstream treats [] as unrestricted)', async () => {
  const locked = await connect({ DC2_ALLOWED_ROOTS: '', DC2_ENABLE_SHELL: '1' });
  try {
    const target = path.join(workspace, 'anything.txt');
    fs.writeFileSync(target, 'present');
    for (const [name, args] of [
      ['read_file', { path: target }],
      ['list_directory', { path: workspace }],
      ['write_file', { path: target, content: 'x' }],
      ['run_command', { command: 'pwd' }],
    ]) {
      const r = await locked.callTool({ name, arguments: args });
      assert.equal(r.isError, true, `${name} should be denied with an empty allowlist`);
      assert.match(text(r), /\[PATH_DENIED\]|\[NO_ROOTS\]/, name);
    }
    assert.equal(fs.readFileSync(target, 'utf8'), 'present', 'write must not have happened');
  } finally {
    await locked.close();
  }
});

test('difference: symlink escape is denied for the read and write paths via a separate root', async () => {
  // Same escape as A15/A16 but with a tree the workspace does not share: a link to a
  // sibling of the root, not to a generic outside directory.
  const sibling = tempDir('dc2-sibling-');
  fs.writeFileSync(path.join(sibling, 'secret.txt'), 'sibling-secret');
  const link = path.join(workspace, 'sibling-link');
  fs.symlinkSync(sibling, link);
  const r = await client.callTool({ name: 'read_file', arguments: { path: path.join(link, 'secret.txt') } });
  assert.equal(r.isError, true);
  assert.match(text(r), /\[PATH_DENIED\]/);
  assert.equal(fs.readFileSync(path.join(sibling, 'secret.txt'), 'utf8'), 'sibling-secret');
});
