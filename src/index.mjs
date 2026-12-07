#!/usr/bin/env node
// Entrypoint: builds the runtime, loads core + plugin tools, serves MCP over stdio.
// stdout is the protocol channel: all diagnostics go to stderr.
import fs from 'node:fs';
import os from 'node:os';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, rootsCoveringHome } from './core/config.mjs';
import { Policy } from './core/policy.mjs';
import { AuditLog } from './core/audit.mjs';
import { ToolRegistry } from './core/registry.mjs';
import { loadPlugins } from './core/loader.mjs';
import { createServer, SERVER_VERSION, invoke } from './core/server.mjs';
import { registerExtensions } from './framework/extensions.mjs';
import { z } from 'zod';
import { registerWorkers } from './framework/workers.mjs';
import { registerSandbox } from './framework/sandbox-tools.mjs';
import { coreTools } from './tools/index.mjs';

export async function buildRuntime(env = process.env) {
  const config = loadConfig(env);
  // protectedPaths already contains the audit log, the plugin dir, and the credential/autostart defaults.
  const policy = new Policy(config.allowedRoots, { protect: config.protectedPaths });
  const audit = new AuditLog(config.auditFile);
  const registry = new ToolRegistry();

  for (const tool of coreTools({ config, version: SERVER_VERSION })) registry.register(tool, 'core');
  const pluginReport = env.DC2_FRAMEWORK_STATE ? [] : await loadPlugins({ dir: config.pluginDir, registry });

  const ctx = { config, policy, audit, registry, pluginReport, framework: Boolean(env.DC2_FRAMEWORK_STATE) };
  const runtime = { config, policy, audit, registry, pluginReport, ctx };
  if (env.DC2_FRAMEWORK_STATE) registerExtensions(registry, z, invoke, runtime, {allowDrafts: env.DC2_ENABLE_DRAFTS === '1'});
  if (env.DC2_FRAMEWORK_STATE && env.DC2_ENABLE_SANDBOX === '1' && process.platform === 'linux') registerSandbox(registry);
  if (env.DC2_FRAMEWORK_STATE && env.DC2_ENABLE_WORKERS === '1' && process.platform === 'linux') registerWorkers(registry);
  return runtime;
}

/**
 * stdout carries JSON-RPC and nothing else. Any other write (console.log from plugin code, a stray
 * process.stdout.write) would corrupt the stream, so those go to stderr. The returned stream is
 * the only path to real stdout, and only the MCP transport uses it.
 */
function reserveStdoutForProtocol() {
  const realStdoutWrite = process.stdout.write.bind(process.stdout);
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  process.stdout.write = (chunk, ...rest) => process.stderr.write(chunk, ...rest);
  return new Writable({
    write(chunk, encoding, callback) {
      realStdoutWrite(chunk, encoding, callback);
    },
  });
}

export async function serveStdio(env = process.env) {
  const protocolOut = reserveStdoutForProtocol();
  const runtime = await buildRuntime(env);
  for (const p of runtime.pluginReport) {
    if (p.status === 'failed') console.error(`[dc2] plugin "${p.dir}" not loaded: ${p.error}`);
  }
  if (runtime.policy.roots.length === 0) {
    console.error('[dc2] DC2_ALLOWED_ROOTS is empty: every file and search path will be refused until roots are set');
  }
  const { mode } = runtime.config;
  console.error(
    `[dc2] mode=${mode} shell=${runtime.config.enableShell ? 'on' : 'off'} ` +
      `blockedCommands=${runtime.config.blockedCommands.length}`,
  );
  for (const r of rootsCoveringHome(runtime.config.allowedRoots, os.homedir())) {
    // In trusted/full mode a home-wide root is the point of the mode, so say so instead of warning.
    const prefix = mode === 'restricted' ? 'WARNING: ' : `${mode} mode: `;
    console.error(
      `[dc2] ${prefix}root ${r} covers the home directory. Only the protected list stands between ` +
        'tools and every dotfile, credential and agent config there.' +
        (mode === 'restricted' ? ' Prefer narrower roots.' : ''),
    );
  }
  if (runtime.config.unprotected.length > 0) {
    console.error(`[dc2] DC2_UNPROTECT released: ${runtime.config.unprotected.join(', ')}`);
  }
  const server = createServer(runtime);
  await server.connect(new StdioServerTransport(process.stdin, protocolOut));
  console.error(`[dc2] ready: ${runtime.registry.list().length} tools, roots=${runtime.policy.roots.join(':') || '(none)'}`);
}

// Compare the REAL path of argv[1]. An npm bin is a symlink (node_modules/.bin/dc2 -> src/index.mjs),
// so comparing the raw path made the server exit silently when launched as an installed command.
function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  serveStdio().catch((err) => {
    console.error(`[dc2] fatal: ${err.message}`);
    process.exit(1);
  });
}
