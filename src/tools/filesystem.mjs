// Filesystem tools. Every path goes through ctx.policy.check() first.
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { atomicWrite, coded, countOccurrences, readTextFile, splitLines } from './util.mjs';

const MAX_MULTI_READ = 50;
const SECTION_SEP = '\n\n';
// Room kept free at the end of a multi-file response for the summary line of skipped paths.
const FOOTER_RESERVE = 160;

/** Longest prefix of `str` whose UTF-8 encoding is at most `bytes` bytes. */
function truncateUtf8(str, bytes) {
  if (bytes <= 0) return '';
  let s = Buffer.from(str, 'utf8').subarray(0, bytes).toString('utf8');
  // A cut inside a multi-byte character decodes to U+FFFD, which can be wider than what was cut.
  while (Buffer.byteLength(s, 'utf8') > bytes) s = s.slice(0, -1);
  return s;
}

/** Reads a line range from one file. Negative offset = tail, like the upstream read_file. */
async function readRange(ctx, requested, { offset = 0, length }) {
  const real = ctx.policy.check(requested);
  const text = await readTextFile(real, ctx.config);
  const lines = splitLines(text);
  const total = lines.length;
  const ceiling = ctx.config.fileReadLineLimit;
  let start;
  let end;
  if (offset < 0) {
    // Tail read. DC2_FILE_READ_LINE_LIMIT is a ceiling here too: at most the last `ceiling` lines.
    start = Math.max(0, total + offset, total - ceiling);
    end = total;
  } else {
    start = Math.min(offset, total);
    // The operator's DC2_FILE_READ_LINE_LIMIT is a ceiling: a per-call length can only lower it.
    const limit = Math.min(length ?? ceiling, ceiling);
    end = Math.min(total, start + limit);
  }
  const more = end < total ? ` - more available: offset=${end}` : '';
  return `[${requested}: lines ${start}..${end} of ${total}${more}]\n${lines.slice(start, end).join('\n')}`;
}

export const readFileTool = {
  name: 'read_file',
  risk: 'read',
  description:
    'Read a text file inside allowed roots. offset is the 0-based start line (negative reads the last N lines). ' +
    'length caps the number of lines (default DC2_FILE_READ_LINE_LIMIT). Binary files and files over DC2_MAX_FILE_BYTES are refused.',
  schema: z.object({
    path: z.string().describe('File path. ~ expands to the home directory; relative paths resolve from home.'),
    offset: z.number().int().default(0),
    length: z.number().int().positive().optional(),
  }),
  handler: async ({ path: p, offset, length }, ctx) => readRange(ctx, p, { offset, length }),
};

export const readMultipleFilesTool = {
  name: 'read_multiple_files',
  risk: 'read',
  description:
    `Read up to ${MAX_MULTI_READ} text files in one call. Each file is returned in its own section; ` +
    'a failure on one file is reported in its section and does not stop the others.',
  schema: z.object({ paths: z.array(z.string()).min(1).max(MAX_MULTI_READ) }),
  handler: async ({ paths }, ctx) => {
    // DC2_OUTPUT_CAP_BYTES bounds the FINAL encoded response: file text, error lines, truncation
    // markers, separators and the skipped-paths footer. Every byte is charged once, here.
    const budget = ctx.config.outputCapBytes;
    const contentBudget = budget - FOOTER_RESERVE;
    const sections = [];
    let used = 0;
    let capped = false;
    let omitted = 0;

    const sepCost = () => (sections.length > 0 ? Buffer.byteLength(SECTION_SEP, 'utf8') : 0);
    const tryAdd = (text) => {
      const cost = sepCost() + Buffer.byteLength(text, 'utf8');
      if (used + cost > contentBudget) return false;
      sections.push(text);
      used += cost;
      return true;
    };

    for (const p of paths) {
      if (capped) {
        omitted += 1;
        continue;
      }
      let text;
      let readOk = true;
      try {
        text = await readRange(ctx, p, {});
      } catch (err) {
        readOk = false;
        text = `[${p}: ERROR ${err.code ?? 'TOOL_ERROR'}: ${err.message}]`;
      }
      if (tryAdd(text)) continue;

      // Does not fit whole. Keep the start of a successfully read file, marked as truncated.
      capped = true;
      if (readOk) {
        const marker = `\n[${p}: TRUNCATED at total output cap]`;
        const room = contentBudget - used - sepCost() - Buffer.byteLength(marker, 'utf8');
        if (room > 0) tryAdd(truncateUtf8(text, room) + marker);
        else omitted += 1;
      } else {
        omitted += 1;
      }
    }

    let out = sections.join(SECTION_SEP);
    if (omitted > 0) {
      const footer = `[${omitted} path(s) not returned: total output cap of ${budget} bytes reached]`;
      out = out ? `${out}${SECTION_SEP}${footer}` : footer;
    }
    return out;
  },
};

