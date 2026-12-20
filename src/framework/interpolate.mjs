// Deterministic, typed interpolation for declarative plugins (SDK v2).
//
// References (the only dynamic syntax; there is no evaluation of any kind):
//   {{input.name}}  {{input.options.enabled}}  {{input.files.0}}
//   {{step.0.result}}  {{step.0.result.files}}  {{step.0.result.files.1}}
//   {{fixture.workspace}}   (test fixtures only; rejected everywhere else)
//
// Rules:
//   - A string that is exactly one reference takes the referenced JSON value with its type
//     (numbers stay numbers, objects stay objects).
//   - A reference embedded in a larger string must resolve to a string, number or boolean.
//   - `\{{` produces a literal `{{`. Any other `{{` must start a valid reference, or it is an error.
//   - Substituted values are data. They are never parsed as code, templates or tool names.
//   - Object KEYS are never interpolated; the tool name of a call step is never interpolated.
//   - Undefined paths, malformed references, forward references and references to steps that did
//     not complete are errors that name the step and the parameter.
const SEG = /^[A-Za-z0-9_-]+$/;
const ROOT_INPUT = 'input';
const ROOT_STEP = 'step';
const ROOT_FIXTURE = 'fixture';

export class InterpolationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InterpolationError';
    this.code = 'INTERPOLATION_ERROR';
  }
}

/** Parses the text inside {{ }} into a reference object. Throws on anything not in the grammar. */
export function parseReference(inner, where) {
  const text = inner.trim();
  const parts = text.split('.');
  if (parts.length < 2 || !parts.slice(1).every((s) => SEG.test(s))) {
    throw new InterpolationError(`${where}: malformed reference "{{${inner}}}"`);
  }
  const [root, ...rest] = parts;
  if (root === ROOT_INPUT) return { root, path: rest, text };
  if (root === ROOT_FIXTURE) {
    if (rest.length !== 1 || rest[0] !== 'workspace') throw new InterpolationError(`${where}: unknown fixture reference "{{${text}}}" (only fixture.workspace exists)`);
    return { root, path: rest, text };
  }
  if (root === ROOT_STEP) {
    if (!/^\d+$/.test(rest[0] ?? '') || rest[1] !== 'result') {
      throw new InterpolationError(`${where}: malformed step reference "{{${text}}}" (expected step.<index>.result[.path])`);
    }
    return { root, index: Number(rest[0]), path: rest.slice(2), text };
  }
  throw new InterpolationError(`${where}: unknown reference root "${root}" in "{{${text}}}" (use input, step or fixture)`);
}

/**
 * Splits a string into literal and reference parts.
 * Returns an array of { lit: string } and { ref: object } items.
 */
export function parseTemplate(str, where) {
  const parts = [];
  let buf = '';
  let i = 0;
  while (i < str.length) {
    if (str.startsWith('\\{{', i)) {
      buf += '{{';
      i += 3;
    } else if (str.startsWith('{{', i)) {
      const end = str.indexOf('}}', i + 2);
      if (end < 0) throw new InterpolationError(`${where}: unclosed reference "{{" (write "\\{{" for a literal)`);
      if (buf) parts.push({ lit: buf });
      buf = '';
      parts.push({ ref: parseReference(str.slice(i + 2, end), where) });
      i = end + 2;
    } else {
      buf += str[i];
      i += 1;
    }
  }
  if (buf) parts.push({ lit: buf });
  return parts;
}

/** Whether a value (possibly nested) contains any reference syntax. Used to skip plain strings. */
export function hasReference(value) {
  if (typeof value === 'string') return value.includes('{{');
  if (Array.isArray(value)) return value.some(hasReference);
  if (value && typeof value === 'object') return Object.values(value).some(hasReference);
  return false;
}

/**
 * Static checks, run at install time. Rejects references that can never resolve:
 * unknown input names, forward or self references to steps, references to fixture values
 * outside tests, and malformed syntax.
 */
