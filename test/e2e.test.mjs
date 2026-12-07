// Spawns the real server over stdio and talks to it with the official MCP client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { tempDir } from './helpers.mjs';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.mjs');

async function connect(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { PATH: process.env.PATH, ...env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'dc2-e2e', version: '0.0.0' });
  await client.connect(transport);
  return { client, close: () => client.close() };
}

test('e2e: lists core tools with JSON schemas over stdio', async () => {
  const root = tempDir();
  const { client, close } = await connect({
    DC2_ALLOWED_ROOTS: root,
    DC2_AUDIT_LOG: path.join(root, '..', `${path.basename(root)}-e2e-audit.jsonl`),
    DC2_PLUGIN_DIR: path.join(root, '..', `${path.basename(root)}-no-plugins`),
  });
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const expected of ['read_file', 'write_file', 'edit_block', 'list_directory', 'search_files', 'get_audit_tail']) {
      assert.ok(names.includes(expected), `missing ${expected}`);
    }
    assert.ok(!names.includes('run_command'), 'shell must be off by default');
    const read = tools.find((t) => t.name === 'read_file');
    assert.equal(read.inputSchema.type, 'object');
    assert.ok(read.inputSchema.required.includes('path'));
  } finally {
    await close();
  }
});

test('e2e: write, read and edit through the protocol; denied path is a tool error', async () => {
  const root = tempDir();
  const { client, close } = await connect({
    DC2_ALLOWED_ROOTS: root,
    DC2_AUDIT_LOG: path.join(root, '..', `${path.basename(root)}-e2e2-audit.jsonl`),
    DC2_PLUGIN_DIR: path.join(root, '..', `${path.basename(root)}-no-plugins2`),
  });
  try {
    const file = path.join(root, 'hello.txt');
    const w = await client.callTool({ name: 'write_file', arguments: { path: file, content: 'hi there\n' } });
    assert.notEqual(w.isError, true);

    const e = await client.callTool({
      name: 'edit_block',
      arguments: { file_path: file, old_string: 'hi', new_string: 'hello' },
    });
    assert.notEqual(e.isError, true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'hello there\n');

    const r = await client.callTool({ name: 'read_file', arguments: { path: file } });
    assert.match(r.content[0].text, /hello there/);

    const denied = await client.callTool({ name: 'read_file', arguments: { path: '/etc/hostname' } });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /\[PATH_DENIED\]/);

    const bad = await client.callTool({ name: 'read_file', arguments: {} });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /\[INVALID_ARGS\]/);
  } finally {
    await close();
  }
});

test('e2e: a plugin dropped into the plugin dir appears as a tool', async () => {
  const root = tempDir();
  const pluginRoot = tempDir('dc2-plugins-e2e-');
  const pluginDir = path.join(pluginRoot, 'hello-world');
  fs.mkdirSync(pluginDir, { mode: 0o755 });
  fs.copyFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugins', 'hello-world', 'plugin.mjs'),
    path.join(pluginDir, 'plugin.mjs'),
  );
  const { client, close } = await connect({
    DC2_ALLOWED_ROOTS: root,
    DC2_AUDIT_LOG: path.join(root, '..', `${path.basename(root)}-e2e3-audit.jsonl`),
    DC2_PLUGIN_DIR: pluginRoot,
  });
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === 'hello_world__greet'));
    const out = await client.callTool({ name: 'hello_world__greet', arguments: { name: 'Developer' } });
    assert.equal(out.content[0].text, 'Hello, Developer!');
    const plugins = await client.callTool({ name: 'list_plugins', arguments: {} });
    assert.match(plugins.content[0].text, /"status": "loaded"/);
  } finally {
    await close();
  }
});
