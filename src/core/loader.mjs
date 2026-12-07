// Plugin loader.
//
// Layout:  <pluginDir>/<plugin-name>/plugin.mjs
// Contract (API version 1), default export either an object or a function:
//   export default ({ z, log }) => ({
//     manifest: { name: 'hello-world', version: '1.0.0', apiVersion: 1 },
//     tools: [ { name: 'hello_world__greet', risk: 'read', description, schema, handler } ],
//   });
// Rules (fail-closed):
//   - the directory name must equal manifest.name
//   - plugin names are lowercase words joined by single '-' (no '_', no '--'), 2-41 chars,
//     and may not be a reserved name (core, dc2, desktop-commander, ...)
//   - every tool name must be "<name with '-' -> '_'>__<tool>", so the "__" separator is
//     unambiguous: a plugin cannot shadow core tools or another plugin's namespace
//   - the plugin dir and EVERY entry under it must be owned by the current user and not
//     group/other-writable; symlinks anywhere in the plugin dir are refused
//   - a plugin is registered all-or-nothing: if any tool fails validation, none are registered
//   - one broken plugin never prevents the others (or core tools) from loading
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

export const API_VERSION = 1;
// Lowercase words separated by single hyphens. No underscore, so the "__" namespace separator
// can never appear inside a plugin name.
const PLUGIN_NAME_RE = /^(?=.{2,41}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// Names that would look like the server itself or upstream Desktop Commander.
export const RESERVED_PLUGIN_NAMES = Object.freeze([
  'core', 'dc2', 'desktop-commander', 'desktop-commander-v2', 'mcp', 'system',
]);

function assertTrustedPath(p, stat) {
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new Error(`${p} is not owned by the current user`);
  }
  if (stat.mode & 0o022) {
    throw new Error(`${p} is group- or world-writable (mode ${(stat.mode & 0o777).toString(8)})`);
  }
}

const MAX_PLUGIN_ENTRIES = 2000;

/**
 * Trust-checks EVERY entry under a plugin directory, not just plugin.mjs: an entry file can import
 * siblings, and a writable sibling is as good as a writable entry file. Symlinks are refused
 * outright, because their target can sit anywhere and change after this check. Uses lstat, so
 * nothing is followed during the walk. Fails closed on a tree larger than MAX_PLUGIN_ENTRIES.
 */
function assertTrustedTree(dir) {
  const stack = [dir];
  let seen = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (++seen > MAX_PLUGIN_ENTRIES) throw new Error(`plugin tree has more than ${MAX_PLUGIN_ENTRIES} entries`);
      const full = path.join(current, entry.name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`${full} is a symlink; plugins may not contain symlinks`);
      assertTrustedPath(full, st);
      if (st.isDirectory()) stack.push(full);
    }
  }
}

async function resolveExport(exported, dirName) {
  const log = (msg) => console.error(`[dc2:plugin:${dirName}] ${msg}`);
  const value = typeof exported === 'function' ? await exported({ z, log }) : exported;
  if (!value || typeof value !== 'object') throw new Error('default export must be an object or a function returning one');
  const { manifest, tools } = value;
  if (!manifest || typeof manifest !== 'object') throw new Error('manifest is required');
  if (manifest.apiVersion !== API_VERSION) {
    throw new Error(`apiVersion must be ${API_VERSION}, got ${manifest.apiVersion}`);
  }
  if (!PLUGIN_NAME_RE.test(manifest.name ?? '')) {
    throw new Error(`invalid plugin name "${manifest.name}" (lowercase words joined by "-", 2-41 chars)`);
  }
  if (RESERVED_PLUGIN_NAMES.includes(manifest.name)) throw new Error(`plugin name "${manifest.name}" is reserved`);
  if (manifest.name !== dirName) throw new Error(`manifest.name "${manifest.name}" must equal directory name "${dirName}"`);
  if (typeof manifest.version !== 'string') throw new Error('manifest.version must be a string');
  if (!Array.isArray(tools) || tools.length === 0) throw new Error('tools must be a non-empty array');
  return { manifest, tools };
}

/** Validate every tool first, then register all of them. Returns the registered names. */
function registerAtomically(registry, { manifest, tools }) {
  const prefix = `${manifest.name.replace(/-/g, '_')}__`;
  const seen = new Set();
  for (const tool of tools) {
    if (typeof tool?.name !== 'string' || !tool.name.startsWith(prefix)) {
      throw new Error(`tool "${tool?.name}" must start with the plugin prefix "${prefix}"`);
    }
    if (seen.has(tool.name)) throw new Error(`duplicate tool "${tool.name}" inside plugin`);
    seen.add(tool.name);
    registry.validate(tool, { allowNamespace: true });
  }
  const source = `plugin:${manifest.name}`;
  for (const tool of tools) registry.register(tool, source);
  return tools.map((t) => t.name);
}

/**
 * Loads all plugins under `dir`. Returns a report array, one entry per plugin directory.
 * A missing plugin directory is not an error; it simply means no plugins.
 */
export async function loadPlugins({ dir, registry }) {
  if (!fs.existsSync(dir)) return [];
  // An untrusted plugin ROOT disables plugins only. It must not stop core tools from starting.
  try {
    assertTrustedPath(dir, fs.statSync(dir));
  } catch (err) {
    return [{ dir: path.basename(dir), status: 'failed', plugin: null, version: null, tools: [], error: `plugin root refused: ${err.message}` }];
  }

  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  const report = [];
  for (const entry of entries) {
    const status = { dir: entry.name, status: 'failed', plugin: null, version: null, tools: [], error: null };
    report.push(status);
    try {
      const pluginDir = path.join(dir, entry.name);
      const entryFile = path.join(pluginDir, 'plugin.mjs');
      assertTrustedPath(pluginDir, fs.statSync(pluginDir));
      const entryStat = fs.lstatSync(entryFile);
      if (entryStat.isSymbolicLink()) throw new Error(`${entryFile} is a symlink; plugins may not contain symlinks`);
      assertTrustedPath(entryFile, entryStat);
      assertTrustedTree(pluginDir);

      const mod = await import(pathToFileURL(entryFile).href);
      const plugin = await resolveExport(mod.default, entry.name);
      status.tools = registerAtomically(registry, plugin);
      status.plugin = plugin.manifest.name;
      status.version = plugin.manifest.version;
      status.status = 'loaded';
    } catch (err) {
      status.error = err.message;
    }
  }
  return report;
}
