import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {state, writeJSON, createGrant, revoke} from '../src/framework/state.mjs';
import {serveHttp} from '../src/framework/http.mjs';

test('HTTP MCP authenticates requests, filters discovery and calls, and honors revocation',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dc2-http-')); const previous=process.env.DC2_HOME;process.env.DC2_HOME=path.join(dir,'state');
 t.after(()=>{if(previous===undefined)delete process.env.DC2_HOME;else process.env.DC2_HOME=previous;fs.rmSync(dir,{recursive:true,force:true});});
 const workspace=path.join(dir,'workspace');fs.mkdirSync(workspace);const file=path.join(workspace,'hello.txt');fs.writeFileSync(file,'framework canary');writeJSON(state().config,{version:1,roots:[workspace],shell:false});
 const grant=createGrant(['read_file']);const server=await serveHttp(0);t.after(()=>new Promise(resolve=>server.close(resolve)));const url=`http://127.0.0.1:${server.address().port}/mcp`;
 async function post(method,params={},token=grant.token,extra={}){return fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-03-26',...(token?{Authorization:'Bearer '+token}:{}),...extra},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});}
 assert.equal((await post('tools/list',{},'')).status,401);assert.equal((await post('tools/list',{},grant.token,{Origin:'https://untrusted.invalid'})).status,403);
 const init=await post('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'1'}});assert.equal(init.status,200);assert.ok((await init.json()).result);
 const list=await post('tools/list');assert.equal(list.status,200);assert.deepEqual((await list.json()).result.tools.map(x=>x.name),['read_file']);
 const read=await post('tools/call',{name:'read_file',arguments:{path:file}});assert.match((await read.json()).result.content[0].text,/framework canary/);
 const blocked=await post('tools/call',{name:'run_command',arguments:{command:'echo nope'}});assert.equal((await blocked.json()).result.isError,true);
 revoke(grant.id);assert.equal((await post('tools/list')).status,401);
});
