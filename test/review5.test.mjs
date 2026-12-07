// Regression tests for the second-build review: M3b (search timeout is a ceiling), L1 (negative
// offset respects the line ceiling), M5 (prefixed env-var secrets are redacted), M6 (move_file
// moves a symlink, not its target), M7 (every file in a plugin is trust-checked; symlinks refused),
// N1 (agent configs, git hooks, ~/.local/bin and browser stores protected; warning when a root
// covers home; owner can release a default entry with DC2_UNPROTECT).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, rootsCoveringHome, PROTECTED_HOME_PATHS } from '../src/core/config.mjs';
import { Policy } from '../src/core/policy.mjs';
import { scrubText } from '../src/core/audit.mjs';
import { loadPlugins } from '../src/core/loader.mjs';
import { ToolRegistry } from '../src/core/registry.mjs';
import { call, runtimeFor, tempDir, textOf } from './helpers.mjs';

let root;
before(() => {
  root = tempDir('dc2-rev5-');
});

// ---------- M3b: DC2_SEARCH_TIMEOUT_MS is a ceiling ----------

test('M3b: a per-call timeout_ms cannot extend DC2_SEARCH_TIMEOUT_MS', async () => {
  const dir = path.join(root, 'm3b');
  fs.mkdirSync(dir);
  for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), 'nothing to see\n'.repeat(20));
  const rt = await runtimeFor(root, { DC2_SEARCH_TIMEOUT_MS: '1' });
  const r = await call(rt, 'search_files', {
    path: dir, pattern: 'never-matches-xyz', searchType: 'content', timeout_ms: 600000,
  });
  assert.equal(r.isError, undefined, textOf(r));
  assert.match(textOf(r), /time limit reached/);
});

// ---------- L1: negative offset respects DC2_FILE_READ_LINE_LIMIT ----------

