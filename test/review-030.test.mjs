// Regression tests for the 0.3.0-alpha.1 review findings (PR #2): interrupted-job pruning,
// OAuth client lifecycle, canonical live-root comparison and per-entry catalog compatibility.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto';

function home(t){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dc2-review030-'))),prev=process.env.DC2_HOME;
 process.env.DC2_HOME=path.join(dir,'state');
 t.after(()=>{if(prev===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=prev;fs.rmSync(dir,{recursive:true,force:true});});
 return dir;
}

test('process prune removes interrupted jobs so they stop counting against capacity',async t=>{
 home(t);
 const {jobDir,getJob,listJobs,pruneJobs}=await import('../src/framework/jobs.mjs');
 const {writeJSON}=await import('../src/framework/state.mjs');
 const make=status=>{const id=randomUUID();fs.mkdirSync(jobDir(id),{mode:0o700});writeJSON(path.join(jobDir(id),'status.json'),{id,...status});return id;};
 // Supervisor gone (no recorded identity), queued but never started, finished, and a live queued job.
 const deadSupervisor=make({status:'running',created:new Date().toISOString(),pid:999999,start:'none'});
 const staleQueued=make({status:'queued',created:new Date(Date.now()-60000).toISOString()});
 const done=make({status:'completed',created:new Date().toISOString()});
 const fresh=make({status:'queued',created:new Date().toISOString()});
 assert.equal(getJob(deadSupervisor).status,'interrupted');
 assert.equal(getJob(staleQueued).status,'interrupted');
 assert.deepEqual(pruneJobs(),{removed:3});
 assert.deepEqual(listJobs().map(j=>j.id),[fresh]);
 assert.equal(fs.existsSync(jobDir(done)),false);
});

test('liveRoots compares canonical forms, so aliases of a granted root are not revoked',async()=>{
 const {liveRoots}=await import('../src/core/server.mjs');
 // Simulates Windows: setup stored the 8.3 short form, the policy holds the native long form.
 const long='C:\\Users\\runneradmin\\work',short='C:\\Users\\RUNNER~1\\work',other='C:\\other';
 const fake=map=>p=>{if(!(p in map))throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return map[p];};
 const realpath=fake({[long]:long,[short]:long,[other]:other});
 assert.deepEqual(liveRoots([long],[short],realpath),[long]);
 // The pre-fix comparison (string includes) revoked everything here:
 assert.deepEqual([long].filter(r=>[short].includes(r)),[]);
 // Removed from config, configured root now resolving elsewhere, or missing: all revoked.
 assert.deepEqual(liveRoots([long],[],realpath),[]);
 assert.deepEqual(liveRoots([long],[short],fake({[long]:long,[short]:other})),[]);
 assert.deepEqual(liveRoots([long],[short],fake({[long]:long})),[]);
 // Policy root swapped for a link after startup: revoked.
 assert.deepEqual(liveRoots([long],[short],fake({[long]:other,[short]:other})),[]);
 // Never grants a root the client did not start with.
 assert.deepEqual(liveRoots([long],[short,other],realpath),[long]);
});

test('running instance keeps a root configured through an alias and still loses it on revocation',async t=>{
 const dir=home(t);
 const work=path.join(dir,'work'),alias=path.join(dir,'alias'),elsewhere=path.join(dir,'elsewhere');
 fs.mkdirSync(work);fs.mkdirSync(elsewhere);fs.writeFileSync(path.join(work,'canary'),'readable');
 try{fs.symlinkSync(work,alias,process.platform==='win32'?'junction':'dir');}catch(e){t.skip('cannot create directory link: '+e.code);return;}
 const {state,writeJSON,runtimeEnv}=await import('../src/framework/state.mjs');
 const {buildRuntime}=await import('../src/index.mjs');const {invoke}=await import('../src/core/server.mjs');
 writeJSON(state().config,{version:1,roots:[alias],shell:false});
 const runtime=await buildRuntime(runtimeEnv());const read=()=>invoke(runtime,'read_file',{path:path.join(work,'canary')});
 const ok=await read();assert.equal(ok.isError,undefined,JSON.stringify(ok));
 // Retarget the configured alias: the running client must not follow it.
 fs.rmSync(alias,{recursive:false,force:true});fs.symlinkSync(elsewhere,alias,process.platform==='win32'?'junction':'dir');
 assert.equal((await read()).isError,true);
 fs.rmSync(alias,{force:true});fs.symlinkSync(work,alias,process.platform==='win32'?'junction':'dir');
 assert.equal((await read()).isError,undefined);
 writeJSON(state().config,{version:1,roots:[],shell:false});
 assert.equal((await read()).isError,true);
});

test('OAuth client registrations expire, evict unpaired first and never lock out paired clients',async t=>{
 home(t);
 const {oauthApp}=await import('../src/framework/oauth.mjs');const {state,writeJSON,readJSON}=await import('../src/framework/state.mjs');
 const redirect='http://127.0.0.1:19999/callback';const {clientsStore}=oauthApp('http://127.0.0.1:8765',[redirect]);
 const meta={redirect_uris:[redirect],token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code'],client_name:'Fixture'};
 const dir=path.join(state().h,'oauth-clients'),file=id=>path.join(dir,id+'.json');
 const first=clientsStore.registerClient(meta);
 assert.equal(first.expires,undefined);assert.equal(first.paired,undefined);
 const stored=readJSON(file(first.client_id));assert.equal(stored.paired,false);
 const ttl=Date.parse(stored.expires)-Date.now();assert.ok(ttl>3500000&&ttl<=3600000,String(ttl));
 assert.deepEqual(clientsStore.getClient(first.client_id),first);
 // Pairing extends the record and is invisible to the registration response shape.
 clientsStore.markPaired(first.client_id);
 const paired=readJSON(file(first.client_id));assert.equal(paired.paired,true);assert.ok(Date.parse(paired.expires)-Date.now()>29*86400000);
 assert.deepEqual(clientsStore.getClient(first.client_id),first);
 // Expired and legacy (no expiry, issued 31 days ago) records are unusable and pruned on registration.
 const expired=randomUUID(),legacy=randomUUID();
 writeJSON(file(expired),{...first,client_id:expired,paired:false,expires:new Date(Date.now()-1000).toISOString()});
 writeJSON(file(legacy),{...first,client_id:legacy,client_id_issued_at:Math.floor(Date.now()/1000)-31*86400});
 assert.equal(clientsStore.getClient(expired),undefined);assert.equal(clientsStore.getClient(legacy),undefined);
 // Fill to capacity with unpaired registrations: the next one evicts the oldest unpaired, not the paired one.
 const flood=[];for(let i=0;i<127;i++)flood.push(clientsStore.registerClient(meta).client_id);
 assert.equal(fs.existsSync(file(expired)),false);assert.equal(fs.existsSync(file(legacy)),false);
 assert.equal(fs.readdirSync(dir).length,128);
 const oldest=flood[0];writeJSON(file(oldest),{...readJSON(file(oldest)),expires:new Date(Date.now()+60000).toISOString()});
 const next=clientsStore.registerClient(meta);
 assert.ok(clientsStore.getClient(next.client_id));assert.equal(fs.existsSync(file(oldest)),false);
 assert.ok(clientsStore.getClient(first.client_id),'paired client must survive a registration flood');
 assert.equal(fs.readdirSync(dir).length,128);
 // Only when every record is a live paired client does registration refuse.
 for(const n of fs.readdirSync(dir))clientsStore.markPaired(n.replace(/\.json$/,''));
 assert.throws(()=>clientsStore.registerClient(meta),/capacity/);
});

test('signed catalog with a foreign-platform entry still lists and installs compatible entries',async t=>{
 const dir=home(t);
 const {catalogManage}=await import('../src/framework/catalog.mjs');
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const key=path.join(dir,'key.pem'),catalog=path.join(dir,'catalog.json'),sig=path.join(dir,'catalog.sig');
 fs.writeFileSync(key,publicKey.export({format:'pem',type:'spki'}));
 const foreign=['linux','darwin','win32'].find(p=>p!==process.platform);
 const entry=(name,platforms)=>({manifest:{name,type:'skill',version:'1.0.0',apiVersion:1,description:'Signed community instruction',platforms,permissions:{filesystem:'none',shell:false,network:false,desktop:false}},skill:'# '+name});
 const content=JSON.stringify({apiVersion:1,expires:new Date(Date.now()+3600000).toISOString(),extensions:[entry('host-skill',[process.platform]),entry('foreign-skill',[foreign])]});
 fs.writeFileSync(catalog,content);fs.writeFileSync(sig,sign(null,Buffer.from(content),privateKey).toString('base64'));
 const opts={catalog,signature:sig,key};
 assert.deepEqual((await catalogManage('list',null,opts)).map(e=>[e.name,e.compatible]),[['host-skill',true],['foreign-skill',false]]);
 assert.deepEqual(await catalogManage('install','host-skill',opts),{installed:'host-skill',enabled:false});
 await assert.rejects(catalogManage('install','foreign-skill',opts),/does not support this platform/);
 // Structural validation still applies to every entry.
 const bad=JSON.stringify({apiVersion:1,expires:new Date(Date.now()+3600000).toISOString(),extensions:[entry('host-skill',[process.platform]),entry('bogus-skill',['plan9'])]});
 fs.writeFileSync(catalog,bad);fs.writeFileSync(sig,sign(null,Buffer.from(bad),privateKey).toString('base64'));
 await assert.rejects(catalogManage('list',null,opts),/Invalid extension platforms/);
});

test('run_command with a missing cwd reports the cwd, not a missing shell',async()=>{
 if(process.platform==='win32')return;
 const {call,runtimeFor,tempDir,textOf}=await import('./helpers.mjs');
 const root=tempDir();const shellOn=await runtimeFor(root,{DC2_ENABLE_SHELL:'1'});
 const r=await call(shellOn,'run_command',{command:'echo hi',cwd:path.join(root,'scratch','missing')});
 assert.equal(r.isError,true);
 assert.match(textOf(r),/^\[CWD_NOT_FOUND\]/);
 assert.doesNotMatch(textOf(r),/SPAWN_FAILED|\/bin\/sh/);
 fs.writeFileSync(path.join(root,'file'),'x');
 assert.match(textOf(await call(shellOn,'run_command',{command:'echo hi',cwd:path.join(root,'file')})),/^\[CWD_NOT_FOUND\]/);
 assert.equal((await call(shellOn,'run_command',{command:'echo hi',cwd:root})).isError,undefined);
});
