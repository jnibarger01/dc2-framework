import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const cli = path.resolve('src/cli.mjs');
function fixture(t) {
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dc2-framework-'))); t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const env={...process.env,DC2_HOME:path.join(dir,'state')};
 function run(...args){return spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:'utf8'});}
 return {dir,env,run};
}
test('setup creates restricted configuration, is idempotent and supports explicit workspace',t=>{
 const {dir,run}=fixture(t); assert.equal(run('setup').status,0); assert.equal(run('setup','--workspace',dir).status,0); const s=JSON.parse(run('status').stdout); assert.deepEqual(s.roots,[dir]); assert.equal(s.shell,false);
});
test('declarative plugin is installed disabled, enabled explicitly, and removed',t=>{
 const {run}=fixture(t); assert.equal(run('plugin','create','hello-world').status,0); assert.equal(run('plugin','install','./hello-world').status,0); assert.equal(JSON.parse(run('plugin','list').stdout)[0].enabled,false); assert.equal(run('plugin','test','hello-world').status,0); assert.equal(run('plugin','enable','hello-world').status,0); assert.equal(JSON.parse(run('plugin','list').stdout)[0].enabled,true); assert.equal(run('plugin','disable','hello-world').status,0); assert.equal(run('plugin','remove','hello-world').status,0); assert.deepEqual(JSON.parse(run('plugin','list').stdout),[]);
});
test('unsafe plugin names and executable source are refused by declarative installation',t=>{
 const {dir,run}=fixture(t); assert.notEqual(run('plugin','create','../escape').status,0); assert.equal(run('plugin','create','safe-one').status,0); fs.writeFileSync(path.join(dir,'safe-one','plugin.mjs'),'throw new Error("not allowed")'); assert.notEqual(run('plugin','install','./safe-one').status,0);
});
test('credentials are generated only on request and can be revoked',t=>{
 const {run}=fixture(t); const result=run('connect','--remote','--tool','read_file'); assert.equal(result.status,0,result.stderr); const grant=JSON.parse(result.stdout); assert.ok(grant.token.length>=43); assert.ok(!run('status').stdout.includes(grant.token)); assert.equal(run('disconnect',grant.id).status,0);
});
test('workspaces can be removed and shell remains explicitly opt-in',t=>{
 const {dir,run}=fixture(t);assert.equal(run('setup','--workspace',dir).status,0);assert.equal(run('setup','--clear-workspaces').status,0);assert.deepEqual(JSON.parse(run('status').stdout).roots,[]);assert.notEqual(run('connect','--remote','--tool','run_command').status,0);
});
test('declarative workflows cannot claim read permission and perform writes',t=>{
 const {dir,run}=fixture(t);assert.equal(run('workflow','create','check-write').status,0);const manifest=path.join(dir,'check-write','manifest.json');const m=JSON.parse(fs.readFileSync(manifest));m.permissions.filesystem='read';m.steps=[{kind:'call',tool:'write_file',args:{path:'x',content:'x'}}];fs.writeFileSync(manifest,JSON.stringify(m));assert.notEqual(run('workflow','install','./check-write').status,0);
});
test('skills install disabled and can be approved without code',t=>{
 const {run}=fixture(t);assert.equal(run('skill','create','my-skill').status,0);assert.equal(run('skill','install','./my-skill').status,0);assert.equal(JSON.parse(run('skill','list').stdout)[0].enabled,false);assert.equal(run('skill','enable','my-skill').status,0);assert.equal(JSON.parse(run('skill','list').stdout)[0].enabled,true);
});
test('grant verification fails after revocation; new roots are not implicitly granted',async t=>{
 const {dir,env,run}=fixture(t);const prev=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;t.after(()=>{if(prev===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=prev;});
 const {authenticate,grantRoots}=await import('../src/framework/state.mjs');run('setup','--workspace',dir);const g=JSON.parse(run('connect','--remote','--tool','read_file').stdout);const record=authenticate(g.token);assert.ok(record);assert.equal(authenticate('x'.repeat(43)),null);assert.deepEqual(grantRoots(record,[dir,path.join(dir,'new')]),[dir]);assert.deepEqual(grantRoots(record,[]),[]);run('disconnect',g.id);assert.equal(authenticate(g.token),null);
});
test('public repository example can be installed with ordinary source permissions',t=>{
 const {run}=fixture(t);const example=path.resolve('examples/plugins/hello-world');assert.equal(run('plugin','install',example).status,0);assert.equal(run('plugin','enable','hello-world').status,0);
});
test('agent drafts have unique IDs and never reserve an installed name',async t=>{
 const {env,run}=fixture(t);const previous=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;});
 const {draft}=await import('../src/framework/extensions.mjs');const m={name:'agent-proposal',type:'skill',version:'1.0.0',apiVersion:1,description:'Proposed agent instruction',platforms:['linux','darwin','win32'],permissions:{filesystem:'none',shell:false,network:false,desktop:false}};
 const a=draft(m,'# Instructions'),b=draft(m,'# Other proposal');assert.notEqual(a.id,b.id);assert.deepEqual(JSON.parse(run('skill','list').stdout),[]);assert.notEqual(run('skill','enable','agent-proposal').status,0);
 assert.equal(run('skill','create','agent-proposal').status,0);assert.equal(run('skill','install','./agent-proposal').status,0);assert.notEqual(run('draft','approve',a.id).status,0);assert.equal(run('skill','remove','agent-proposal').status,0);assert.equal(run('draft','approve',a.id).status,0);const e=JSON.parse(run('skill','show','agent-proposal').stdout);assert.equal(e.skill,'# Instructions');assert.equal(e.enabled,false);assert.equal(run('skill','enable','agent-proposal').status,0);assert.equal(JSON.parse(run('draft','list').stdout).length,1);
});

