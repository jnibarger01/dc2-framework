// Wires the registry to the MCP protocol. All tool calls go through invoke(), which is the
// only place that applies: argument validation -> audit intent -> handler -> audit result.
import fs from 'node:fs';
import { Policy } from './policy.mjs';
import { config as frameworkConfig } from '../framework/state.mjs';
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export const SERVER_NAME = 'desktop-commander-v2';
export const SERVER_VERSION = '0.3.0-alpha.1';

function errorResult(code, message) {
  return { isError: true, content: [{ type: 'text', text: `[${code}] ${message}` }] };
}

function normalizeOutput(out) {
  if (typeof out === 'string') return { content: [{ type: 'text', text: out }] };
  if (out && typeof out === 'object' && Array.isArray(out.content)) return out;
  return { content: [{ type: 'text', text: JSON.stringify(out ?? null, null, 2) }] };
}

/**
 * Roots a running client may still use: those it started with that are still configured and still
 * resolve to the same directory. A running client can only lose roots, never acquire new ones.
 *
 * Policy roots are canonicalised with realpathSync.native, but configured roots are stored as the
 * owner (or setup's JS realpath) wrote them. Those differ on Windows (8.3 short names such as
 * RUNNER~1, drive-letter and component case) and on case-insensitive macOS volumes, so a plain
 * string comparison revokes every root. Compare canonical forms instead. A configured root that no
 * longer resolves, or now resolves elsewhere (swapped for a link), matches nothing and is dropped.
 */
export function liveRoots(policyRoots, configuredRoots, realpath = fs.realpathSync.native) {
  const canonical = (p) => { try { return realpath(p); } catch { return null; } };
  const configured = new Set(configuredRoots.map(canonical).filter((r) => r !== null));
  return policyRoots.filter((r) => configured.has(r) && canonical(r) === r);
}

export async function invoke({ registry, audit, ctx }, name, rawArgs) {
  const tool = registry.get(name);
  if (!tool) return errorResult('UNKNOWN_TOOL', `no tool named "${name}"`);

  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    return errorResult('INVALID_ARGS', detail);
  }

  const callId = randomUUID();
  try {
    audit.record({ phase: 'intent', callId, tool: name, source: tool.source, risk: tool.risk, actor: ctx.actor ?? 'local', args: parsed.data });
  } catch {
    return errorResult('AUDIT_UNAVAILABLE', 'refusing to run: the audit log is not writable');
  }

  const started = performance.now();
  let out;
  try {
    let callCtx=ctx;
    if(ctx.framework){
      const current=frameworkConfig();
      // A running client can only lose roots, never acquire newly granted ones.
      const allowed=liveRoots(ctx.policy.roots,current.roots);
      callCtx={...ctx,config:{...ctx.config,allowedRoots:allowed},policy:new Policy(allowed,{base:ctx.policy.base,protect:ctx.config.protectedPaths})};
    }
    out = await tool.handler(parsed.data, callCtx);
  } catch (err) {
    const code = typeof err.code === 'string' ? err.code : 'TOOL_ERROR';
    try {
      audit.record({ phase: 'result', callId, tool: name, ok: false, errorCode: code, durationMs: Math.round(performance.now() - started) });
    } catch {
      // The call already failed; a missing result record is visible to the audit reader.
    }
    return errorResult(code, err.message);
  }

  // The handler succeeded, so the operation happened. A failure to record the result must not be
  // reported as a failed call: a client that retried would repeat a completed operation.
  const result = normalizeOutput(out);
  try {
    audit.record({ phase: 'result', callId, tool: name, ok: true, durationMs: Math.round(performance.now() - started) });
  } catch {
    result.content.push({
      type: 'text',
      text: `[AUDIT_RESULT_NOT_RECORDED] the operation completed but its result could not be written to the audit log (callId ${callId}). Do not retry blindly; check the state first.`,
    });
  }
  return result;
}

export function createServer(runtime, { allow = () => true, validateArgs = () => true } = {}) {
  const server = new Server({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: runtime.registry.toMcpTools().filter(t => allow(t.name)) }));
  server.setRequestHandler(CallToolRequestSchema, async (req) =>
    allow(req.params.name) && validateArgs(req.params.name, req.params.arguments) ? invoke(runtime, req.params.name, req.params.arguments) : errorResult('ACCESS_DENIED', 'tool not granted'),
  );
  return server;
}
