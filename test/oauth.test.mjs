import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {serveHttp} from '../src/framework/http.mjs';
import {state,writeJSON,readJSON,revoke} from '../src/framework/state.mjs';
test('OAuth discovery, owner pairing, PKCE, one-time codes and resource-scoped MCP grants',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dc2-oauth-')),prev=process.env.DC2_HOME;process.env.DC2_HOME=path.join(dir,'state');
 t.after(()=>{if(prev===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=prev;fs.rmSync(dir,{recursive:true,force:true});});
 const work=path.join(dir,'workspace');fs.mkdirSync(work);writeJSON(state().config,{version:1,roots:[work],shell:false});
 const redirect='http://127.0.0.1:19999/callback';
 const server=await serveHttp(0,{oauth:true,redirects:[redirect]});t.after(()=>new Promise(r=>server.close(r)));
 const origin='http://127.0.0.1:'+server.address().port,resource=origin+'/mcp';
 const metadata=await (await fetch(origin+'/.well-known/oauth-protected-resource/mcp')).json();assert.equal(metadata.resource,resource);
 const reg=async redirect_uri=>fetch(origin+'/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect_uri],token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code'],client_name:'Fixture client'})});
 assert.notEqual((await reg('https://not-allowed.invalid/cb')).status,201);
 const response=await reg(redirect);assert.equal(response.status,201);const client=await response.json();
 const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url');
 const q=new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource,state:'client-state'});
 const auth=await fetch(origin+'/authorize?'+q,{redirect:'manual'});assert.equal(auth.status,200);
 const {pairManage}=await import('../src/framework/oauth.mjs');const pending=pairManage('list')[0];assert.equal(pending.status,'pending');
 const finish=()=>fetch(origin+'/pair/finish',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:origin},body:new URLSearchParams({id:pending.id}),redirect:'manual'});
 assert.equal((await finish()).status,403);pairManage('approve',pending.id,['read_file']);
 const approved=await finish();assert.equal(approved.status,302);const callback=new URL(approved.headers.get('location'));assert.equal(callback.searchParams.get('state'),'client-state');
 const code=callback.searchParams.get('code');assert.ok(code);assert.notEqual((await finish()).status,302);
 const token=(v,override={})=>fetch(origin+'/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,code,code_verifier:v,redirect_uri:redirect,resource,...override})});
 assert.notEqual((await token('a'.repeat(43))).status,200);
 assert.notEqual((await token(verifier,{resource:'https://wrong.invalid/mcp'})).status,200);
 const ok=await token(verifier);assert.equal(ok.status,200);const grant=await ok.json();assert.ok(grant.access_token);
 assert.notEqual((await token(verifier)).status,200);
 const list=()=>fetch(resource,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+grant.access_token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
 assert.deepEqual((await (await list()).json()).result.tools.map(x=>x.name),['read_file']);
 const {grants}=await import('../src/framework/state.mjs');revoke(grants()[0].id);assert.equal((await list()).status,401);
});

test('pair requests never outlive the client registration; near-expiry authorize fails early and expired clients stay dead at finish',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dc2-oauth-pair-')),prev=process.env.DC2_HOME;process.env.DC2_HOME=path.join(dir,'state');
 t.after(()=>{if(prev===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=prev;fs.rmSync(dir,{recursive:true,force:true});});
 const work=path.join(dir,'workspace');fs.mkdirSync(work);writeJSON(state().config,{version:1,roots:[work],shell:false});
 const redirect='http://127.0.0.1:19999/callback';
 const server=await serveHttp(0,{oauth:true,redirects:[redirect]});t.after(()=>new Promise(r=>server.close(r)));
 const origin='http://127.0.0.1:'+server.address().port,resource=origin+'/mcp';
 const {pairManage}=await import('../src/framework/oauth.mjs');
 const clientsDir=path.join(state().h,'oauth-clients'),pairsDir=path.join(state().h,'oauth-pairs'),codesDir=path.join(state().h,'oauth-codes');
 const register=async()=>{const r=await fetch(origin+'/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code'],client_name:'Fixture client'})});assert.equal(r.status,201);return r.json();};
 const challenge=createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
 const authorize=id=>fetch(origin+'/authorize?'+new URLSearchParams({client_id:id,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource}),{redirect:'manual'});
 const finish=id=>fetch(origin+'/pair/finish',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Origin:origin},body:new URLSearchParams({id}),redirect:'manual'});
 const setClientExpiry=(id,at)=>{const f=path.join(clientsDir,id+'.json');writeJSON(f,{...readJSON(f),expires:new Date(at).toISOString()});return f;};
 // Registered 55 minutes ago: five minutes of registration life left, pair window is ten.
 // Authorize must fail early with a re-register error and create no pair to approve into a dead end.
 const stale=await register();setClientExpiry(stale.client_id,Date.now()+300000);
 const early=await authorize(stale.client_id);assert.equal(early.status,302);
 const earlyUrl=new URL(early.headers.get('location'));assert.equal(earlyUrl.searchParams.get('error'),'invalid_request');assert.match(earlyUrl.searchParams.get('error_description'),/re-register/);
 assert.deepEqual(pairManage('list'),[]);assert.equal(fs.readdirSync(pairsDir).length,0);
 // Recovery is a fresh registration: full window, owner approval, finish issues a code.
 const fresh=await register();assert.equal((await authorize(fresh.client_id)).status,200);
 const pending=pairManage('list')[0];pairManage('approve',pending.id,['read_file']);
 assert.equal((await finish(pending.id)).status,302);
 assert.equal(readJSON(path.join(clientsDir,fresh.client_id+'.json')).paired,true);
 // Inside the window the pair still works and its expiry never exceeds the client's.
 const inside=await register();const insideExpiry=Date.now()+660000;setClientExpiry(inside.client_id,insideExpiry);
 assert.equal((await authorize(inside.client_id)).status,200);
 const insidePairs=pairManage('list');assert.equal(insidePairs.length,1);
 assert.ok(Date.parse(insidePairs[0].expires)<=insideExpiry,insidePairs[0].expires);
 pairManage('reject',insidePairs[0].id);
 // Negative: an approved, unexpired pair for an expired unpaired client must not resurrect it.
 const dead=await register();const deadFile=setClientExpiry(dead.client_id,Date.now()-1000);const deadBefore=readJSON(deadFile);
 const pairId=randomUUID();
 writeJSON(path.join(pairsDir,pairId+'.json'),{id:pairId,status:'approved',client:'Fixture client',clientId:dead.client_id,redirectUri:redirect,challenge,resource,expires:new Date(Date.now()+600000).toISOString(),tools:['read_file'],roots:[work]});
 const codesBefore=fs.readdirSync(codesDir).length;
 assert.equal((await finish(pairId)).status,403);
 assert.equal(fs.existsSync(path.join(pairsDir,pairId+'.json')),true,'pair must not be consumed');
 assert.equal(fs.readdirSync(codesDir).length,codesBefore,'no code may be minted');
 assert.deepEqual(readJSON(deadFile),deadBefore,'expired client record must be untouched');
});
