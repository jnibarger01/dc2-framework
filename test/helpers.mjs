import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRuntime } from '../src/index.mjs';
import { invoke } from '../src/core/server.mjs';

export function tempDir(prefix = 'dc2-test-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** Runtime rooted at `root`, with audit and plugins kept inside the temp dir. */
export async function runtimeFor(root, extraEnv = {}) {
  const env = {
    DC2_ALLOWED_ROOTS: root,
    DC2_AUDIT_LOG: path.join(root, '..', `${path.basename(root)}-audit.jsonl`),
    DC2_PLUGIN_DIR: path.join(root, '..', `${path.basename(root)}-plugins-none`),
    ...extraEnv,
  };
  return buildRuntime(env);
}

/** Calls a tool through the same path the MCP server uses. */
export function call(runtime, name, args = {}) {
  return invoke(runtime, name, args);
}

export function textOf(result) {
  return result.content.map((c) => c.text).join('\n');
}
