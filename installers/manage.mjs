import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const win=process.platform==='win32';
const prefix=path.resolve(process.env.DC2_INSTALL_PREFIX||(win?path.join(process.env.LOCALAPPDATA||os.homedir(),'DC2Framework'):path.join(os.homedir(),'.local/share/dc2-framework')));
const bin=path.resolve(process.env.DC2_BIN_DIR||(win?path.join(prefix,'bin'):path.join(os.homedir(),'.local/bin')));
const launcher=path.join(bin,win?'dc2.cmd':'dc2'),releases=path.join(prefix,'releases'),previous=path.join(prefix,'previous.json');
const action=process.argv[2]||'install';
const exists=p=>{try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
function inside(base,p){const r=path.relative(base,p);return r&&!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r);}
function validateRelease(p){
 const real=fs.realpathSync(p),root=path.dirname(path.dirname(real)),realPrefix=fs.realpathSync(prefix);
 if(!inside(realPrefix,real)||path.basename(real)!=='cli.mjs'||path.basename(path.dirname(real))!=='src'||!path.basename(root).startsWith('release-')||JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).name!=='dc2-framework')throw Error('Existing launcher is not owned by this framework prefix');
 if(!(path.dirname(root)===realPrefix||path.dirname(root)===path.join(realPrefix,'releases')))throw Error('Unexpected release directory');
 return real;
}
function current(){
 if(!exists(launcher))return null;
 const st=fs.lstatSync(launcher);
 if(!win){if(!st.isSymbolicLink())throw Error('Refusing unrelated launcher');return validateRelease(launcher);}
 if(!st.isFile()||st.isSymbolicLink())throw Error('Refusing unrelated launcher');
 const text=fs.readFileSync(launcher,'utf8'),m=/^@echo off\r?\nnode "([^"\r\n]+)" %\*\r?\n$/i.exec(text);
 if(!m)throw Error('Refusing unrelated Windows launcher');
 return validateRelease(m[1]);
}
function publish(entry,replace){
 if(win&&/[%\r\n"]/.test(entry))throw Error('Unsupported launcher path');
 const temp=launcher+'.'+randomUUID()+'.tmp';
 const create=p=>win?fs.writeFileSync(p,'@echo off\r\nnode "'+entry+'" %*\r\n',{flag:'wx'}):fs.symlinkSync(entry,p);
 if(!replace){create(launcher);return;}
 try{create(temp);fs.renameSync(temp,launcher);}finally{if(exists(temp))fs.unlinkSync(temp);}
}
function remember(record){
 const tmp=previous+'.'+randomUUID()+'.tmp';
 try{fs.writeFileSync(tmp,JSON.stringify(record),{flag:'wx',mode:0o600});fs.renameSync(tmp,previous);}finally{if(exists(tmp))fs.unlinkSync(tmp);}
}
function previousFor(active){
 if(!exists(previous))return null;
 const j=JSON.parse(fs.readFileSync(previous,'utf8'));
 if(j.entry)return validateRelease(j.entry);
 if(j.active===active)return j.previous?validateRelease(j.previous):null;
 if(j.previous===active)return j.fallback?validateRelease(j.fallback):null;
 throw Error('Installation journal does not match active release; inspect retained releases');
}
function switchRelease(old,next){
 const fallback=previousFor(old);
 // Record both possible outcomes before the atomic launcher replacement.
 remember({active:next,previous:old,fallback});
 publish(next,true);
}
function run(cmd,args,cwd,env=process.env){
 // npm's CLI is a .cmd shim on Windows; use the system shell only for fixed arguments.
 const r=spawnSync(cmd,args,{cwd,env,stdio:'inherit',shell:win&&cmd==='npm.cmd'});
 if(r.error||r.status!==0)throw Error('Command failed: '+cmd);
}
function main(){
 if(Number(process.versions.node.split('.')[0])<22)throw Error('Node.js 22+ required');
 if(!['install','--upgrade','--rollback'].includes(action)||process.argv.length>3)throw Error('Usage: installer [--upgrade|--rollback]');
 fs.mkdirSync(releases,{recursive:true,mode:0o700});fs.mkdirSync(bin,{recursive:true,mode:0o700});
 const lock=path.join(prefix,'.install-lock');fs.mkdirSync(lock,{mode:0o700});
 let stage;
 try{
  const old=current();
  if(action==='install'&&old)throw Error('Already installed; use --upgrade or a different DC2_BIN_DIR');
  if(action!=='install'&&!old)throw Error('No existing framework installation');
  if(action==='--rollback'){
   const prior=previousFor(old);
   if(!prior)throw Error('No previous release available');
   if(prior===old)throw Error('Previous release is already active');
   switchRelease(old,prior);console.log('Rolled back: '+prior);return;
  }
  stage=fs.mkdtempSync(path.join(releases,'.stage-'));
  for(const f of ['package.json','package-lock.json','LICENSE','README.md','src'])fs.cpSync(path.join(source,f),path.join(stage,f),{recursive:true});
  run(win?'npm.cmd':'npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],stage);
  run(process.execPath,[path.join(stage,'src','cli.mjs'),'doctor'],stage,{...process.env,DC2_HOME:path.join(stage,'.doctor-state')});
  fs.rmSync(path.join(stage,'.doctor-state'),{recursive:true,force:true});
  fs.chmodSync(path.join(stage,'src','cli.mjs'),0o700);
  const release=path.join(releases,'release-'+randomUUID());fs.renameSync(stage,release);stage=undefined;
  const entry=validateRelease(path.join(release,'src','cli.mjs'));
  if(current()!==old)throw Error('Launcher changed during installation');
  if(old)switchRelease(old,entry);else publish(entry,false);console.log('Installed: '+launcher);
 }finally{if(stage)fs.rmSync(stage,{recursive:true,force:true});fs.rmdirSync(lock);}
}
try{main();}catch(e){console.error('dc2 installer: '+e.message);process.exitCode=1;}
