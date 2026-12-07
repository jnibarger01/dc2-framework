// Configuration is read once from environment variables and frozen.
// Fail-closed: any malformed value throws at startup instead of falling back.
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEFAULT_BLOCKED_COMMANDS = Object.freeze([
  'mkfs', 'dd', 'shutdown', 'reboot', 'halt', 'poweroff', 'sudo', 'su',
]);

// Credential stores and login/autostart hooks. These are protected even inside an allowed root:
// no tool may read, write, move or list them, and search does not reveal them. Relative entries
// resolve against the home directory; absolute entries are system locations.
export const PROTECTED_HOME_PATHS = Object.freeze([
  // credentials
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.netrc', '.git-credentials', '.npmrc', '.pypirc',
  '.password-store', '.local/share/keyrings', '.config/gcloud', '.config/gh', '.config/op',
  // shell startup and login hooks
  '.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zshenv', '.zprofile', '.zlogin',
  '.xinitrc', '.xprofile', '.pam_environment', '.config/fish',
  // autostart and user services
  '.config/autostart', '.config/systemd/user', '.config/environment.d', '.local/share/systemd',
  '.bash_logout',
  // writing these is code execution: PATH shadowing, git hooks/fsmonitor
  '.local/bin', '.gitconfig', '.config/git',
  // agent hosts: settings can add hooks or MCP servers (code execution); auth files are credentials.
  // Only those files are listed, so skills, agents and project notes under ~/.claude stay reachable.
  '.claude/settings.json', '.claude/settings.local.json', '.claude/.credentials.json', '.claude.json',
  '.config/Claude', '.codex/auth.json', '.codex/config.toml',
  // browser profiles (cookie stores, saved logins)
  '.mozilla', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware', '.config/microsoft-edge',
]);
export const PROTECTED_SYSTEM_PATHS = Object.freeze([
  '/etc/sudoers', '/etc/sudoers.d', '/etc/shadow', '/etc/gshadow', '/etc/ssh', '/etc/profile.d',
  '/etc/xdg/autostart', '/etc/systemd', '/etc/cron.d', '/etc/crontab', '/var/spool/cron',
]);

export function defaultProtectedPaths(homedir, unprotect = []) {
  const drop = new Set(unprotect);
  return [
    ...PROTECTED_HOME_PATHS.filter((p) => !drop.has(p)).map((p) => path.join(homedir, p)),
    ...PROTECTED_SYSTEM_PATHS.filter((p) => !drop.has(p)),
  ];
}

/**
 * DC2_UNPROTECT: comma-separated entries, spelled exactly as in PROTECTED_HOME_PATHS or
 * PROTECTED_SYSTEM_PATHS, that the owner chooses to release. Fail-closed: an entry that is not
 * in those lists (a typo, the audit log, the plugin dir) stops startup instead of being ignored.
 */
function parseUnprotect(env) {
  const raw = env.DC2_UNPROTECT;
  if (raw === undefined || raw.trim() === '') return [];
  const known = new Set([...PROTECTED_HOME_PATHS, ...PROTECTED_SYSTEM_PATHS]);
  const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);
  // "*" alone releases every default entry. Mixed with names it is ambiguous, so it is refused.
  if (entries.includes('*')) {
    if (entries.length !== 1) throw new Error('DC2_UNPROTECT: "*" must be used alone');
    return [...known];
  }
  const unknown = entries.filter((e) => !known.has(e));
  if (unknown.length > 0) {
    throw new Error(`DC2_UNPROTECT has entries that are not default protected paths: ${unknown.join(', ')}`);
  }
  return entries;
}

/** Roots that equal or contain the home directory. Protection is a fixed list, so these deserve a warning. */
export function rootsCoveringHome(roots, homedir) {
  const home = path.resolve(homedir);
  return roots.filter((r) => {
    const root = path.resolve(r);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return home === root || home.startsWith(prefix);
  });
}

function parseIntEnv(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  const n = Number(raw);
  if (n < min || n > max) throw new Error(`${name} must be between ${min} and ${max}, got ${n}`);
  return n;
}

function parseBoolEnv(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw new Error(`${name} must be 0/1/true/false, got "${raw}"`);
}

/**
 * Operating modes (DC2_MODE). A mode is a set of DEFAULTS, nothing more: any DC2_* variable the
 * owner sets explicitly overrides the preset, in either direction. Modes never touch the protected
 * list (use DC2_UNPROTECT), the audit log (always on), or the numeric limits.
 *
 *   restricted  roots: none        shell: off   deny-list: default   (the default; earlier behavior)
 *   trusted     roots: home        shell: on    deny-list: default
 *   full        roots: /           shell: on    deny-list: empty     (sudo etc. allowed)
 */
