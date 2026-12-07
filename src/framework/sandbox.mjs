import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
const BWRAP='/usr/bin/bwrap';
const ENV={PATH:'/usr/bin:/bin',HOME:'/tmp',LANG:'C.UTF-8'};
const MAX_OUTPUT=128*1024;
let active=0;
function base(){
 if(process.platform!=='linux'||!fs.existsSync(BWRAP))throw Error('Linux Bubblewrap sandbox unavailable; no unsandboxed fallback');
 const a=['--unshare-all','--unshare-user','--unshare-net','--unshare-pid','--disable-userns','--die-with-parent','--new-session','--cap-drop','ALL','--ro-bind','/usr','/usr'];
 for(const p of ['/bin','/sbin','/lib','/lib64']){
  if(!fs.existsSync(p))continue;
  const st=fs.lstatSync(p);
  if(st.isSymbolicLink())a.push('--symlink',fs.readlinkSync(p),p);
  else a.push('--ro-bind',p,p);
 }
 a.push('--proc','/proc','--dev','/dev','--tmpfs','/tmp','--clearenv');
 for(const [k,v] of Object.entries(ENV))a.push('--setenv',k,v);
 return a;
}
export function sandboxAvailable(){
 try{return spawnSync(BWRAP,[...base(),'--','/usr/bin/true'],{env:ENV,timeout:3000,stdio:'ignore'}).status===0;}catch{return false;}
}
function execute(args,{input='',timeout=30000,signal}={}){
 if(!Number.isInteger(timeout)||timeout<1||timeout>600000)throw Error('Invalid sandbox timeout');
 if(signal?.aborted)throw Error('Sandbox request cancelled');
 const argv=[...base(),...args];
 if(active>=4)throw Error('Sandbox concurrency limit reached');
 active++;
 return new Promise((resolve,reject)=>{
  let child;try{child=spawn(BWRAP,argv,{env:ENV,stdio:['pipe','pipe','pipe']});}catch(e){active--;reject(e);return;}
  let timedOut=false,cancelled=false,truncated=false,done=false;const buffers={stdout:[],stderr:[]},sizes={stdout:0,stderr:0};
  const kill=()=>child.kill('SIGKILL');
  const cancel=()=>{cancelled=true;kill();};
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)cancel();
  const timer=setTimeout(()=>{timedOut=true;kill();},timeout);
  const cleanup=()=>{active--;clearTimeout(timer);signal?.removeEventListener('abort',cancel);};
  for(const k of ['stdout','stderr'])child[k].on('data',b=>{
   const n=Math.max(0,MAX_OUTPUT-sizes[k]);if(b.length>n){truncated=true;kill();}
   if(n){buffers[k].push(b.subarray(0,n));sizes[k]+=Math.min(n,b.length);}
  });
  child.stdin.on('error',()=>{});child.stdin.end(input);
  child.once('error',e=>{if(!done){done=true;cleanup();reject(e);}});
  child.once('close',(exitCode,signal)=>{if(!done){done=true;cleanup();resolve({exitCode,signal,timedOut,cancelled,truncated,stdout:Buffer.concat(buffers.stdout).toString(),stderr:Buffer.concat(buffers.stderr).toString()});}});
 });
}
export async function runSandbox({command,workspace,timeout,signal}){
 if(typeof command!=='string'||!command.length||command.length>10000)throw Error('Invalid sandbox command');
 const root=fs.realpathSync(workspace);
 if(!fs.statSync(root).isDirectory()||root===path.parse(root).root)throw Error('Invalid sandbox workspace');
 return execute(['--bind',root,'/workspace','--chdir','/workspace','--','/bin/sh','-c',command],{timeout,signal});
}
export async function runWorker(script,input,{timeout=30000,signal}={}){
 const p=fs.realpathSync(script);
 if(!fs.statSync(p).isFile()||fs.statSync(p).size>256*1024)throw Error('Invalid worker');
 const data=JSON.stringify(input??null);if(Buffer.byteLength(data)>64*1024)throw Error('Worker input too large');
 const r=await execute(['--ro-bind',p,'/worker.mjs','--ro-bind',fs.realpathSync(process.execPath),'/dc2-node','--chdir','/tmp','--','/dc2-node','/worker.mjs'],{input:data,timeout,signal});
 if(r.exitCode!==0||r.timedOut||r.cancelled||r.truncated)throw Error('Isolated worker failed: '+(r.timedOut?'timeout':r.cancelled?'cancelled':'nonzero exit or output limit'));
 return JSON.parse(r.stdout);
}
