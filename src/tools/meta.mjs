// Introspection tools: what is loaded, where it came from, and what was logged.
import { z } from 'zod';

export function metaTools({ version }) {
  return [
    {
      name: 'get_config',
      risk: 'read',
      description: 'Show the effective runtime configuration (paths, limits, flags). Contains no secrets.',
      schema: z.object({}),
      handler: async (_args, ctx) =>
        // Protected locations are omitted: the model should not learn where the audit log, the plugin
        // directory, or the credential and autostart paths are. Only the count is shown.
        JSON.stringify(
          (({ auditFile, pluginDir, protectedPaths, ...visible }) => ({
            version,
            ...visible,
            roots: ctx.policy.roots,
            protectedPathCount: protectedPaths.length,
          }))(ctx.config),
          null,
          2,
        ),
    },
    {
      name: 'list_tools',
      risk: 'read',
      description: 'List every registered tool with its risk level and where it came from (core or a plugin).',
      schema: z.object({}),
      handler: async (_args, ctx) =>
        ctx.registry
          .list()
          .map((t) => `${t.name}\t${t.risk}\t${t.source}`)
          .join('\n'),
    },
    {
      name: 'list_plugins',
      risk: 'read',
      description: 'Show plugin load results: which plugins loaded, which failed, and why.',
      schema: z.object({}),
      handler: async (_args, ctx) => JSON.stringify(ctx.pluginReport, null, 2),
    },
    {
      name: 'get_audit_tail',
      risk: 'read',
      description: 'Return the last N audit log records (default 50, max 500).',
      schema: z.object({ lines: z.number().int().min(1).max(500).default(50) }),
      handler: async ({ lines }, ctx) => JSON.stringify(ctx.audit.tail(lines), null, 2),
    },
  ];
}
