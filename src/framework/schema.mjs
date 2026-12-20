// JSON Schema subset used by declarative plugins (SDK v2) for inputs, outputs and defaults.
//
// Shared infrastructure: this module is the single schema validator for declarative manifests.
// It deliberately implements a closed keyword set and REJECTS every other keyword at install time,
// so a manifest can never rely on a validation feature this runtime silently ignores.
// No new dependency is used: `ajv` is only a transitive dependency and is not declared here.

export const SCHEMA_TYPES = Object.freeze(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
const KEYWORDS = new Set([
  'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items',
  'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minLength', 'maxLength', 'pattern', 'default', 'title', 'description',
]);
const MAX_PATTERN = 200;

export class SchemaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SchemaError';
  }
}

/** Structural equality for JSON values (object key order is ignored). */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

/** Throws SchemaError if the schema uses anything outside the supported subset. */
export function assertSupportedSchema(schema, where = 'schema') {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new SchemaError(`${where} must be a JSON Schema object`);
  for (const key of Object.keys(schema)) {
    if (!KEYWORDS.has(key)) throw new SchemaError(`${where}: unsupported keyword "${key}" (supported: ${[...KEYWORDS].join(', ')})`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0 || !types.every((t) => SCHEMA_TYPES.includes(t))) {
      throw new SchemaError(`${where}.type must be one of ${SCHEMA_TYPES.join(', ')} (or an array of them)`);
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) throw new SchemaError(`${where}.enum must be a non-empty array`);
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems']) {
    if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) throw new SchemaError(`${where}.${key} must be a finite number`);
  }
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
    if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) throw new SchemaError(`${where}.${key} must be a non-negative integer`);
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string' || schema.pattern.length > MAX_PATTERN) throw new SchemaError(`${where}.pattern must be a string of at most ${MAX_PATTERN} characters`);
    try { new RegExp(schema.pattern, 'u'); } catch { throw new SchemaError(`${where}.pattern is not a valid regular expression`); }
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || !schema.required.every((r) => typeof r === 'string'))) {
    throw new SchemaError(`${where}.required must be an array of property names`);
  }
  if (schema.properties !== undefined) {
    if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) throw new SchemaError(`${where}.properties must be an object`);
    for (const [name, sub] of Object.entries(schema.properties)) assertSupportedSchema(sub, `${where}.properties.${name}`);
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    assertSupportedSchema(schema.additionalProperties, `${where}.additionalProperties`);
  }
  if (schema.items !== undefined) assertSupportedSchema(schema.items, `${where}.items`);
}

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v; // string, boolean, object
}

function matchesType(v, t) {
  const actual = typeOf(v);
  return t === 'number' ? actual === 'number' || actual === 'integer' : actual === t || (t === 'object' && actual === 'object');
}

/**
 * Returns a list of { path, message } problems. An empty list means the value conforms.
 * `path` is a readable dotted path such as "inputs.options.enabled" or "inputs.items[2]".
 */
export function validate(schema, value, path = 'value') {
  const errors = [];
  check(schema, value, path, errors);
  return errors;
}

function check(s, v, p, errors) {
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.some((t) => matchesType(v, t))) {
      errors.push({ path: p, message: `expected ${types.join(' or ')} but got ${typeOf(v)}` });
      return;
    }
  }
  if (s.enum !== undefined && !s.enum.some((e) => deepEqual(e, v))) {
    errors.push({ path: p, message: `must be one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}` });
  }
  if (s.const !== undefined && !deepEqual(s.const, v)) errors.push({ path: p, message: `must equal ${JSON.stringify(s.const)}` });
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) errors.push({ path: p, message: `${v} is less than the minimum ${s.minimum}` });
    if (s.maximum !== undefined && v > s.maximum) errors.push({ path: p, message: `${v} is greater than the maximum ${s.maximum}` });
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) errors.push({ path: p, message: `${v} must be greater than ${s.exclusiveMinimum}` });
    if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) errors.push({ path: p, message: `${v} must be less than ${s.exclusiveMaximum}` });
  }
  if (typeof v === 'string') {
    const len = [...v].length;
    if (s.minLength !== undefined && len < s.minLength) errors.push({ path: p, message: `must be at least ${s.minLength} characters (got ${len})` });
    if (s.maxLength !== undefined && len > s.maxLength) errors.push({ path: p, message: `must be at most ${s.maxLength} characters (got ${len})` });
    if (s.pattern !== undefined && !new RegExp(s.pattern, 'u').test(v)) errors.push({ path: p, message: `does not match pattern ${s.pattern}` });
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) errors.push({ path: p, message: `must contain at least ${s.minItems} items (got ${v.length})` });
    if (s.maxItems !== undefined && v.length > s.maxItems) errors.push({ path: p, message: `must contain at most ${s.maxItems} items (got ${v.length})` });
    if (s.items !== undefined) v.forEach((item, i) => check(s.items, item, `${p}[${i}]`, errors));
  }
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    for (const req of s.required ?? []) {
      if (!Object.hasOwn(v, req)) errors.push({ path: `${p}.${req}`, message: 'is required' });
    }
    const props = s.properties ?? {};
    for (const [k, sub] of Object.entries(props)) {
      if (Object.hasOwn(v, k)) check(sub, v[k], `${p}.${k}`, errors);
    }
    const extra = Object.keys(v).filter((k) => !Object.hasOwn(props, k));
    const ap = s.additionalProperties;
    if (ap === false) {
      for (const k of extra) errors.push({ path: `${p}.${k}`, message: `is not allowed (declared properties: ${Object.keys(props).join(', ') || 'none'})` });
    } else if (ap !== undefined && ap !== true) {
      for (const k of extra) check(ap, v[k], `${p}.${k}`, errors);
    }
  }
}

/**
 * Returns a deep copy of `value` with `default` values filled into absent object properties.
 * Defaults are applied before validation, so a required property with a default is satisfied.
 */
export function applyDefaults(schema, value) {
  const out = structuredClone(value);
  fill(schema, out);
  return out;
}

function fill(s, v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    if (Array.isArray(v) && s.items !== undefined) for (const item of v) fill(s.items, item);
    return;
  }
  for (const [k, sub] of Object.entries(s.properties ?? {})) {
    if (!Object.hasOwn(v, k) && sub.default !== undefined) v[k] = structuredClone(sub.default);
    if (Object.hasOwn(v, k)) fill(sub, v[k]);
  }
}

/** Static check: every `default` must itself conform to the schema it sits in. */
export function assertDefaultsConform(schema, where = 'schema') {
  for (const [name, sub] of Object.entries(schema.properties ?? {})) {
    const here = `${where}.properties.${name}`;
    if (sub.default !== undefined) {
      const errs = validate(sub, sub.default, here);
      if (errs.length) throw new SchemaError(`${here}.default does not conform: ${errs[0].message}`);
    }
    assertDefaultsConform(sub, here);
  }
}
