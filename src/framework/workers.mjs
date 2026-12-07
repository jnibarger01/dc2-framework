import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {state,config,privateDir,assertName,readJSON,writeJSON} from './state.mjs';
import {runWorker,sandboxAvailable} from './sandbox.mjs';
const dir=()=>privateDir(path.join(state().h,'workers'));
const file=name=>path.join(dir(),assertName(name)+'.json');
function read(name){const e=readJSON(file(name));if(e.name!==name||typeof e.enabled!=='boolean'||typeof e.source!=='string'||Buffer.byteLength(e.source)>256*1024)throw Error('Invalid worker record');return e;}
export function workerList(){return fs.readdirSync(dir()).filter(n=>n.endsWith('.json')).sort().map(n=>{const {source,...e}=read(n.slice(0,-5));return e;});}
export async function workerManage(action,name,source,input){
 if(action==='list')return workerList();
 if(action==='install'){
  const dest=file(name),st=fs.lstatSync(source);
  if(!st.isFile()||st.isSymbolicLink()||st.size>256*1024)throw Error('Worker must be a local regular JavaScript file <=256 KiB');
  if(workerList().length>=32)throw Error('Worker capacity reached');
  const e={name,enabled:false,source:fs.readFileSync(source,'utf8')};
  fs.writeFileSync(dest,JSON.stringify(e),{mode:0o600,flag:'wx'});return {name,enabled:false};
 }
 const e=read(name);
 if(action==='show')return e;
 if(action==='remove'){fs.unlinkSync(file(name));return {removed:name};}
 if(action==='enable'||action==='disable'){if(action==='enable'&&!sandboxAvailable())throw Error('Worker sandbox unavailable');e.enabled=action==='enable';writeJSON(file(name),e);return {name,enabled:e.enabled};}
 if(action==='run'){if(!e.enabled)throw Error('Worker disabled');return executeWorker(e,input);}
 throw Error('Unknown worker action');
}
async function executeWorker(e,input){
 if(!sandboxAvailable())throw Error('Worker sandbox unavailable');
 const tmp=path.join(dir(),'.run-'+randomUUID()+'.mjs');
 try{fs.writeFileSync(tmp,e.source,{flag:'wx',mode:0o600});return await runWorker(tmp,input);}
 finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function registerWorkers(registry){
 for(const {name,enabled} of workerList()){
  if(!enabled)continue;
  registry.register({name:name.replaceAll('-','_')+'__worker',description:'Execute an owner-approved isolated JavaScript worker with JSON input and output.',risk:'exec',schema:z.object({input:z.unknown()}).strict(),handler:async({input})=>{
   if(!config().workers)throw Error('Workers disabled by owner');const current=read(name);if(!current.enabled)throw Error('Worker disabled');return executeWorker(current,input);
  }},'plugin:'+name);
 }
}
