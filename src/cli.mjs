#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { state, config, writeJSON, runtimeEnv, createGrant, grants, revoke } from './framework/state.mjs';
import { AuditLog } from './core/audit.mjs';
import { randomUUID } from 'node:crypto';
import { TYPES, scaffold, install, entries, manage } from './framework/extensions.mjs';
const args=process.argv.slice(2), [cmd,action,name]=args;const print=x=>console.log(JSON.stringify(x,null,2));
function values(flag){const out=[];for(let i=0;i<args.length;i++)if(args[i]===flag){if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing value for '+flag);out.push(args[++i]);}return out;}
async function main(){if(['--help','help','-h'].includes(cmd)){console.log('DC2 Framework\nsetup [--workspace PATH] [--remove-workspace PATH] [--clear-workspaces] [--enable-shell|--disable-shell]\nserve [--http] [--port PORT]\nconnect [--remote --tool NAME ... --ttl HOURS]\ndisconnect ID\nstatus | doctor | audit | dashboard\nskill|tool|plugin|workflow create|install|list|enable|disable|remove|show|validate|test [NAME/PATH]');return;}if(cmd==='--version'){console.log('0.2.0-alpha.1');return;}const s=state();const mutating=cmd==='setup'||cmd==='disconnect'||(cmd==='connect'&&args.includes('--remote'))||(TYPES.includes(cmd)&&['install','enable','disable','remove'].includes(action));
 if(mutating)new AuditLog(s.audit).record({phase:'management-intent',actor:'owner-cli',command:cmd,action:TYPES.includes(cmd)?action:undefined,callId:randomUUID()});
 if(!cmd||cmd==='serve'){const env=runtimeEnv();if(args.includes('--http')){const {serveHttp}=await import('./framework/http.mjs');const port=Number(values('--port')[0]||8765);if(port===0)throw Error('Port must be 1024–65535');await serveHttp(port);}else{const {serveStdio}=await import('./index.mjs');await serveStdio(env);}return;}
 if(cmd==='setup'){const c=config(s);if(args.includes('--clear-workspaces'))c.roots=[];for(const v of values('--remove-workspace')){const r=path.resolve(v);c.roots=c.roots.filter(root=>root!==r);}for(const v of values('--workspace')){const r=fs.realpathSync(v);if(!fs.statSync(r).isDirectory()||r.includes(path.delimiter))throw Error('Invalid workspace');if(!c.roots.includes(r))c.roots.push(r);}if(args.includes('--enable-shell')){if(process.platform==='win32')throw Error('Shell execution not supported on Windows in this release');c.shell=true;}if(args.includes('--disable-shell'))c.shell=false;writeJSON(s.config,c);print(c);return;}
 if(cmd==='status'){print({...config(s),platform:process.platform,extensions:entries().map(e=>({name:e.manifest.name,type:e.manifest.type,enabled:e.enabled})),grants:grants(s).map(({hash,...g})=>g)});return;}
 if(cmd==='doctor'){const checks={node:Number(process.versions.node.split('.')[0])>=22,state:true,config:!!config(s),platform:['linux','darwin','win32'].includes(process.platform)};try{await import('./index.mjs');await import('./framework/http.mjs');checks.mcp=true;}catch{checks.mcp=false;}print(checks);if(Object.values(checks).includes(false))process.exitCode=1;return;}
 if(cmd==='audit'){const {AuditLog}=await import('./core/audit.mjs');print(new AuditLog(s.audit).tail(50));return;}
 if(cmd==='connect'){if(args.includes('--remote'))print(createGrant(values('--tool'),Number(values('--ttl')[0]||24)));else print({mcpServers:{dc2:{command:process.execPath,args:[path.resolve(process.argv[1]),'serve'],env:{DC2_HOME:s.h}}}});return;}
 if(cmd==='disconnect'){revoke(action);print({revoked:action});return;}
 if(cmd==='dashboard'){const {dashboard}=await import('./framework/dashboard.mjs');await dashboard();return;}
 if(TYPES.includes(cmd)){if(action==='create')print({directory:scaffold(cmd,name)});else if(action==='install')print({installed:install(path.resolve(name),cmd),enabled:false});else if(action==='list')print(entries(cmd).map(e=>({name:e.manifest.name,enabled:e.enabled,version:e.manifest.version})));else print(manage(cmd,action,name));return;}throw Error('Unknown command; run dc2 --help');}
main().catch(e=>{console.error('dc2: '+e.message);process.exitCode=1;});