export const MODES = Object.freeze(['restricted', 'trusted', 'full']);

function modePreset(mode, homedir) {
  switch (mode) {
    case 'trusted':
      return { roots: [homedir], enableShell: true, blockedCommands: [...DEFAULT_BLOCKED_COMMANDS] };
    case 'full':
      return { roots: [path.parse(path.resolve(homedir)).root], enableShell: true, blockedCommands: [] };
    default:
      return { roots: [], enableShell: false, blockedCommands: [...DEFAULT_BLOCKED_COMMANDS] };
  }
}

function parseMode(env) {
  const raw = env.DC2_MODE;
  if (raw === undefined || raw === '') return 'restricted';
  // Exact match only. A typo must not silently fall back to some other mode.
  if (!MODES.includes(raw)) throw new Error(`DC2_MODE must be one of ${MODES.join('|')}, got "${raw}"`);
  return raw;
}

export function loadConfig(env = process.env, { homedir = os.homedir() } = {}) {
  const mode = parseMode(env);
  const preset = modePreset(mode, homedir);

  // DC2_ALLOWED_ROOTS unset -> the mode's preset (none in restricted: fail closed).
  // Set, even to "" -> exactly what was set; an explicit empty list grants nothing in any mode.
  const allowedRoots =
    env.DC2_ALLOWED_ROOTS === undefined
      ? preset.roots.map((p) => path.resolve(p))
      : env.DC2_ALLOWED_ROOTS.split(path.delimiter)
          .filter((p) => p.trim() !== '')
          .map((p) => path.resolve(p));

  const blockedCommands =
    env.DC2_BLOCKED_COMMANDS === undefined
      ? preset.blockedCommands
      : env.DC2_BLOCKED_COMMANDS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

  const pluginDir = path.resolve(env.DC2_PLUGIN_DIR ?? path.join(homedir, '.config', 'dc2', 'plugins'));
  const auditFile = path.resolve(env.DC2_AUDIT_LOG ?? path.join(homedir, '.local', 'state', 'dc2', 'audit.jsonl'));
  const unprotect = parseUnprotect(env);

  // Config values are CEILINGS. A per-call argument may lower a limit but never raise it above
  // the value the operator set. Each limit below is read by the tool it names; nothing else
  // relaxes it.
  return Object.freeze({
    allowedRoots: Object.freeze(allowedRoots),
    // The audit log and plugin dir are always protected; DC2_UNPROTECT cannot name them.
    protectedPaths: Object.freeze([...defaultProtectedPaths(homedir, unprotect), auditFile, pluginDir, ...(env.DC2_FRAMEWORK_STATE ? [path.resolve(env.DC2_FRAMEWORK_STATE), fileURLToPath(new URL('../../', import.meta.url))] : [])]),
    unprotected: Object.freeze(unprotect),
    pluginDir,
    auditFile,
    mode,
    // Shell execution follows the mode (off in restricted); DC2_ENABLE_SHELL overrides it.
    enableShell: parseBoolEnv(env, 'DC2_ENABLE_SHELL', preset.enableShell),
    shell: env.DC2_SHELL ?? '/bin/sh',
    blockedCommands: Object.freeze(blockedCommands),
    fileReadLineLimit: parseIntEnv(env, 'DC2_FILE_READ_LINE_LIMIT', 1000, { min: 1, max: 100000 }),
    maxFileBytes: parseIntEnv(env, 'DC2_MAX_FILE_BYTES', 10 * 1024 * 1024, { min: 1, max: 1024 ** 3 }),
    maxWriteBytes: parseIntEnv(env, 'DC2_MAX_WRITE_BYTES', 5 * 1024 * 1024, { min: 1, max: 1024 ** 3 }),
    maxListEntriesPerDir: parseIntEnv(env, 'DC2_MAX_LIST_ENTRIES', 100, { min: 1, max: 100000 }),
    commandTimeoutMs: parseIntEnv(env, 'DC2_COMMAND_TIMEOUT_MS', 120000, { min: 1, max: 600000 }),
    outputCapBytes: parseIntEnv(env, 'DC2_OUTPUT_CAP_BYTES', 1024 * 1024, { min: 1024, max: 64 * 1024 * 1024 }),
    searchTimeoutMs: parseIntEnv(env, 'DC2_SEARCH_TIMEOUT_MS', 30000, { min: 1, max: 600000 }),
    maxSearchFiles: parseIntEnv(env, 'DC2_MAX_SEARCH_FILES', 100000, { min: 1, max: 10000000 }),
  });
}
