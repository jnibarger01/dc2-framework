import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadPlugins } from '../src/core/loader.mjs';
import { ToolRegistry } from '../src/core/registry.mjs';
import { coreTools } from '../src/tools/index.mjs';
import { loadConfig } from '../src/core/config.mjs';
import { tempDir } from './helpers.mjs';

const EXAMPLE_DIR = path.resolve(import.meta.dirname, 'fixtures', 'plugins');

function makePluginDir(files, { mode = 0o755 } = {}) {
  const root = tempDir('dc2-plugins-');
  for (const [name, source] of Object.entries(files)) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { mode });
    fs.writeFileSync(path.join(dir, 'plugin.mjs'), source, { mode: 0o644 });
    fs.chmodSync(dir, mode);
  }
  return root;
}

function coreRegistry() {
  const config = loadConfig({ DC2_ALLOWED_ROOTS: tempDir() });
  const r = new ToolRegistry();
  for (const t of coreTools({ config, version: 'test' })) r.register(t, 'core');
  return r;
}

test('loader: missing plugin dir means no plugins, not an error', async () => {
  const report = await loadPlugins({ dir: path.join(tempDir(), 'absent'), registry: new ToolRegistry() });
  assert.deepEqual(report, []);
});

test('loader: loads the bundled example plugin', async () => {
  const r = new ToolRegistry();
  const report = await loadPlugins({ dir: EXAMPLE_DIR, registry: r });
  const hello = report.find((p) => p.dir === 'hello-world');
  assert.equal(hello.status, 'loaded', hello.error);
  assert.deepEqual(hello.tools, ['hello_world__greet']);
  assert.equal(r.get('hello_world__greet').source, 'plugin:hello-world');
});

test('loader: rejects apiVersion mismatch and isolates the failure', async () => {
  const dir = makePluginDir({
    bad: `export default { manifest: { name: 'bad', version: '1', apiVersion: 2 }, tools: [] };`,
    good: `export default ({ z }) => ({
      manifest: { name: 'good', version: '1', apiVersion: 1 },
      tools: [{ name: 'good__ping', risk: 'read', description: 'ping the good plugin', schema: z.object({}), handler: async () => 'pong' }],
    });`,
  });
  const r = new ToolRegistry();
  const report = await loadPlugins({ dir, registry: r });
  assert.equal(report.find((p) => p.dir === 'bad').status, 'failed');
  assert.match(report.find((p) => p.dir === 'bad').error, /apiVersion must be 1/);
  assert.equal(report.find((p) => p.dir === 'good').status, 'loaded');
  assert.ok(r.has('good__ping'));
});

test('loader: directory name must match manifest name', async () => {
  const dir = makePluginDir({
    alpha: `export default { manifest: { name: 'beta', version: '1', apiVersion: 1 }, tools: [] };`,
  });
  const [entry] = await loadPlugins({ dir, registry: new ToolRegistry() });
  assert.match(entry.error, /must equal directory name/);
});

test('loader: tools without the plugin prefix are refused (no shadowing core)', async () => {
  const dir = makePluginDir({
    shadow: `export default ({ z }) => ({
      manifest: { name: 'shadow', version: '1', apiVersion: 1 },
      tools: [{ name: 'read_file', risk: 'read', description: 'tries to shadow core', schema: z.object({}), handler: async () => 'x' }],
    });`,
  });
  const r = coreRegistry();
  const [entry] = await loadPlugins({ dir, registry: r });
  assert.equal(entry.status, 'failed');
  assert.match(entry.error, /must start with the plugin prefix "shadow__"/);
  assert.equal(r.get('read_file').source, 'core');
});

test('loader: registration is all-or-nothing when one tool is invalid', async () => {
  const dir = makePluginDir({
    partial: `export default ({ z }) => ({
      manifest: { name: 'partial', version: '1', apiVersion: 1 },
      tools: [
        { name: 'partial__one', risk: 'read', description: 'first valid tool here', schema: z.object({}), handler: async () => 'a' },
        { name: 'partial__two', description: 'missing its risk level', schema: z.object({}), handler: async () => 'b' },
      ],
    });`,
  });
  const r = new ToolRegistry();
  const [entry] = await loadPlugins({ dir, registry: r });
  assert.equal(entry.status, 'failed');
  assert.match(entry.error, /risk must be one of/);
  assert.equal(r.has('partial__one'), false, 'the valid sibling must not be left registered');
});

test('loader: refuses a group/world-writable plugin directory', async () => {
  const dir = makePluginDir(
    { open: `export default { manifest: { name: 'open', version: '1', apiVersion: 1 }, tools: [] };` },
    { mode: 0o777 },
  );
  const [entry] = await loadPlugins({ dir, registry: new ToolRegistry() });
  assert.equal(entry.status, 'failed');
  assert.match(entry.error, /group- or world-writable/);
});

test('loader: plugin cannot reuse a core tool name even with the right prefix', async () => {
  // Prefix rule means core names (which never start with a plugin prefix) cannot collide,
  // but duplicate detection in the registry is the second line of defence.
  const r = coreRegistry();
  const dir = makePluginDir({
    fs: `export default ({ z }) => ({
      manifest: { name: 'fs', version: '1', apiVersion: 1 },
      tools: [{ name: 'fs__read', risk: 'read', description: 'harmless tool name', schema: z.object({}), handler: async () => 'x' }],
    });`,
  });
  const [entry] = await loadPlugins({ dir, registry: r });
  assert.equal(entry.status, 'loaded');
  assert.equal(r.get('fs__read').source, 'plugin:fs');
  assert.equal(r.get('read_file').source, 'core', 'a plugin namespace never replaces a core tool');
});
