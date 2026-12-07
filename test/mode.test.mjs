// DC2_MODE: operating-mode presets. A mode only changes DEFAULTS; an explicit DC2_* variable
// always wins. restricted is the default and behaves exactly like earlier builds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  loadConfig, MODES, DEFAULT_BLOCKED_COMMANDS, PROTECTED_HOME_PATHS, PROTECTED_SYSTEM_PATHS,
} from '../src/core/config.mjs';
import { Policy } from '../src/core/policy.mjs';
import { buildRuntime } from '../src/index.mjs';
import { call, tempDir, textOf } from './helpers.mjs';

const HOME = '/home/u';

test('mode: unset means restricted, identical to earlier defaults', () => {
  const c = loadConfig({}, { homedir: HOME });
  assert.equal(c.mode, 'restricted');
  assert.deepEqual(c.allowedRoots, []);
  assert.equal(c.enableShell, false);
  assert.deepEqual(c.blockedCommands, [...DEFAULT_BLOCKED_COMMANDS]);
});

test('mode: trusted defaults to home root, shell on, deny-list kept', () => {
  const c = loadConfig({ DC2_MODE: 'trusted' }, { homedir: HOME });
  assert.equal(c.mode, 'trusted');
  assert.deepEqual(c.allowedRoots, [HOME]);
  assert.equal(c.enableShell, true);
  assert.deepEqual(c.blockedCommands, [...DEFAULT_BLOCKED_COMMANDS]);
});

test('mode: full defaults to / as root, shell on, empty deny-list', () => {
  const c = loadConfig({ DC2_MODE: 'full' }, { homedir: HOME });
  assert.deepEqual(c.allowedRoots, ['/']);
  assert.equal(c.enableShell, true);
  assert.deepEqual(c.blockedCommands, []);
});

test('mode: explicit variables override the preset in every direction', () => {
  const c = loadConfig(
    { DC2_MODE: 'full', DC2_ALLOWED_ROOTS: '/srv/work', DC2_ENABLE_SHELL: '0', DC2_BLOCKED_COMMANDS: 'rm' },
    { homedir: HOME },
  );
  assert.deepEqual(c.allowedRoots, ['/srv/work']);
  assert.equal(c.enableShell, false);
  assert.deepEqual(c.blockedCommands, ['rm']);
  // An explicitly EMPTY root list is honored as "no roots", not replaced by the preset.
  assert.deepEqual(loadConfig({ DC2_MODE: 'full', DC2_ALLOWED_ROOTS: '' }, { homedir: HOME }).allowedRoots, []);
  // And restricted can be opened up piecewise, as before.
  assert.equal(loadConfig({ DC2_ENABLE_SHELL: '1' }, { homedir: HOME }).enableShell, true);
});

test('mode: an unknown value stops startup (fail closed, no silent fallback)', () => {
  assert.deepEqual([...MODES], ['restricted', 'trusted', 'full']);
  for (const bad of ['FULL', 'unrestricted', 'yes', ' full']) {
    assert.throws(() => loadConfig({ DC2_MODE: bad }, { homedir: HOME }), /DC2_MODE/);
  }
});

test('mode: protected defaults hold in every mode; audit log and plugin dir always protected', () => {
  for (const mode of MODES) {
    const c = loadConfig({ DC2_MODE: mode, DC2_ALLOWED_ROOTS: HOME }, { homedir: HOME });
    const p = new Policy(c.allowedRoots, { protect: c.protectedPaths });
    assert.throws(() => p.check(path.join(HOME, '.ssh/id_ed25519')), { code: 'PROTECTED_PATH' }, mode);
    assert.throws(() => p.check(c.auditFile), { code: 'PROTECTED_PATH' }, mode);
  }
});

test('DC2_UNPROTECT=* releases every default entry but never the audit log or plugin dir', () => {
  const c = loadConfig({ DC2_MODE: 'full', DC2_UNPROTECT: '*' }, { homedir: HOME });
  assert.equal(c.unprotected.length, PROTECTED_HOME_PATHS.length + PROTECTED_SYSTEM_PATHS.length);
  assert.deepEqual(c.protectedPaths, [c.auditFile, c.pluginDir]);
  assert.throws(() => loadConfig({ DC2_UNPROTECT: '*,.ssh' }, { homedir: HOME }), /DC2_UNPROTECT/);
});

test('mode: full mode end to end — shell registered, runs outside the old roots, cwd defaults to home', async () => {
  const work = tempDir('dc2-mode-');
  const rt = await buildRuntime({
    DC2_MODE: 'full',
    DC2_AUDIT_LOG: path.join(work, 'audit.jsonl'),
    DC2_PLUGIN_DIR: path.join(work, 'no-plugins'),
  });
  assert.ok(rt.registry.list().some((t) => t.name === 'run_command'));
  const r = await call(rt, 'run_command', { command: 'pwd' });
  assert.equal(r.isError, undefined, textOf(r));
  assert.equal(JSON.parse(textOf(r)).stdout.trim(), (await import('node:os')).homedir());
  const g = JSON.parse(textOf(await call(rt, 'get_config', {})));
  assert.equal(g.mode, 'full');
});
