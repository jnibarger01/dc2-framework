import fs from 'node:fs';
import path from 'node:path';
import {jobDir,identity} from './jobs.mjs';
import {readJSON,writeJSON,config,runtimeEnv,state} from './state.mjs';
import {runSandbox} from './sandbox.mjs';
import {authorizedWorkspace} from './sandbox-tools.mjs';
import {AuditLog} from '../core/audit.mjs';
import {buildRuntime} from '../index.mjs';
const id=process.argv[2],dir=jobDir(id),statusFile=path.join(dir,'status.json');
const initial=readJSON(statusFile),req=readJSON(path.join(dir,'request.json'));
const controller=new AbortController();
const permitted=()=>{try{return config().shell&&config().roots.includes(req.workspace)&&!fs.existsSync(path.join(dir,'cancel'));}catch{return false;}};
const start=identity(process.pid);
if(!start)throw Error('Cannot establish supervisor process identity');
writeJSON(statusFile,{...initial,status:'running',pid:process.pid,start});
const timer=setInterval(()=>{if(!permitted())controller.abort();},100);
try{
 if(!permitted()){writeJSON(statusFile,{...initial,status:'cancelled'});}
 else{
  const r=await buildRuntime(runtimeEnv());const workspace=authorizedWorkspace(req.workspace,r.ctx);
  const result=await runSandbox({...req,workspace,signal:controller.signal});
  writeJSON(statusFile,{...initial,status:result.cancelled?'cancelled':result.timedOut?'timed-out':result.exitCode===0?'completed':'failed',result});
 }
}catch(e){writeJSON(statusFile,{...initial,status:controller.signal.aborted?'cancelled':'failed',error:String(e.message).slice(0,500)});}
finally{clearInterval(timer);try{new AuditLog(state().audit).record({phase:'job-result',id,status:readJSON(statusFile).status});}catch{}}