export const writeFileTool = {
  name: 'write_file',
  risk: 'write',
  description:
    'Write text to a file. mode "rewrite" replaces the file atomically (temp file + rename). mode "append" adds to the end. ' +
    'The parent directory must already exist. For long files, write in chunks of roughly 25-30 lines: rewrite first, then append.',
  schema: z.object({
    path: z.string(),
    content: z.string(),
    mode: z.enum(['rewrite', 'append']).default('rewrite'),
  }),
  handler: async ({ path: p, content, mode }, ctx) => {
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > ctx.config.maxWriteBytes) {
      throw coded('CONTENT_TOO_LARGE', `${bytes} bytes exceeds DC2_MAX_WRITE_BYTES (${ctx.config.maxWriteBytes})`);
    }
    const real = ctx.policy.check(p);
    if (mode === 'append') {
      await fs.appendFile(real, content, 'utf8');
    } else {
      await atomicWrite(real, content);
    }
    return `${mode === 'append' ? 'appended' : 'wrote'} ${bytes} bytes to ${p}`;
  },
};

export const editBlockTool = {
  name: 'edit_block',
  risk: 'write',
  description:
    'Replace exact text in a file. old_string must occur exactly expected_replacements times (default 1), or nothing is changed. ' +
    'Use this for surgical edits instead of rewriting the whole file.',
  schema: z.object({
    file_path: z.string(),
    old_string: z.string().min(1),
    new_string: z.string(),
    expected_replacements: z.number().int().min(1).default(1),
  }),
  handler: async ({ file_path: p, old_string, new_string, expected_replacements }, ctx) => {
    if (old_string === new_string) throw coded('NOOP_EDIT', 'old_string and new_string are identical');
    const real = ctx.policy.check(p);
    const text = await readTextFile(real, ctx.config);
    const found = countOccurrences(text, old_string);
    if (found !== expected_replacements) {
      throw coded('MATCH_COUNT_MISMATCH', `found ${found} occurrence(s), expected ${expected_replacements}; file unchanged`);
    }
    await atomicWrite(real, text.split(old_string).join(new_string));
    return `replaced ${found} occurrence(s) in ${p}`;
  },
};

export const createDirectoryTool = {
  name: 'create_directory',
  risk: 'write',
  description: 'Create a directory, including missing parents. Succeeds if it already exists as a directory.',
  schema: z.object({ path: z.string() }),
  handler: async ({ path: p }, ctx) => {
    const real = ctx.policy.check(p);
    await fs.mkdir(real, { recursive: true });
    return `directory ready: ${p}`;
  },
};

const MAX_LIST_TOTAL = 5000; // global cap on lines returned by one list_directory call