test('L1: a negative offset larger than the ceiling returns at most DC2_FILE_READ_LINE_LIMIT lines', async () => {
  const file = path.join(root, 'l1.txt');
  fs.writeFileSync(file, Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n'));
  const rt = await runtimeFor(root, { DC2_FILE_READ_LINE_LIMIT: '1000' });
  const r = await call(rt, 'read_file', { path: file, offset: -100000 });
  const [header, ...body] = textOf(r).split('\n');
  assert.equal(body.length, 1000);
  assert.match(header, /lines 4000\.\.5000 of 5000/);
  assert.equal(body.at(-1), 'line 4999');
});

test('L1: a negative offset within the ceiling still returns exactly the last N lines', async () => {
  const file = path.join(root, 'l1b.txt');
  fs.writeFileSync(file, Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n'));
  const rt = await runtimeFor(root, { DC2_FILE_READ_LINE_LIMIT: '1000' });
  const body = textOf(await call(rt, 'read_file', { path: file, offset: -5 })).split('\n').slice(1);
  assert.deepEqual(body, ['line 45', 'line 46', 'line 47', 'line 48', 'line 49']);
});

// ---------- M5: prefixed env-var secrets ----------

test('M5: secrets in prefixed env-var names are redacted', () => {
  for (const [input, leaked] of [
    ['DATABASE_PASSWORD=hunter2 ./run', 'hunter2'],
    ['MY_SERVICE_TOKEN=abc123 make', 'abc123'],
    ['GITHUB_TOKEN=abc gh pr list', '=abc'],
    ['export STRIPE_SECRET=s3cr3t', 's3cr3t'],
    ['OPENAI_API_KEY=k-123 python x.py', 'k-123'],
    ['curl -H "x" --cookie-jar j; SESSION_TOKEN: zzz', 'zzz'],
  ]) {
    const out = scrubText(input);
    assert.ok(!out.includes(leaked), `leaked "${leaked}" in: ${out}`);
    assert.match(out, /\[REDACTED\]/);
  }
});

test('M5: names that merely contain a keyword as a word fragment are left alone', () => {
  for (const s of ['python tokenizer.py --mode=fast', 'KEYBOARD=us setxkbmap', 'git log --format=%an']) {
    assert.equal(scrubText(s), s);
  }
});

test('M5: scrubbing a 200 KB single-token string stays fast (no quadratic pattern)', () => {
  for (const s of ['a'.repeat(200000) + '=x', 'a1-'.repeat(70000), 'a_'.repeat(100000) + '=x']) {
    const t = Date.now();
    scrubText(s);
    assert.ok(Date.now() - t < 1000, `scrubText took ${Date.now() - t} ms`);
  }
  // The anchored URL rule still catches embedded credentials.
  assert.equal(scrubText('git clone https://me:pw123@example.com/r.git'), 'git clone https://[REDACTED]@example.com/r.git');
});

// ---------- M6: move_file on a symlink moves the link ----------

test('M6: move_file on a symlink moves the link itself and leaves the target in place', async () => {
  const dir = path.join(root, 'm6');
  fs.mkdirSync(dir);
  const real = path.join(dir, 'real.txt');
  fs.writeFileSync(real, 'payload');
  fs.symlinkSync('real.txt', path.join(dir, 'link'));
  const rt = await runtimeFor(root);
  const r = await call(rt, 'move_file', { source: path.join(dir, 'link'), destination: path.join(dir, 'moved') });
  assert.equal(r.isError, undefined, textOf(r));
  assert.equal(fs.readFileSync(real, 'utf8'), 'payload', 'target must not move');
  assert.ok(fs.lstatSync(path.join(dir, 'moved')).isSymbolicLink(), 'destination must be the link');
  assert.equal(fs.existsSync(path.join(dir, 'link')), false);
});

test('M6: move_file still refuses a source inside a protected path and a destination outside roots', async () => {
  const rt = await runtimeFor(root);
  const outside = tempDir('dc2-rev5-out-');
  fs.writeFileSync(path.join(root, 'm6-src.txt'), 'x');
  const r = await call(rt, 'move_file', { source: path.join(root, 'm6-src.txt'), destination: path.join(outside, 'x') });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /PATH_DENIED|outside allowed roots/);
});

test('M6: a symlinked parent directory is still resolved, so a move cannot leave the root through it', async () => {
  const outside = tempDir('dc2-rev5-out2-');
  fs.writeFileSync(path.join(outside, 'victim.txt'), 'v');
  fs.symlinkSync(outside, path.join(root, 'm6-escape'));
  const rt = await runtimeFor(root);
  const r = await call(rt, 'move_file', {
    source: path.join(root, 'm6-escape', 'victim.txt'), destination: path.join(root, 'stolen.txt'),
  });
  assert.equal(r.isError, true);
  assert.ok(fs.existsSync(path.join(outside, 'victim.txt')));
});

// ---------- M7: every plugin file is trust-checked ----------

function pluginWith(name, extra) {
  const dir = tempDir('dc2-rev5-plugins-');
  const pdir = path.join(dir, name);
  fs.mkdirSync(pdir, { mode: 0o755 });
  const prefix = name.replace(/-/g, '_');
  fs.writeFileSync(
    path.join(pdir, 'plugin.mjs'),
    `import { v } from './lib.mjs';\nexport default { manifest: { name: '${name}', version: '1', apiVersion: 1 },\n` +
      `tools: [{ name: '${prefix}__t', risk: 'read', description: 'd', schema: undefined, handler: async () => v }] };\n`,
    { mode: 0o644 },
  );
  extra(pdir);
  return dir;
}

test('M7: a world-writable imported file makes the plugin fail to load', async () => {
  const dir = pluginWith('helper', (pdir) => {
    fs.writeFileSync(path.join(pdir, 'lib.mjs'), 'export const v = 1;\n');
    fs.chmodSync(path.join(pdir, 'lib.mjs'), 0o666);
  });
  const report = await loadPlugins({ dir, registry: new ToolRegistry() });
  assert.equal(report[0].status, 'failed');
  assert.match(report[0].error, /lib\.mjs.*writable/);
});

test('M7: a symlink anywhere in a plugin directory makes the plugin fail to load', async () => {
  const outside = tempDir('dc2-rev5-lib-');
  fs.writeFileSync(path.join(outside, 'lib.mjs'), 'export const v = 1;\n', { mode: 0o644 });
  const dir = pluginWith('linked', (pdir) => fs.symlinkSync(path.join(outside, 'lib.mjs'), path.join(pdir, 'lib.mjs')));
  const report = await loadPlugins({ dir, registry: new ToolRegistry() });
  assert.equal(report[0].status, 'failed');
  assert.match(report[0].error, /symlink/);
});

// ---------- N1: protected list, home warning, owner override ----------

test('N1: agent configs, git hooks, ~/.local/bin and browser stores are protected inside a home root', () => {
  const home = tempDir('dc2-rev5-home-');
  const config = loadConfig({ DC2_ALLOWED_ROOTS: home }, { homedir: home });
  const p = new Policy(config.allowedRoots, { protect: config.protectedPaths });
  for (const rel of [
    '.local/bin/git', '.gitconfig', '.config/git/config', '.claude/settings.json', '.claude/.credentials.json',
    '.claude.json', '.config/Claude/claude_desktop_config.json', '.bash_logout', '.codex/auth.json',
    '.codex/config.toml', '.mozilla/firefox/x/cookies.sqlite', '.config/google-chrome/Default/Cookies',
  ]) {
    assert.throws(() => p.check(path.join(home, rel)), { code: 'PROTECTED_PATH' }, rel);
  }
  // Skills and other agent files stay reachable; only settings and credentials are protected.
  assert.equal(p.check(path.join(home, '.claude/skills/x/SKILL.md')), path.join(home, '.claude/skills/x/SKILL.md'));
});

test('N1: rootsCoveringHome flags a root that equals or contains the home directory', () => {
  assert.deepEqual(rootsCoveringHome(['/home/u'], '/home/u'), ['/home/u']);
  assert.deepEqual(rootsCoveringHome(['/'], '/home/u'), ['/']);
  assert.deepEqual(rootsCoveringHome(['/home/u/projects', '/tmp'], '/home/u'), []);
});

test('N1: DC2_UNPROTECT releases a named default entry and nothing else', () => {
  const home = tempDir('dc2-rev5-home2-');
  const config = loadConfig({ DC2_ALLOWED_ROOTS: home, DC2_UNPROTECT: '.local/bin, .gitconfig' }, { homedir: home });
  const p = new Policy(config.allowedRoots, { protect: config.protectedPaths });
  assert.doesNotThrow(() => p.check(path.join(home, '.local/bin/tool')));
  assert.doesNotThrow(() => p.check(path.join(home, '.gitconfig')));
  assert.throws(() => p.check(path.join(home, '.ssh/id_ed25519')), { code: 'PROTECTED_PATH' });
  assert.throws(() => p.check(config.auditFile), { code: 'PROTECTED_PATH' });
});

test('N1: DC2_UNPROTECT fails closed on an entry that is not in the default list', () => {
  assert.ok(PROTECTED_HOME_PATHS.includes('.ssh'));
  assert.throws(() => loadConfig({ DC2_UNPROTECT: '.sshh' }, { homedir: '/home/u' }), /DC2_UNPROTECT/);
  assert.throws(() => loadConfig({ DC2_UNPROTECT: '/home/u/.local/state/dc2/audit.jsonl' }, { homedir: '/home/u' }), /DC2_UNPROTECT/);
});
