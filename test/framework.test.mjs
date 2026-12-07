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
test('agent draft is inert, cannot replace existing extension, and is explicitly reviewed',async t=>{
 const {env,run}=fixture(t);const previous=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;});
 const {draft}=await import('../src/framework/extensions.mjs');const m={name:'agent-proposal',type:'skill',version:'1.0.0',apiVersion:1,description:'Proposed agent instruction',platforms:['linux','darwin','win32'],permissions:{filesystem:'none',shell:false,network:false,desktop:false}};
 assert.equal(draft(m,'# Instructions').enabled,false);assert.throws(()=>draft(m,'replacement'));const e=JSON.parse(run('skill','show','agent-proposal').stdout);assert.equal(e.skill,'# Instructions');assert.equal(e.enabled,false);assert.equal(run('skill','enable','agent-proposal').status,0);
});
