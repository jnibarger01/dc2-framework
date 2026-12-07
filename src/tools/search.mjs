// Synchronous file and content search with hard limits (time, files visited, results).
// Unlike upstream start_search, there is no background session: results return in one call.
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { coded, isBinarySample } from './util.mjs';

const MAX_PATTERN_CHARS = 500;
const MAX_LINE_CHARS = 300;

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function compilePattern({ pattern, literalSearch, ignoreCase }) {
  if (pattern.length > MAX_PATTERN_CHARS) throw coded('INVALID_PATTERN', `pattern longer than ${MAX_PATTERN_CHARS} chars`);
  const source = literalSearch ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern;
  try {
    return new RegExp(source, ignoreCase ? 'i' : '');
  } catch (err) {
    throw coded('INVALID_PATTERN', `invalid regular expression: ${err.message}`);
  }
}

export const searchFilesTool = {
  name: 'search_files',
  risk: 'read',
  description:
    'Search under a directory. searchType "files" matches file names; "content" matches lines inside text files. ' +
    'Bounded by maxResults, DC2_SEARCH_TIMEOUT_MS (a ceiling; timeout_ms can only shorten it) and DC2_MAX_SEARCH_FILES. Symlinks are not followed. ' +
    'Hidden entries are skipped unless includeHidden is true.',
  schema: z.object({
    path: z.string(),
    pattern: z.string().min(1),
    searchType: z.enum(['files', 'content']).default('files'),
    filePattern: z.string().optional().describe('Glob limiting which file names are searched, e.g. "*.ts"'),
    ignoreCase: z.boolean().default(true),
    literalSearch: z.boolean().default(false),
    maxResults: z.number().int().min(1).max(10000).default(100),
    includeHidden: z.boolean().default(false),
    timeout_ms: z.number().int().min(1).max(600000).optional(),
  }),
  handler: async (args, ctx) => {
    const root = ctx.policy.check(args.path);
    const nameRe = compilePattern(args);
    const fileGlob = args.filePattern ? globToRegExp(args.filePattern) : null;
    const contentMode = args.searchType === 'content';
    // DC2_SEARCH_TIMEOUT_MS is a ceiling: a per-call timeout_ms can shorten it, never extend it.
    const limitMs = Math.min(args.timeout_ms ?? ctx.config.searchTimeoutMs, ctx.config.searchTimeoutMs);
    const deadline = Date.now() + limitMs;

    const results = [];
    let filesVisited = 0;
    let timedOut = false;
    let capped = false;

    const stack = [root];
    outer: while (stack.length > 0) {
      const dir = stack.pop();
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue; // unreadable directory: skip, as a shell `find` would
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (Date.now() > deadline) {
          timedOut = true;
          break outer;
        }
        if (!args.includeHidden && e.name.startsWith('.')) continue;
        if (e.isSymbolicLink()) continue;
        const full = path.join(dir, e.name);
        // Protected paths are invisible to search: neither their names nor their contents.
        if (ctx.policy.isProtected(full)) continue;
        if (e.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!e.isFile()) continue;

        filesVisited += 1;
        if (filesVisited > ctx.config.maxSearchFiles) {
          capped = true;
          break outer;
        }
        if (fileGlob && !fileGlob.test(e.name)) continue;
        const rel = path.relative(root, full) || e.name;

        if (!contentMode) {
          if (nameRe.test(e.name)) results.push(rel);
        } else {
          // Check size with stat first, so an oversized file is never read into memory.
          const st = await fs.stat(full).catch(() => null);
          if (!st || st.size > ctx.config.maxFileBytes) continue;
          const buf = await fs.readFile(full).catch(() => null);
          if (!buf || isBinarySample(buf)) continue;
          const lines = buf.toString('utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (nameRe.test(lines[i])) {
              const text = lines[i].length > MAX_LINE_CHARS ? `${lines[i].slice(0, MAX_LINE_CHARS)}…` : lines[i];
              results.push(`${rel}:${i + 1}: ${text}`);
              if (results.length >= args.maxResults) break;
            }
          }
        }
        if (results.length >= args.maxResults) {
          capped = true;
          break outer;
        }
      }
    }

    const notes = [];
    if (capped) notes.push(`stopped at maxResults=${args.maxResults} or DC2_MAX_SEARCH_FILES`);
    if (timedOut) notes.push('stopped: time limit reached, results are partial');
    const header = `${results.length} result(s) under ${args.path}${notes.length ? ` (${notes.join('; ')})` : ''}`;
    return [header, ...results].join('\n');
  },
};

export const searchTools = [searchFilesTool];
