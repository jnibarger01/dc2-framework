import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {state,privateDir,readJSON,writeJSON,runtimeEnv} from './state.mjs';
import {sandboxAvailable} from './sandbox.mjs';
import {AuditLog} from '../core/audit.mjs';
import {authorizedWorkspace} from './sandbox-tools.mjs';
const store=()=>privateDir(path.join(state().h,'jobs'));
export function jobDir(id){if(typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))throw Error('Invalid job ID');return path.join(store(),id);}
export function identity(pid){
 try{if(!Number.isInteger(pid)||pid<1)return null;const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8');const tail=stat.slice(stat.lastIndexOf(')')+2).split(' ');return tail[0]==='Z'?null:fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()+':'+tail[19];}catch{return null;}
}
export function getJob(id){
 const dir=jobDir(id),r=readJSON(path.join(dir,'status.json'));
 if(r.status==='running'&&(!r.start||identity(r.pid)!==r.start))return {...r,status:'interrupted'};
 if(r.status==='queued'&&Date.now()-Date.parse(r.created)>10000)return {...r,status:'interrupted'};
 return r;
}
export function listJobs(){return fs.readdirSync(store()).filter(n=>/^[0-9a-f-]{36}$/.test(n)).map(id=>{const {result,...j}=getJob(id);return j;});}
export async function startJob(workspace,command,timeout=30000){
 if(!sandboxAvailable())throw Error('Job sandbox unavailable');
 if(typeof command!=='string'||!command.length||command.length>10000||!Number.isInteger(timeout)||timeout<1||timeout>600000)throw Error('Invalid job arguments');
 const {buildRuntime}=await import('../index.mjs');
 const runtime=await buildRuntime(runtimeEnv());workspace=authorizedWorkspace(workspace,runtime.ctx);
 const lock=path.join(store(),'.start-lock');fs.mkdirSync(lock,{mode:0o700});
 try{
  const jobs=listJobs();if(jobs.length>=128||jobs.filter(x=>['queued','running'].includes(x.status)).length>=8)throw Error('Job capacity reached');
  const id=randomUUID(),dir=jobDir(id),created=new Date().toISOString();new AuditLog(state().audit).record({phase:'job-intent',actor:'owner-cli',id,workspace,command,timeout});fs.mkdirSync(dir,{mode:0o700});
  writeJSON(path.join(dir,'request.json'),{workspace,command,timeout});
  writeJSON(path.join(dir,'status.json'),{id,status:'queued',created});
  const runner=fileURLToPath(new URL('./job-runner.mjs',import.meta.url));
  const child=spawn(process.execPath,[runner,id],{detached:true,stdio:'ignore',env:{PATH:'/usr/bin:/bin',DC2_HOME:state().h}});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();return {id,status:'queued'};
 }finally{fs.rmdirSync(lock);}
}
export function cancelJob(id){
 const r=getJob(id);if(!['queued','running'].includes(r.status))return r;
 fs.writeFileSync(path.join(jobDir(id),'cancel'),'cancel',{mode:0o600,flag:'a'});return {id,status:'cancelling'};
}
// 'interrupted' is terminal: getJob() only reports it when the supervisor is gone (identity
// mismatch) or never started within 10s, so the record can never progress on its own.
const TERMINAL=['completed','failed','cancelled','timed-out','interrupted'];
export function pruneJobs(){
 const jobs=listJobs();let removed=0;for(const j of jobs)if(TERMINAL.includes(j.status)){fs.rmSync(jobDir(j.id),{recursive:true,force:false});removed++;}return {removed};
}
