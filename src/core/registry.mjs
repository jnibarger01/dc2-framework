// Tool registry. A tool is a plain object:
//   { name, description, risk: 'read'|'write'|'exec', schema: z.object({...}), handler(args, ctx) }
// Core tools and plugin tools go through the same validation, so a plugin cannot register
// anything a core tool could not.
import { z } from 'zod';

// A tool name is one or two segments joined by "__". Each segment is lowercase words joined by
// single underscores. The double underscore is reserved as the plugin namespace separator:
//   core tool:    read_file
//   plugin tool:  hello_world__greet   (plugin "hello-world", tool "greet")
// Core tools may never contain "__", so no core name can look like a plugin name.
const SEGMENT_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
export const RISK_LEVELS = Object.freeze(['read', 'write', 'exec']);

/** True for a well-formed name. `allowNamespace` permits exactly one "__" separator. */
export function isValidToolName(name, { allowNamespace = false } = {}) {
  if (typeof name !== 'string' || name.length < 2 || name.length > 63) return false;
  const parts = name.split('__');
  if (parts.length > 2) return false;
  if (parts.length === 2 && !allowNamespace) return false;
  return parts.every((p) => SEGMENT_RE.test(p));
}

export class ToolRegistry {
  #tools = new Map();

  /**
   * Throws with a specific message if the tool definition is not acceptable.
   * Pass `{ allowNamespace: true }` only for plugin tools; the loader checks the prefix itself.
   */
  validate(tool, { allowNamespace = false } = {}) {
    if (!tool || typeof tool !== 'object') throw new Error('tool must be an object');
    const { name } = tool;
    if (!isValidToolName(name, { allowNamespace })) {
      const rule = allowNamespace
        ? 'lowercase words joined by "_", with at most one "__" separator, max 63 chars'
        : 'lowercase words joined by "_", no "__" (reserved for plugin namespaces), max 63 chars';
      throw new Error(`invalid tool name "${name}" (${rule})`);
    }
    if (typeof tool.description !== 'string' || tool.description.trim().length < 10) {
      throw new Error(`${name}: description is required (at least 10 characters)`);
    }
    if (!RISK_LEVELS.includes(tool.risk)) {
      throw new Error(`${name}: risk must be one of ${RISK_LEVELS.join(', ')} (no default, on purpose)`);
    }
    if (!(tool.schema instanceof z.ZodObject)) throw new Error(`${name}: schema must be a z.object(...)`);
    if (typeof tool.handler !== 'function') throw new Error(`${name}: handler must be a function`);
    if (this.#tools.has(name)) {
      throw new Error(`duplicate tool name "${name}" (already registered by ${this.#tools.get(name).source})`);
    }
  }

  has(name) {
    return this.#tools.has(name);
  }

  register(tool, source) {
    // Only plugin-sourced tools may use the "__" namespace separator.
    this.validate(tool, { allowNamespace: String(source).startsWith('plugin:') });
    this.#tools.set(tool.name, Object.freeze({ ...tool, source }));
  }

  get(name) {
    return this.#tools.get(name);
  }

  list() {
    return [...this.#tools.values()];
  }

  /** Shape expected by MCP tools/list. */
  toMcpTools() {
    return this.list().map((t) => {
      // A declarative v2 plugin supplies its own JSON Schema (validated at install time); core and
      // v1 tools derive theirs from zod, as before.
      const inputSchema = t.inputSchema ?? z.toJSONSchema(t.schema, { target: 'draft-7', io: 'input' });
      if (!t.inputSchema) delete inputSchema.$schema;
      return {
        name: t.name,
        description: t.description.trim(),
        inputSchema,
        annotations: {
          readOnlyHint: t.risk === 'read',
          destructiveHint: t.risk !== 'read',
          openWorldHint: false,
        },
      };
    });
  }
}
