import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const cli=path.resolve('src/cli.mjs');
function fixture(t){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dc2-prod-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const work=path.join(dir,'workspace');fs.mkdirSync(work);
 const env={...process.env,DC2_HOME:path.join(dir,'state')};
 return {dir,work,env,run:(...args)=>spawnSync(process.execPath,[cli,...args],{env,cwd:dir,encoding:'utf8',timeout:15000})};
}
test('sandbox shell requires explicit local opt-in and cannot be granted remotely',t=>{
 const {run,work}=fixture(t);
 if(process.platform==='win32'){assert.notEqual(run('setup','--workspace',work,'--enable-shell').status,0);return;}
 assert.equal(run('setup','--workspace',work,'--enable-shell').status,0);
 assert.ok(JSON.parse(run('connect','--sandbox-shell').stdout).mcpServers.dc2.args.includes('--sandbox-shell'));
 assert.notEqual(run('connect','--remote','--tool','run_sandboxed').status,0);
});
test('Linux sandbox exposes one workspace, isolates host files and network and kills its children',async t=>{
 const {dir,work}=fixture(t);
 const {sandboxAvailable,runSandbox}=await import('../src/framework/sandbox.mjs');
 if(process.platform!=='linux'||!sandboxAvailable()){if(process.env.DC2_REQUIRE_SANDBOX==='1')assert.fail('Required Bubblewrap sandbox unavailable');t.skip('Bubblewrap unavailable');return;}
 const secret=path.join(dir,'outside');fs.writeFileSync(secret,'outside-canary');
 const r=await runSandbox({command:'printf ok > marker; test ! -e '+secret+'; test ! -e /etc/shadow; test ! -e /home/'+os.userInfo().username+'/.ssh; printf isolated',workspace:work});
 assert.equal(r.exitCode,0);assert.equal(r.stdout,'isolated');assert.equal(fs.readFileSync(path.join(work,'marker'),'utf8'),'ok');
 const network=await runSandbox({command:'readlink /proc/self/ns/net',workspace:work});assert.notEqual(network.stdout.trim(),fs.readlinkSync('/proc/self/ns/net'));
 const timeout=await runSandbox({command:'sleep 30',workspace:work,timeout:150});assert.equal(timeout.timedOut,true);
});
test('isolated executable worker receives JSON but no host workspace',async t=>{
 const {dir}=fixture(t);
 const {sandboxAvailable,runWorker}=await import('../src/framework/sandbox.mjs');
 if(process.platform!=='linux'||!sandboxAvailable()){if(process.env.DC2_REQUIRE_SANDBOX==='1')assert.fail('Required Bubblewrap sandbox unavailable');t.skip('Bubblewrap unavailable');return;}
 const script=path.join(dir,'worker.mjs');
 fs.writeFileSync(script,"let s='';for await(const c of process.stdin)s+=c;console.log(JSON.stringify({input:JSON.parse(s),host:process.getBuiltinModule('fs').existsSync('/home'),version:process.version}));");
 const out=await runWorker(script,{hello:'world'});
 assert.deepEqual(out,{input:{hello:'world'},host:false,version:process.version});
});
test('owner worker installation is disabled until enabled and runs in isolated mode',async t=>{
 const {run,dir}=fixture(t);const {sandboxAvailable}=await import('../src/framework/sandbox.mjs');
 if(!sandboxAvailable()){if(process.env.DC2_REQUIRE_SANDBOX==='1')assert.fail('Required Bubblewrap sandbox unavailable');t.skip('Bubblewrap unavailable');return;}
 const script=path.join(dir,'worker.mjs');fs.writeFileSync(script,"let s='';for await(const c of process.stdin)s+=c;console.log(JSON.stringify(JSON.parse(s)));");
 assert.equal(run('worker','install','hello-worker',script).status,0);
 assert.notEqual(run('worker','run','hello-worker','--input','{"a":1}').status,0);
 assert.equal(run('worker','enable','hello-worker').status,0);
 const out=run('worker','run','hello-worker','--input','{"a":1}');assert.equal(out.status,0,out.stderr);assert.deepEqual(JSON.parse(out.stdout),{a:1});
 assert.equal(run('worker','disable','hello-worker').status,0);
 assert.notEqual(run('worker','run','hello-worker').status,0);
});
test('durable supervisor records completion across CLI invocations and accepts cancellation',async t=>{
 const {run,work}=fixture(t);const {sandboxAvailable}=await import('../src/framework/sandbox.mjs');
 if(!sandboxAvailable()){if(process.env.DC2_REQUIRE_SANDBOX==='1')assert.fail('Required Bubblewrap sandbox unavailable');t.skip('Bubblewrap unavailable');return;}
 assert.equal(run('setup','--workspace',work,'--enable-shell').status,0);
 const start=run('process','start','--workspace',work,'--command','printf durable');assert.equal(start.status,0,start.stderr);
 const id=JSON.parse(start.stdout).id;
 let end;for(let n=0;n<50;n++){await new Promise(r=>setTimeout(r,50));end=JSON.parse(run('process','status',id).stdout);if(end.status==='completed')break;}
 assert.equal(end.status,'completed');assert.equal(end.result.stdout,'durable');
 const second=JSON.parse(run('process','start','--workspace',work,'--command','sleep 30').stdout);
 assert.equal(run('process','cancel',second.id).status,0);
 let cancelled;for(let n=0;n<50;n++){await new Promise(r=>setTimeout(r,50));cancelled=JSON.parse(run('process','status',second.id).stdout);if(cancelled.status==='cancelled')break;}
 assert.equal(cancelled.status,'cancelled');
});
test('dashboard requires owner login, same-origin CSRF and explicit extension actions',async t=>{
 const {env,run}=fixture(t),prev=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;
 t.after(()=>{if(prev===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=prev;});
 assert.equal(run('plugin','create','dashboard-test').status,0);assert.equal(run('plugin','install','./dashboard-test').status,0);
 const {dashboard}=await import('../src/framework/dashboard.mjs');let secret;
 const server=await dashboard(0,{onSecret:s=>secret=s});t.after(()=>new Promise(r=>server.close(r)));
 const origin='http://127.0.0.1:'+server.address().port;
 const post=(url,data,headers={})=>fetch(origin+url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:origin,...headers},body:new URLSearchParams(data),redirect:'manual'});
 assert.match(await (await fetch(origin)).text(),/Owner sign-in/);
 assert.equal((await post('/action',{action:'enable',type:'plugin',name:'dashboard-test'})).status,403);
 const login=await post('/login',{secret});assert.equal(login.status,303);const cookie=login.headers.get('set-cookie').split(';')[0];
 const html=await (await fetch(origin,{headers:{Cookie:cookie}})).text();assert.match(html,/dashboard-test/);
 const csrf=html.match(/name="csrf" value="([^"]+)"/)[1];const form={csrf,action:'enable',type:'plugin',name:'dashboard-test'};
 assert.equal((await post('/action',form,{Cookie:cookie,Origin:'https://bad.invalid'})).status,403);
 assert.equal((await post('/action',{...form,csrf:'bad'},{Cookie:cookie})).status,403);
 assert.equal((await post('/action',form,{Cookie:cookie})).status,303);
 assert.equal(JSON.parse(run('plugin','show','dashboard-test').stdout).enabled,true);
});
test('signed catalog installs a disabled declarative extension and rejects tampering',async t=>{
 const {run,dir}=fixture(t);const {generateKeyPairSync,sign}=await import('node:crypto');
 const {publicKey,privateKey}=generateKeyPairSync('ed25519'),key=path.join(dir,'key.pem'),catalog=path.join(dir,'catalog.json'),sig=path.join(dir,'catalog.sig');
 fs.writeFileSync(key,publicKey.export({format:'pem',type:'spki'}));
 const manifest={name:'signed-skill',type:'skill',version:'1.0.0',apiVersion:1,description:'Signed community instruction',platforms:['linux','darwin','win32'],permissions:{filesystem:'none',shell:false,network:false,desktop:false}};
 const content=JSON.stringify({apiVersion:1,expires:new Date(Date.now()+3600000).toISOString(),extensions:[{manifest,skill:'# signed'}]});fs.writeFileSync(catalog,content);fs.writeFileSync(sig,sign(null,Buffer.from(content),privateKey).toString('base64'));
 const flags=['--catalog',catalog,'--signature',sig,'--key',key];
 assert.equal(run('registry','list',...flags).status,0);
 const install=run('registry','install','signed-skill',...flags);assert.equal(install.status,0,install.stderr);assert.equal(JSON.parse(run('skill','show','signed-skill').stdout).enabled,false);
 fs.appendFileSync(catalog,' ');assert.notEqual(run('registry','list',...flags).status,0);
});
test('running MCP instance refuses revoked workspace and disabled extension without restart',async t=>{
 const {run,env,work}=fixture(t);const previous=process.env.DC2_HOME;process.env.DC2_HOME=env.DC2_HOME;
 t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;});
 assert.equal(run('setup','--workspace',work).status,0);fs.writeFileSync(path.join(work,'canary'),'readable');
 assert.equal(run('plugin','create','revoke-test').status,0);assert.equal(run('plugin','install','./revoke-test').status,0);assert.equal(run('plugin','enable','revoke-test').status,0);
 const {buildRuntime}=await import('../src/index.mjs');const {runtimeEnv}=await import('../src/framework/state.mjs');const {invoke}=await import('../src/core/server.mjs');const runtime=await buildRuntime(runtimeEnv());
 assert.equal((await invoke(runtime,'read_file',{path:path.join(work,'canary')})).isError,undefined);
 assert.equal((await invoke(runtime,'revoke_test__run',{})).isError,undefined);
 assert.equal(run('setup','--clear-workspaces').status,0);assert.equal(run('plugin','disable','revoke-test').status,0);
 assert.equal((await invoke(runtime,'read_file',{path:path.join(work,'canary')})).isError,true);
 assert.equal((await invoke(runtime,'revoke_test__run',{})).isError,true);
});
