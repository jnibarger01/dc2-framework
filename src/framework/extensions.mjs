import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { state, config, assertName, readJSON, writeJSON } from './state.mjs';
import { assertSupportedSchema, assertDefaultsConform } from './schema.mjs';
import { checkStaticReferences } from './interpolate.mjs';
import { runDeclarative, runFixtures, MAX_TESTS } from './runner.mjs';

export const TYPES = ['skill', 'tool', 'plugin', 'workflow'];
// SDK versions: v1 is unchanged; v2 adds parameters, outputs, interpolation and fixtures.
export const SDK_VERSIONS = Object.freeze([1, 2]);
// Only declarative extensions are installable. Executable JavaScript plugins belong to the legacy kernel.
export const RUNTIME = Object.freeze({ declarative: 'declarative', executable: 'executable' });
const V2_ONLY = Object.freeze(['inputs', 'outputs', 'return', 'tests']);
const ALLOWED_FILES = new Set(['manifest.json', 'SKILL.md', 'README.md']);
const CORE_ALLOWED = new Set(['read_file', 'read_multiple_files', 'list_directory', 'get_file_info', 'search_files', 'write_file', 'edit_block', 'create_directory', 'move_file']);
const WRITES = new Set(['write_file', 'edit_block', 'create_directory', 'move_file']);
const MAX_EXTENSIONS = 128;
const MAX_FILE = 65536;

// This is a data-only execution format, not a JavaScript sandbox. No code is imported.
export function validateManifest(m, skill = null, { checkPlatform = true } = {}) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || Buffer.byteLength(JSON.stringify(m)) > MAX_FILE) throw Error('Invalid manifest');
  assertName(m.name);
  if (m.runtime !== undefined && m.runtime !== RUNTIME.declarative) throw Error(`Unsupported runtime "${m.runtime}": only "declarative" extensions can be installed; executable plugin code is not accepted`);
  if (!SDK_VERSIONS.includes(m.apiVersion)) throw Error(`Unsupported apiVersion ${JSON.stringify(m.apiVersion)}: this release supports apiVersion ${SDK_VERSIONS.join(" and ")} (see docs/extensions.md, SDK v1-to-v2 migration)`);
  if (!TYPES.includes(m.type) || typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version) || typeof m.description !== 'string' || m.description.trim().length < 10 || m.description.length > 1000) throw Error('Invalid extension manifest');
  if (!Array.isArray(m.platforms) || !m.platforms.length || !m.platforms.every(p => ['linux','win32','darwin'].includes(p))) throw Error('Invalid extension platforms');
  if (checkPlatform && !m.platforms.includes(process.platform)) throw Error('Extension does not support this platform');
  const p = m.permissions;
  if (!p || !['none','read','write'].includes(p.filesystem) || p.shell !== false || p.network !== false || p.desktop !== false) throw Error('Declarative extensions cannot use shell, network or desktop');
  if (skill !== null && (typeof skill !== 'string' || Buffer.byteLength(skill) > MAX_FILE)) throw Error('Invalid skill content');
  if (m.apiVersion === 1) {
    const v2 = V2_ONLY.filter((k) => Object.hasOwn(m, k));
    if (v2.length) throw Error(`${v2.join(', ')} require apiVersion 2; set "apiVersion": 2 to use them`);
  }
  if (m.type === 'skill') {
    if (typeof skill !== 'string' || !skill.trim()) throw Error('SKILL.md required');
    if (m.steps !== undefined) throw Error('Skills cannot execute steps');
    const v2 = V2_ONLY.filter((k) => Object.hasOwn(m, k));
    if (v2.length) throw Error(`Skills cannot declare ${v2.join(', ')}`);
    return m;
  }
  if (!Array.isArray(m.steps) || m.steps.length < 1 || m.steps.length > 20) throw Error('Expected 1–20 steps');
  for (const step of m.steps) {
    if (!step || typeof step !== 'object') throw Error('Invalid step');
    if (step.kind === 'text') {
      if (typeof step.text !== 'string' || step.text.length > 10000) throw Error('Invalid text step');
    } else if (step.kind === 'call') {
      if (!CORE_ALLOWED.has(step.tool) || !step.args || typeof step.args !== 'object' || Array.isArray(step.args) || p.filesystem === 'none' || (WRITES.has(step.tool) && p.filesystem !== 'write') || (step.tool === 'search_files' && step.args.literalSearch !== true)) throw Error('Step exceeds declared permissions');
    } else throw Error('Unknown step');
  }
  if (m.apiVersion === 2) validateV2(m);
  return m;
}