test('draft quota is independent from installations and expired drafts cannot be approved',async t=>{
 const {env,run}=fixture(t);const previous=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;});
 const {draft}=await import('../src/framework/extensions.mjs');
 const m={name:'quota-test',type:'skill',version:'1.0.0',apiVersion:1,description:'Proposed agent instruction',platforms:['linux','darwin','win32'],permissions:{filesystem:'none',shell:false,network:false,desktop:false}};
 const proposals=Array.from({length:32},()=>draft(m,'# Draft'));assert.throws(()=>draft(m,'# Too many'),/capacity/i);
 const dir=path.join(env.DC2_HOME,'drafts');const f=fs.readdirSync(dir).map(n=>path.join(dir,n)).find(p=>JSON.parse(fs.readFileSync(p)).id===proposals[0].id);
 const old=JSON.parse(fs.readFileSync(f));old.expires='2000-01-01T00:00:00.000Z';fs.writeFileSync(f,JSON.stringify(old));assert.notEqual(run('draft','approve',old.id).status,0);assert.equal(run('draft','prune').status,0);assert.ok(draft(m,'# Fresh').id);
});
test('MCP draft schema accepts manifest objects; drafting is opt-in and not remotely grantable',async t=>{
 const {env,run}=fixture(t);const previous=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;});
 const {buildRuntime}=await import('../src/index.mjs');const {runtimeEnv}=await import('../src/framework/state.mjs');
 let r=await buildRuntime(runtimeEnv());assert.equal(r.registry.has('draft_extension'),false);
 assert.equal(run('setup','--enable-drafts').status,0);assert.equal((await buildRuntime(runtimeEnv())).registry.has('draft_extension'),false);assert.ok(JSON.parse(run('connect','--allow-drafts').stdout).mcpServers.dc2.args.includes('--allow-drafts'));r=await buildRuntime(runtimeEnv({allowDrafts:true}));
 const m={name:'schema-test',type:'skill',version:'1.0.0',apiVersion:1,description:'Proposed agent instruction',platforms:['linux','darwin','win32'],permissions:{filesystem:'none',shell:false,network:false,desktop:false}};
 assert.equal(r.registry.get('draft_extension').schema.safeParse({manifest:m,skill:'# Test'}).success,true);
 assert.equal(r.registry.toMcpTools().find(x=>x.name==='draft_extension').inputSchema.type,'object');
 assert.notEqual(run('connect','--remote','--tool','draft_extension').status,0);
 assert.equal(run('setup','--disable-drafts').status,0);assert.equal((await buildRuntime(runtimeEnv())).registry.has('draft_extension'),false);
});

test('trusted shell requires owner opt-in AND explicit client launch; ordinary clients never inherit it',async t=>{
 const {dir,env,run}=fixture(t);const previous=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;});
 if(process.platform==='win32'){assert.notEqual(run('setup','--enable-shell').status,0);return;}
 const {buildRuntime}=await import('../src/index.mjs');const {runtimeEnv}=await import('../src/framework/state.mjs');const {invoke}=await import('../src/core/server.mjs');
 assert.equal(run('setup','--workspace',dir,'--enable-shell').status,0);
 assert.equal((await buildRuntime(runtimeEnv())).registry.has('run_command'),false);
 const r=await buildRuntime(runtimeEnv({trustedShell:true}));assert.equal(r.registry.has('run_command'),true);
 assert.ok(JSON.parse(run('connect','--trusted-shell').stdout).mcpServers.dc2.args.includes('--trusted-shell'));
 assert.ok(!JSON.parse(run('connect').stdout).mcpServers.dc2.args.includes('--trusted-shell'));
 assert.equal(run('setup','--disable-shell').status,0);
 const result=await invoke(r,'run_command',{command:'printf canary',cwd:dir});assert.equal(result.isError,true);
});
