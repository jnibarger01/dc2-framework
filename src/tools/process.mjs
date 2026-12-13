// Shell command execution. Registered ONLY when DC2_ENABLE_SHELL=1 (fail-closed).
//
// The blocked-command list is a deny-list for accidents and obvious mistakes. It is NOT a
// security boundary: a shell can always construct commands the parser does not see.
// The real limits are: explicit opt-in, path-checked cwd, timeout with process-group kill,
// output cap, secret-like environment variables removed, and an audit record for every run.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { coded } from './util.mjs';
import { config as frameworkConfig } from '../framework/state.mjs';

const SECRET_ENV = /token|secret|passw|key|cookie|credential|auth/i;

/** Returns the basenames of commands in each pipeline/list segment, skipping VAR=value prefixes. */
export function commandNames(command) {
  return command
    .split(/[;&|()\n`]+|\$\(/)
    .map((segment) => segment.trim().split(/\s+/).filter((t) => t && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)))
    .filter((tokens) => tokens.length > 0)
    .map((tokens) => path.basename(tokens[0]).toLowerCase());
}

export function assertNotBlocked(command, blocked) {
  const names = new Set(commandNames(command));
  const hit = blocked.find((b) => names.has(b));
  if (hit) throw coded('COMMAND_BLOCKED', `command "${hit}" is on the blocked list (DC2_BLOCKED_COMMANDS)`);
}

/** Home if a root allows it (so trusted/full mode do not start commands in "/"), else the first root. */
function defaultCwd(policy, config) {
  try {
    return policy.check(os.homedir());
  } catch {
    return config.allowedRoots[0];
  }
}

export function cleanEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV.test(k)) out[k] = v;
  return out;
}

export const runCommandTool = {
  name: 'run_command',
  risk: 'exec',
  description:
    'Run a shell command (sh -c) and wait for it to finish. Output is capped at DC2_OUTPUT_CAP_BYTES. ' +
    'On timeout the whole process group is killed. Secret-like environment variables are not passed to the command. ' +
    'The working directory must be inside an allowed root (default: home if allowed, else the first allowed root).',
  schema: z.object({
    command: z.string().min(1).max(10000),
    cwd: z.string().optional(),
    timeout_ms: z.number().int().min(1).max(600000).optional(),
  }),
  handler: async ({ command, cwd, timeout_ms }, ctx) => {
    const { config, policy } = ctx;
    if (!config.enableShell || (ctx.framework && !frameworkConfig().shell)) throw coded('SHELL_DISABLED', 'shell execution is disabled (set DC2_ENABLE_SHELL=1)');
    assertNotBlocked(command, config.blockedCommands);
    if (config.allowedRoots.length === 0) throw coded('NO_ROOTS', 'no allowed roots configured');

    const workdir = policy.check(cwd ?? defaultCwd(policy, config));
    // policy.check accepts not-yet-existing paths (for writes). spawn() with a missing cwd fails as
    // "spawn /bin/sh ENOENT", which reads as a broken shell, so name the real cause up front.
    let isDir = false;
    try { isDir = fs.statSync(workdir).isDirectory(); } catch { /* reported below */ }
    if (!isDir) throw coded('CWD_NOT_FOUND', `working directory does not exist or is not a directory: ${workdir}`);
    // DC2_COMMAND_TIMEOUT_MS is a ceiling: a per-call timeout can shorten it, never extend it.
    const timeout = Math.min(timeout_ms ?? config.commandTimeoutMs, config.commandTimeoutMs);

    return new Promise((resolve, reject) => {
      const child = spawn(config.shell, ['-c', command], {
        cwd: workdir,
        env: cleanEnv(process.env),
        detached: true, // own process group, so timeout can kill grandchildren too
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const cap = config.outputCapBytes;
      const chunks = { stdout: [], stderr: [] };
      const size = { stdout: 0, stderr: 0 };
      let truncated = false;
      let timedOut = false;

      const collect = (name) => (buf) => {
        const room = cap - size[name];
        if (room <= 0) {
          truncated = true;
          return;
        }
        const piece = buf.length > room ? buf.subarray(0, room) : buf;
        if (buf.length > room) truncated = true;
        chunks[name].push(piece);
        size[name] += piece.length;
      };
      child.stdout.on('data', collect('stdout'));
      child.stderr.on('data', collect('stderr'));

      let closed = false;
      let finished = false;
      let groupKilledAtExit = false;
      let timer;
      let grace;

      // Resolve exactly once. A descendant that escaped the process group, or that was started
      // in the background, can hold the stdio pipes open forever, so 'close' is not guaranteed.
      // We stop waiting after a short grace period and report that the pipes were left open.
      const finish = (exitCode, signal) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearTimeout(grace);
        // Always kill the group on the way out. A background job the command started would
        // otherwise keep running after the tool reports completion, with nobody tracking it.
        // If the 'exit' handler already did it, do not signal again: by now the leader is reaped,
        // and once the group is empty its ID is free for the kernel to hand to an unrelated group.
        if (!groupKilledAtExit) killGroup();
        child.stdout.destroy();
        child.stderr.destroy();
        resolve(
          JSON.stringify(
            {
              exitCode,
              signal,
              timedOut,
              truncated,
              pipesLeftOpen: !closed,
              stdout: Buffer.concat(chunks.stdout).toString('utf8'),
              stderr: Buffer.concat(chunks.stderr).toString('utf8'),
            },
            null,
            2,
          ),
        );
      };

      const killGroup = () => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };

      timer = setTimeout(() => {
        timedOut = true;
        killGroup();
        grace = setTimeout(() => finish(null, 'SIGKILL'), 500);
      }, timeout);

      child.on('error', (err) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearTimeout(grace);
        reject(coded('SPAWN_FAILED', err.message));
      });
      child.on('exit', (exitCode, signal) => {
        // Kill the group at the earliest point Node reports the leader's exit, not 250 ms later.
        // While a background member lives, the group ID stays reserved; killing now leaves no
        // window in which the ID could be reused before our signal lands.
        killGroup();
        groupKilledAtExit = true;
        // The shell is gone. Allow a moment for buffered output, then stop waiting on pipes.
        clearTimeout(grace);
        grace = setTimeout(() => finish(exitCode, signal), 250);
      });
      child.on('close', (exitCode, signal) => {
        closed = true;
        finish(exitCode, signal);
      });
    });
  },
};

export const processTools = [runCommandTool];