async function walkListing(dirReal, rel, depthLeft, out, ctx, { cap }) {
  if (out.length >= MAX_LIST_TOTAL) return;
  const entries = (await fs.readdir(dirReal, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  // Protected entries (credential stores, shell startup and autostart hooks, the audit log) are not listed.
  const visible = entries.filter((e) => !ctx.policy.isProtected(path.join(dirReal, e.name)));
  const shown = cap === undefined ? visible : visible.slice(0, cap);
  for (const e of shown) {
    if (out.length >= MAX_LIST_TOTAL) {
      out.push(`[WARNING] listing stopped at ${MAX_LIST_TOTAL} lines total; narrow the path or lower depth`);
      return;
    }
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) {
      out.push(`[LINK] ${r}`); // links are listed but never followed, so the walk cannot leave the root
    } else if (e.isDirectory()) {
      out.push(`[DIR] ${r}`);
      if (depthLeft > 1) await walkListing(path.join(dirReal, e.name), r, depthLeft - 1, out, ctx, { cap: ctx.config.maxListEntriesPerDir });
    } else {
      out.push(`[FILE] ${r}`);
    }
  }
  if (cap !== undefined && visible.length > shown.length) {
    out.push(`[WARNING] ${rel || '.'}: ${visible.length - shown.length} items hidden (showing first ${shown.length} of ${visible.length})`);
  }
}

export const listDirectoryTool = {
  name: 'list_directory',
  risk: 'read',
  description:
    'List files and directories. depth=1 lists direct children, depth=2 adds one level of subdirectories (default). ' +
    'Nested directories are capped at DC2_MAX_LIST_ENTRIES items. Symlinks are shown as [LINK] and not followed.',
  schema: z.object({
    path: z.string(),
    depth: z.number().int().min(1).max(10).default(2),
  }),
  handler: async ({ path: p, depth }, ctx) => {
    const real = ctx.policy.check(p);
    const st = await fs.stat(real);
    if (!st.isDirectory()) throw coded('NOT_A_DIRECTORY', `${p} is not a directory`);
    const out = [];
    // The per-directory cap applies at the top level too, so one call cannot return an unbounded root.
    await walkListing(real, '', depth, out, ctx, { cap: ctx.config.maxListEntriesPerDir });
    return out.join('\n') || '(empty directory)';
  },
};

export const moveFileTool = {
  name: 'move_file',
  risk: 'write',
  description: 'Move or rename a file, directory or symlink. A symlink is moved as a link; its target stays put. Refuses to overwrite an existing destination.',
  schema: z.object({ source: z.string(), destination: z.string() }),
  handler: async ({ source, destination }, ctx) => {
    // checkEntry resolves the PARENT through symlinks but not the final component, so a symlink
    // source moves the link itself (like mv), never the file it points to.
    const src = ctx.policy.checkEntry(source);
    const dst = ctx.policy.checkEntry(destination);
    // Moving a directory that CONTAINS a protected path would relocate the protected path.
    if (ctx.policy.overlapsProtected(src) || ctx.policy.overlapsProtected(dst)) {
      throw coded('PROTECTED_PATH', 'move would relocate or overwrite a protected path');
    }
    await fs.lstat(src); // throws ENOENT with a clear message if the source is missing
    try {
      await fs.lstat(dst);
      throw coded('DESTINATION_EXISTS', `${destination} already exists; not overwriting`);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    try {
      await fs.rename(src, dst);
    } catch (err) {
      if (err.code === 'EXDEV') {
        throw coded('CROSS_DEVICE', 'source and destination are on different filesystems; copy and delete explicitly');
      }
      throw err;
    }
    return `moved ${source} -> ${destination}`;
  },
};

export const getFileInfoTool = {
  name: 'get_file_info',
  risk: 'read',
  description: 'Return size, type, modification time and permissions for a path.',
  schema: z.object({ path: z.string() }),
  handler: async ({ path: p }, ctx) => {
    const real = ctx.policy.check(p);
    const st = await fs.stat(real);
    const type = st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other';
    return [
      `path: ${real}`,
      `type: ${type}`,
      `size: ${st.size}`,
      `modified: ${st.mtime.toISOString()}`,
      `mode: ${(st.mode & 0o777).toString(8)}`,
    ].join('\n');
  },
};

export const filesystemTools = [
  readFileTool,
  readMultipleFilesTool,
  writeFileTool,
  editBlockTool,
  createDirectoryTool,
  listDirectoryTool,
  moveFileTool,
  getFileInfoTool,
];
