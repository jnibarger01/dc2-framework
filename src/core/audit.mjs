// Append-only JSONL audit log. Every tool call writes an "intent" record before it runs
// and a "result" record after. If the intent record cannot be written, the call is refused:
// nothing runs unless it is recorded.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Broad on purpose: any field whose name mentions a key, secret, token, password, cookie or auth is redacted.
const SECRET_KEY = /pass(word|wd)?|secret|token|key|cookie|credential|authorization|auth/i;
// Argument fields whose VALUE is file or command content. Recorded as length + hash only.
const CONTENT_KEY = /^(content|old_string|new_string)$/;
const MAX_STRING = 300;
const MAX_ITEMS = 50;
const MAX_DEPTH = 6;

// Secret-looking values inside free text (commands, pasted snippets, error text).
// Order matters: the keyword rules run first so "password=..." is caught whatever follows it.
const SECRET_PATTERNS = [
  [/(authorization\s*[:=]\s*(?:bearer|basic|token)?\s*)\S+/gi, '$1[REDACTED]'],
  [/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [
    // The name may carry any [A-Za-z0-9_] prefix (GITHUB_TOKEN, DATABASE_PASSWORD, OPENAI_API_KEY).
    // A plain \b does not work there: "_" is a word character, so there is no boundary before TOKEN.
    // The keyword must end the name (it is followed by "=" or ":"), so "tokenizer.py" is not touched.
    /(?<![A-Za-z0-9_])([A-Za-z0-9_]*?(?:password|passwd|pwd|passphrase|token|secret|api[-_]?key|apikey|access[-_]?key|secret[-_]?key|client[-_]?secret|private[-_]?key|access[-_]?token|refresh[-_]?token|session[-_]?(?:id|token)|cookie))(\s*[=:]\s*)\S+/gi,
    '$1$2[REDACTED]',
  ],
  [/\b(aws_secret_access_key|aws_session_token)(\s*[=:]\s*)\S+/gi, '$1$2[REDACTED]'],
  // Credentials embedded in a URL: scheme://user:password@host
  // The lookbehind anchors the scheme at a token start; without it the scan is quadratic in a long token.
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, '$1[REDACTED]@'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_GITHUB_TOKEN]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[REDACTED_SLACK_TOKEN]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED_GOOGLE_KEY]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, '[REDACTED_STRIPE_KEY]'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]'],
  // A PEM block is redacted even when truncated before its END line (the rest of the string is dropped).
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED_PRIVATE_KEY]'],
];

export function scrubText(s) {
  let out = s;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

function sha256Prefix(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);
}

function summarizeContent(s) {
  return `[content omitted: ${Buffer.byteLength(s, 'utf8')} bytes, sha256:${sha256Prefix(s)}]`;
}

/**
 * Truncates a scrubbed string for the log and records a hash of the scrubbed value, so a reader
 * can tell a truncated record from a complete one and match it to a copy of the same text.
 * The hash is taken AFTER scrubbing, so it never becomes an oracle for a redacted secret.
 */
function truncateWithHash(scrubbed) {
  return `${scrubbed.slice(0, MAX_STRING)}…[+${scrubbed.length - MAX_STRING} chars, sha256:${sha256Prefix(scrubbed)}]`;
}

/**
 * Makes an event safe to persist: secret-named fields are replaced, content-bearing
 * fields are reduced to length and hash, secret-looking substrings are scrubbed,
 * and long strings are truncated.
 */
export function redact(value, depth = 0, key = '') {
  if (depth > MAX_DEPTH) return '[depth-limit]';
  if (typeof value === 'string') {
    if (CONTENT_KEY.test(key)) return summarizeContent(value);
    const scrubbed = scrubText(value);
    return scrubbed.length > MAX_STRING ? truncateWithHash(scrubbed) : scrubbed;
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((v) => redact(v, depth + 1, key));
    if (value.length > MAX_ITEMS) items.push(`[+${value.length - MAX_ITEMS} items]`);
    return items;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1, k);
  }
  return out;
}

export class AuditLog {
  constructor(file) {
    this.file = file;
  }

  /** Synchronous on purpose: an intent record must be on disk before the tool runs. Throws on failure. */
  record(event) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...redact(event) })}\n`;
    fs.appendFileSync(this.file, line, { mode: 0o600 });
  }

  /** Reads backwards from the end in fixed chunks, so memory is bounded by the tail size, not the log size. */
  tail(lines = 50) {
    if (!fs.existsSync(this.file)) return [];
    const CHUNK = 64 * 1024;
    const fd = fs.openSync(this.file, 'r');
    try {
      let pos = fs.fstatSync(fd).size;
      const parts = [];
      let newlines = 0;
      while (pos > 0 && newlines <= lines) {
        const len = Math.min(CHUNK, pos);
        pos -= len;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, pos);
        parts.unshift(buf);
        for (const byte of buf) if (byte === 0x0a) newlines += 1;
      }
      // Decode once, after joining bytes, so a UTF-8 sequence split across chunks is intact.
      const all = Buffer.concat(parts).toString('utf8').split('\n').filter(Boolean);
      return all.slice(-lines).map(parseLine);
    } finally {
      fs.closeSync(fd);
    }
  }
}

function parseLine(l) {
  try {
    return JSON.parse(l);
  } catch {
    return { unparsed: l.slice(0, MAX_STRING) };
  }
}