export function checkStaticReferences(value, { inputs, stepIndex, stepCount, where, allowFixture = false }) {
  if (typeof value === 'string') {
    if (!value.includes('{{')) return;
    for (const part of parseTemplate(value, where)) {
      if (!part.ref) continue;
      const r = part.ref;
      if (r.root === ROOT_FIXTURE && !allowFixture) {
        throw new InterpolationError(`${where}: "{{${r.text}}}" is only valid inside tests[].inputs`);
      }
      if (r.root === ROOT_INPUT) {
        const declared = inputs?.properties ?? {};
        if (!Object.hasOwn(declared, r.path[0] ?? '')) {
          throw new InterpolationError(`${where}: "{{${r.text}}}" refers to an input that is not declared in inputs.properties`);
        }
      }
      if (r.root === ROOT_STEP) {
        if (r.index >= stepCount) throw new InterpolationError(`${where}: "{{${r.text}}}" refers to step ${r.index}, which does not exist`);
        if (r.index >= stepIndex) throw new InterpolationError(`${where}: forward reference "{{${r.text}}}" from step ${stepIndex}; a step may only use earlier steps`);
      }
    }
    return;
  }
  if (Array.isArray(value)) value.forEach((v, i) => checkStaticReferences(v, { inputs, stepIndex, stepCount, where: `${where}[${i}]`, allowFixture }));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) checkStaticReferences(v, { inputs, stepIndex, stepCount, where: `${where}.${k}`, allowFixture });
  }
}

function lookup(base, segs, text, where) {
  let cur = base;
  for (const seg of segs) {
    const isIndex = Array.isArray(cur) && /^\d+$/.test(seg) && Number(seg) < cur.length;
    const isKey = cur !== null && typeof cur === 'object' && !Array.isArray(cur) && Object.hasOwn(cur, seg);
    if (!isIndex && !isKey) throw new InterpolationError(`${where}: undefined reference "{{${text}}}" (no "${seg}" at this point)`);
    cur = cur[seg];
  }
  return cur;
}

function resolveRef(ref, ctx, where) {
  if (ref.root === ROOT_FIXTURE) {
    if (!ctx.fixture) throw new InterpolationError(`${where}: "{{${ref.text}}}" is only available inside plugin tests`);
    return ctx.fixture.workspace;
  }
  if (ref.root === ROOT_INPUT) {
    if (!ctx.inputs) throw new InterpolationError(`${where}: undefined reference "{{${ref.text}}}" (this plugin declares no inputs)`);
    return lookup(ctx.inputs, ref.path, ref.text, where);
  }
  if (ref.index >= ctx.stepIndex) throw new InterpolationError(`${where}: forward reference "{{${ref.text}}}" from step ${ctx.stepIndex}`);
  if (!ctx.completed.has(ref.index)) throw new InterpolationError(`${where}: step ${ref.index} did not complete, so "{{${ref.text}}}" is undefined`);
  return lookup(ctx.results[ref.index], ref.path, ref.text, where);
}

/** Interpolates one string. A whole-string reference keeps the JSON type of its value. */
export function interpolateString(str, ctx, where) {
  const parts = parseTemplate(str, where);
  if (parts.length === 1 && parts[0].ref) return structuredClone(resolveRef(parts[0].ref, ctx, where));
  let out = '';
  for (const part of parts) {
    if (part.lit !== undefined) {
      out += part.lit;
      continue;
    }
    const v = resolveRef(part.ref, ctx, where);
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out += String(v);
    else {
      throw new InterpolationError(`${where}: "{{${part.ref.text}}}" is ${v === null ? 'null' : Array.isArray(v) ? 'an array' : 'an object'}; only a whole-value reference can carry it`);
    }
  }
  return out;
}

/** Recursively interpolates every string VALUE in a JSON value. Keys and non-strings are kept as-is. */
export function interpolateValue(value, ctx, where) {
  if (typeof value === 'string') return value.includes('{{') || value.includes('\\{{') ? interpolateString(value, ctx, where) : value;
  if (Array.isArray(value)) return value.map((v, i) => interpolateValue(v, ctx, `${where}[${i}]`));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolateValue(v, ctx, `${where}.${k}`);
    return out;
  }
  return value;
}
