// Path policy: every filesystem tool must pass through check() before touching disk.
// Paths are resolved through symlinks, so a link inside an allowed root that points
// outside it is denied. Non-existent targets are resolved via their nearest existing
// ancestor, so writes to new files get the same containment check.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class PolicyError extends Error {
  constructor(message, code = 'PATH_DENIED') {
    super(message);
    this.name = 'PolicyError';
    this.code = code;
  }
}

function realpathNearestAncestor(absPath) {
  let current = absPath;
  const missing = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...missing.reverse());
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      // A dangling symlink looks "missing" to realpath, but writing through it creates the
      // target wherever the link points. Refuse it instead of treating it as a plain new name.
      if (isDanglingSymlink(current)) {
        throw new PolicyError(`refusing to follow dangling symlink: ${current}`, 'DANGLING_SYMLINK');
      }
      const parent = path.dirname(current);
      if (parent === current) throw err;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function isDanglingSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function isInside(target, root) {
  if (process.platform === 'win32') { target = target.toLowerCase(); root = root.toLowerCase(); }
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return target === root || target.startsWith(prefix);
}

export class Policy {
  #roots;
  #protected;

  /**
   * @param allowedRoots  directories tools may touch
   * @param base          where relative paths resolve (home by default)
   * @param protect       paths no tool may touch even inside an allowed root (audit log, plugin dir)
   */
  constructor(allowedRoots, { base = os.homedir(), protect = [] } = {}) {
    this.base = base;
    this.#protected = protect.map((p) => realpathNearestAncestor(path.resolve(p)));
    this.#roots = allowedRoots.map((r) => {
      const abs = path.resolve(r);
      try {
        return fs.realpathSync.native(abs);
      } catch {
        return abs; // root missing: nothing can resolve inside it, so it grants nothing new
      }
    });
  }

  get roots() {
    return [...this.#roots];
  }

  /** True if this resolved path is a protected path or lies inside one. */
  isProtected(real) {
    return this.#protected.some((prot) => isInside(real, prot));
  }

  /** True if this resolved path is protected, inside one, or CONTAINS one (so moving it would relocate the protected path). */
  overlapsProtected(real) {
    return this.#protected.some((prot) => isInside(real, prot) || isInside(prot, real));
  }

  /** Expand ~ and resolve relative paths against the base (home) directory. */
  resolve(input) {
    if (typeof input !== 'string' || input.length === 0 || input.includes('\0')) {
      throw new PolicyError('path must be a non-empty string without NUL bytes');
    }
    const expanded = input === '~' || input.startsWith('~/') ? path.join(os.homedir(), input.slice(1)) : input;
    return path.resolve(this.base, expanded);
  }

  /** Returns the symlink-resolved absolute path if it is inside an allowed root; throws otherwise. */
  check(input) {
    const abs = this.resolve(input);
    return this.#assertAllowed(abs, realpathNearestAncestor(abs));
  }

  /**
   * Like check(), but the FINAL path component is not followed. The parent is resolved through
   * symlinks and must be inside a root; the entry itself is addressed as-is. Use this for
   * operations on directory entries (rename/move), so a symlink is handled as the link it is.
   * For a non-symlink entry the result equals check().
   */
  checkEntry(input) {
    const abs = this.resolve(input);
    const name = path.basename(abs);
    if (name === '' || abs === path.parse(abs).root) return this.check(input);
    const real = path.join(realpathNearestAncestor(path.dirname(abs)), name);
    return this.#assertAllowed(abs, real);
  }

  #assertAllowed(abs, real) {
    if (!this.#roots.some((root) => isInside(real, root))) {
      throw new PolicyError(`path is outside allowed roots: ${abs}`);
    }
    if (this.isProtected(real)) {
      throw new PolicyError(`path is protected and cannot be accessed by tools: ${abs}`, 'PROTECTED_PATH');
    }
    return real;
  }
}
