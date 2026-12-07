// Shared helpers for file tools.
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** Error carrying a stable code the server returns to the client. */
export function coded(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** True when the first 8 KB contain a NUL byte, the usual sign of a binary file. */
export function isBinarySample(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/**
 * Write via temp file + rename so readers never see a half-written file.
 * Keeps the mode of an existing file.
 */
export async function atomicWrite(file, data) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  let mode;
  try {
    mode = (await fs.stat(file)).mode & 0o777;
  } catch {
    mode = undefined; // new file: default mode
  }
  try {
    await fs.writeFile(tmp, data, mode === undefined ? undefined : { mode });
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

/** Reads a regular, text-only file within size limits. Returns the decoded string. */
export async function readTextFile(real, { maxFileBytes }) {
  const st = await fs.stat(real);
  if (!st.isFile()) throw coded('NOT_A_FILE', `not a regular file`);
  if (st.size > maxFileBytes) {
    throw coded('FILE_TOO_LARGE', `${st.size} bytes exceeds the limit of ${maxFileBytes}`);
  }
  const buf = await fs.readFile(real);
  if (isBinarySample(buf)) throw coded('BINARY_FILE', 'binary file: only text files are supported by this tool');
  return buf.toString('utf8');
}

/** Split text into lines, dropping the phantom empty line after a trailing newline. */
export function splitLines(text) {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

export function countOccurrences(haystack, needle) {
  if (needle.length === 0) return 0;
  return haystack.split(needle).length - 1;
}