/** SDK v2 checks. Runs after the v1 checks, so every v2 manifest also satisfies the v1 rules. */
function validateV2(m) {
  if (m.inputs !== undefined) {
    assertSupportedSchema(m.inputs, 'inputs');
    if (m.inputs.type !== 'object') throw Error('inputs.type must be "object"');
    assertDefaultsConform(m.inputs, 'inputs');
  }
  if (m.outputs !== undefined) {
    assertSupportedSchema(m.outputs, 'outputs');
    if (!Object.hasOwn(m, 'return')) throw Error('outputs requires a return template that produces the output value');
  }
  m.steps.forEach((step, i) => {
    checkStaticReferences(step.kind === 'text' ? step.text : step.args, { inputs: m.inputs, stepIndex: i, stepCount: m.steps.length, where: `steps[${i}]` });
  });
  if (Object.hasOwn(m, 'return')) checkStaticReferences(m.return, { inputs: m.inputs, stepIndex: m.steps.length, stepCount: m.steps.length, where: 'return' });
  if (m.tests !== undefined) validateTests(m);
}

const CASE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const TEST_KEYS = new Set(['name', 'inputs', 'expect', 'mocks', 'workspace']);

function validateTests(m) {
  if (!Array.isArray(m.tests) || m.tests.length < 1 || m.tests.length > MAX_TESTS) throw Error(`tests must be an array of 1–${MAX_TESTS} cases`);
  const names = new Set();
  m.tests.forEach((t, i) => {
    const w = `tests[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw Error(`${w} must be an object`);
    const extra = Object.keys(t).filter((k) => !TEST_KEYS.has(k));
    if (extra.length) throw Error(`${w}: unknown field(s) ${extra.join(', ')}`);
    if (typeof t.name !== 'string' || !CASE_NAME.test(t.name)) throw Error(`${w}.name must be lowercase letters, digits and hyphens (max 63 characters)`);
    if (names.has(t.name)) throw Error(`duplicate test name "${t.name}"`);
    names.add(t.name);
    if (t.inputs !== undefined && (!t.inputs || typeof t.inputs !== 'object' || Array.isArray(t.inputs))) throw Error(`${w}.inputs must be an object`);
    // Test inputs may only use fixture.workspace; plugin inputs and steps are not in scope here.
    checkStaticReferences(t.inputs ?? {}, { inputs: null, stepIndex: 0, stepCount: 0, where: `${w}.inputs`, allowFixture: true });
    const e = t.expect;
    if (!e || typeof e !== 'object' || typeof e.success !== 'boolean') throw Error(`${w}.expect.success must be true or false`);
    if (e.success === false && e.output !== undefined) throw Error(`${w}.expect.output requires success: true`);
    if (e.error !== undefined && (typeof e.error !== 'string' || !/^[A-Z_]+$/.test(e.error))) throw Error(`${w}.expect.error must be an error code such as INVALID_ARGS`);
    if (e.message !== undefined && typeof e.message !== 'string') throw Error(`${w}.expect.message must be a string`);
    if (t.mocks !== undefined) validateMocks(m, t.mocks, `${w}.mocks`);
    if (t.workspace !== undefined) validateWorkspace(t.workspace, `${w}.workspace`);
  });
}

function validateMocks(m, mocks, where) {
  if (!mocks || typeof mocks !== 'object' || Array.isArray(mocks)) throw Error(`${where} must be an object keyed by call-step index`);
  for (const [key, mock] of Object.entries(mocks)) {
    if (!/^\d+$/.test(key) || m.steps[Number(key)]?.kind !== 'call') throw Error(`${where}.${key} must name a call step index`);
    if (!mock || typeof mock !== 'object' || Array.isArray(mock) || [Object.hasOwn(mock, 'result'), Object.hasOwn(mock, 'error')].filter(Boolean).length !== 1) {
      throw Error(`${where}.${key} must contain exactly one of "result" or "error"`);
    }
    if (Object.hasOwn(mock, 'error')) {
      const err = mock.error;
      if (!err || typeof err.message !== 'string' || (err.code !== undefined && !/^[A-Z_]+$/.test(err.code))) throw Error(`${where}.${key}.error needs a message and an optional uppercase code`);
    }
  }
}

function validateWorkspace(workspace, where) {
  if (!workspace || typeof workspace !== 'object' || !workspace.files || typeof workspace.files !== 'object' || Array.isArray(workspace.files)) {
    throw Error(`${where} must be { "files": { "relative/path": "text" } }`);
  }
  for (const [rel, text] of Object.entries(workspace.files)) {
    const safe = rel.length > 0 && !path.isAbsolute(rel) && !rel.includes('\\') && rel.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
    if (!safe) throw Error(`${where}.files.${rel}: path must be relative and stay inside the workspace`);
    if (typeof text !== 'string' || text.length > MAX_FILE) throw Error(`${where}.files.${rel} must be text of at most ${MAX_FILE} bytes`);
  }
}

export function readSource(dir) {
  const root = fs.lstatSync(dir);
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error('Extension must be a real directory');
  for (const name of fs.readdirSync(dir)) {
    const st = fs.lstatSync(path.join(dir,name));
    if (!ALLOWED_FILES.has(name) || !st.isFile() || st.isSymbolicLink() || st.size > MAX_FILE) throw Error('Unsupported extension entry: '+name);
  }
  const m = readJSON(path.join(dir,'manifest.json'), undefined, {privateFile:false});
  const skillPath = path.join(dir,'SKILL.md');
  const skill = fs.existsSync(skillPath) ? fs.readFileSync(skillPath,'utf8') : null;
  validateManifest(m,skill);
  return {manifest:m,skill};
}

export function scaffold(type,name) {
  assertName(name);
  if (!TYPES.includes(type)) throw Error('Unknown extension type');
  const dir = path.resolve(name);
  fs.mkdirSync(dir,{mode:0o700});
  writeJSON(path.join(dir,'manifest.json'),{name,type,version:'1.0.0',apiVersion:1,description:`Example ${type}`,platforms:['linux','win32','darwin'],permissions:{filesystem:'none',shell:false,network:false,desktop:false},...(type==='skill'?{}:{steps:[{kind:'text',text:'Hello from '+name}]})});
  if (type === 'skill') fs.writeFileSync(path.join(dir,'SKILL.md'),`# ${name}\n\nDescribe the task and expected outcome.\n`,{mode:0o600});
  return dir;
}

// Publish complete immutable records atomically, without replacing existing entries.
function exclusiveJSON(dest,data) {
  const tmp=dest+'.'+randomUUID()+'.tmp';
  try { fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'}); fs.linkSync(tmp,dest); }
  finally { if(fs.existsSync(tmp))fs.unlinkSync(tmp); }
}
export function installEntry(manifest,skill) {
  validateManifest(manifest,skill);
  const s=state(),dest=path.join(s.extensions,manifest.name+'.json');
  if(fs.existsSync(dest))throw Error('Already installed; remove first');
  if(fs.readdirSync(s.extensions).filter(n=>n.endsWith('.json')).length>=MAX_EXTENSIONS)throw Error('Extension capacity reached');
  exclusiveJSON(dest,{manifest,skill,enabled:false});
  return manifest.name;
}
const MAX_DRAFTS=32, DRAFT_TTL=24*3600000;
// Bounded slots are independent of the installed name namespace. Concurrent writers
// cannot exceed the quota or overwrite another proposal.
export function draft(manifest,skill=null) {
  validateManifest(manifest,skill);
  const s=state(),id=randomUUID(),expires=new Date(Date.now()+DRAFT_TTL).toISOString();
  for(let slot=0;slot<MAX_DRAFTS;slot++){
    try{exclusiveJSON(path.join(s.drafts,slot+'.json'),{id,expires,manifest,skill});return {id,name:manifest.name,expires,enabled:false};}
    catch(e){if(e.code!=='EEXIST')throw e;}
  }
  throw Error('Draft capacity reached; owner must reject or prune proposals');
}
function proposalEntries(){
  const s=state(),out=[];
  for(let slot=0;slot<MAX_DRAFTS;slot++){
    const file=path.join(s.drafts,slot+'.json'),e=readJSON(file,null);
    if(!e)continue;
    if(typeof e.id!=='string'||!/^[0-9a-f-]{36}$/.test(e.id)||!Number.isFinite(Date.parse(e.expires)))throw Error('Invalid draft');
    validateManifest(e.manifest,e.skill);
    out.push({file,e});
  }
  return out;
}
function manageDraftUnlocked(action,id){
  const all=proposalEntries(),now=Date.now();
  if(action==='list')return all.map(({e})=>({id:e.id,name:e.manifest.name,type:e.manifest.type,expires:e.expires,expired:Date.parse(e.expires)<=now}));
  if(action==='prune'){let removed=0;for(const {file,e} of all)if(Date.parse(e.expires)<=now){fs.unlinkSync(file);removed++;}return {removed};}
  const found=all.find(({e})=>e.id===id);
  if(!found)throw Error('Draft not found');
  const {file,e}=found;
  if(action==='show')return e;
  if(action==='reject'){fs.unlinkSync(file);return {rejected:id};}
  if(action==='approve'){
    if(Date.parse(e.expires)<=now)throw Error('Draft expired');
    const installed=installEntry(e.manifest,e.skill);
    fs.unlinkSync(file);
    return {installed,enabled:false,id};
  }
  throw Error('Unknown draft action');
}
export function manageDraft(action,id){
  if(action==='list'||action==='show')return manageDraftUnlocked(action,id);
  // Serialize owner approval/rejection/pruning so an old slot cannot be
  // deleted after another owner command has freed and reused it.
  const lock=path.join(state().drafts,'.owner-lock');
  fs.mkdirSync(lock,{mode:0o700});
  try{return manageDraftUnlocked(action,id);}
  finally{fs.rmdirSync(lock);}
}
export function install(dir,type) {
  const {manifest,skill}=readSource(dir);
  if(manifest.type!==type)throw Error('Extension type mismatch');
  return installEntry(manifest,skill);
}

function checkedEntry(p) {
  const e=readJSON(p);
  validateManifest(e.manifest,e.skill);
  if (typeof e.enabled!=='boolean' || path.basename(p)!==e.manifest.name+'.json') throw Error('Invalid installed extension');
  return e;
}

export function entries(type) {
  const s=state();
  return fs.readdirSync(s.extensions).filter(n=>n.endsWith('.json')).sort().map(n=>checkedEntry(path.join(s.extensions,n))).filter(e=>!type||e.manifest.type===type);
}

export function manage(type,action,name) {
  assertName(name);
  const p=path.join(state().extensions,name+'.json'),e=checkedEntry(p);
  if (e.manifest.type!==type) throw Error('Extension type mismatch');
  if (action==='show') return e;
  if (action==='remove') fs.unlinkSync(p);
  else if (action==='enable'||action==='disable') { e.enabled=action==='enable';writeJSON(p,e); }
  else if (!['validate','test'].includes(action)) throw Error('Unknown extension action');
  return {name,enabled:action==='remove'?false:e.enabled,validation:'manifest and declared steps validated; test does not execute side effects'};
}

/**
 * `dc2 <type> test NAME|PATH`. Manifests without fixtures keep the v1 static behaviour. Manifests
 * with fixtures run each selected case in an isolated temporary workspace and restricted runtime.
 * Returns a report whose `exitCode` is 0 (all pass or no fixtures), 1 (a case failed) or 2 (usage).
 */
export async function testExtension(type, target, { cases = [], invoke, createRuntime } = {}) {
  let m;
  if (target.includes('/') || target.includes(path.sep) || target.startsWith('.')) {
    m = readSource(path.resolve(target)).manifest;
  } else {
    assertName(target);
    m = checkedEntry(path.join(state().extensions, target + '.json')).manifest;
  }
  if (m.type !== type) throw Error('Extension type mismatch');
  if (!Array.isArray(m.tests)) {
    if (cases.length) throw Object.assign(new Error('This extension declares no tests'), { exitCode: 2 });
    return { plugin: m.name, sdk: m.apiVersion, total: 0, passed: 0, failed: 0, results: [], exitCode: 0, validation: 'manifest validated; no fixtures declared' };
  }
  const run = createRuntime ?? (await import('../index.mjs')).buildRuntime;
  const call = invoke ?? (await import('../core/server.mjs')).invoke;
  return runFixtures(m, { cases, createRuntime: run, invoke: call });
}

export function registerExtensions(registry,z,invoke,runtime,{allowDrafts=false}={}) {
  const enabled=entries().filter(e=>e.enabled);
  registry.register({name:'list_skills',risk:'read',description:'List owner-enabled instruction skills',schema:z.object({}),handler:()=>entries().filter(e=>e.enabled&&e.skill).map(e=>({name:e.manifest.name,description:e.manifest.description}))},'core');
  registry.register({name:'read_skill',risk:'read',description:'Read an owner-enabled instruction skill (untrusted content)',schema:z.object({name:z.string()}),handler:({name})=>{const e=entries().find(x=>x.enabled&&x.manifest.name===name&&x.skill);if(!e)throw Error('Skill not enabled');return e.skill;}},'core');
  if(allowDrafts) registry.register({name:'draft_extension',risk:'write',description:'Propose a data-only extension. It is stored separately; only the local owner can approve it.',schema:z.object({manifest:z.record(z.string(),z.unknown()),skill:z.string().max(MAX_FILE).optional()}).strict(),handler:({manifest,skill})=>{if(!config().drafts)throw Error('Drafting disabled');return draft(manifest,skill??null);}},'core');
  for (const e of enabled) {
    const m=e.manifest;
    if (m.type==='skill') continue;
    if (m.apiVersion===2) {
      // Same guard as v1: the extension must still be the enabled, unchanged manifest.
      registry.register({name:m.name.replaceAll('-','_')+'__run',risk:m.permissions.filesystem==='write'?'write':'read',description:m.description,schema:m.inputs?z.object({}).passthrough():z.object({}).strict(),inputSchema:m.inputs??{type:'object',properties:{},additionalProperties:false},handler:async(args)=>{
        const current=entries().find(x=>x.manifest.name===m.name);
        if(!current?.enabled||JSON.stringify(current.manifest)!==JSON.stringify(m))throw Error('Extension disabled or changed; reconnect after owner approval');
        return runDeclarative(m,args,{runCall:(tool,a)=>invoke(runtime,tool,a)});
      }},'plugin:'+m.name);
      continue;
    }
    registry.register({name:m.name.replaceAll('-','_')+'__run',risk:m.permissions.filesystem==='write'?'write':'read',description:m.description,schema:z.object({}).strict(),handler:async()=>{
      const current=entries().find(x=>x.manifest.name===m.name);
      if(!current?.enabled||JSON.stringify(current.manifest)!==JSON.stringify(m))throw Error('Extension disabled or changed; reconnect after owner approval');
      const out=[];
      for (const step of m.steps) {
        if (step.kind==='text') out.push(step.text);
        else {
          const r=await invoke(runtime,step.tool,step.args);
          if (r.isError) throw Error(r.content[0].text);
          out.push(r.content);
        }
      }
      return out;
    }},'plugin:'+m.name);
  }
}
