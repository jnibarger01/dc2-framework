import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
export const home = () => path.resolve(process.env.DC2_HOME || path.join(os.homedir(), '.dc2-framework'));
export const digest = s => createHash('sha256').update(s).digest('hex');
export const nameOK = s => typeof s==='string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s) && s.length>=2 && s.length<=41 && !['core','dc2','mcp','system','desktop-commander','desktop-commander-v2','con','prn','aux','nul',...Array.from({length:9},(_,i)=>'com'+(i+1)),...Array.from({length:9},(_,i)=>'lpt'+(i+1))].includes(s);
export function assertName(s){if(!nameOK(s))throw Error('Invalid or reserved extension name'); return s;}
export function privateDir(p){fs.mkdirSync(p,{recursive:true,mode:0o700}); const st=fs.lstatSync(p); if(!st.isDirectory()||st.isSymbolicLink()||(process.platform!=='win32'&&(st.uid!==process.getuid()||(st.mode&0o077))))throw Error('State directory must be private and owned by the current user: '+p); return p;}
export function readJSON(p, fallback, {privateFile=true}={}){try{const st=fs.lstatSync(p); if(!st.isFile()||st.isSymbolicLink()||st.size>2*1024*1024||(privateFile&&process.platform!=='win32'&&(st.uid!==process.getuid()||(st.mode&0o077))))throw Error('Invalid state file'); return JSON.parse(fs.readFileSync(p,'utf8'));}catch(e){if(e.code==='ENOENT'&&fallback!==undefined)return fallback;throw e;}}
export function writeJSON(p,data){const tmp=p+'.'+randomBytes(8).toString('hex')+'.tmp'; try{fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(tmp,p);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
export const defaultConfig=()=>({version:1,roots:[],shell:false});
export function state(){const h=privateDir(home());return {h,config:path.join(h,'config.json'),extensions:privateDir(path.join(h,'extensions')),grants:privateDir(path.join(h,'grants')),audit:path.join(h,'audit.jsonl')};}
export function config(s=state()){const c=readJSON(s.config,defaultConfig());if(c.version!==1||!Array.isArray(c.roots)||!c.roots.every(r=>typeof r==='string'&&path.isAbsolute(r)&&!r.includes(path.delimiter))||typeof c.shell!=='boolean')throw Error('Invalid framework configuration');return c;}
export function runtimeEnv(){const s=state(), c=config(s);return {...process.env,DC2_MODE:'restricted',DC2_ALLOWED_ROOTS:c.roots.join(path.delimiter),DC2_ENABLE_SHELL:c.shell?'1':'0',DC2_UNPROTECT:'',DC2_AUDIT_LOG:s.audit,DC2_PLUGIN_DIR:path.join(s.h,'legacy-disabled'),DC2_FRAMEWORK_STATE:s.h};}
export function createGrant(tools,ttl=24){if(!Array.isArray(tools)||!tools.length||tools.some(t=>!SAFE_REMOTE.has(t)))throw Error('Select one or more supported remote tools');if(!Number.isInteger(ttl)||ttl<1||ttl>168)throw Error('Grant lifetime must be 1–168 hours');const s=state(),id=randomBytes(12).toString('hex'),token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+ttl*3600000).toISOString();writeJSON(path.join(s.grants,id+'.json'),{id,hash:digest(token),tools:[...new Set(tools)],roots:config(s).roots,expires});return {id,token,tools,roots:config(s).roots,expires};}
export const SAFE_REMOTE=new Set(['read_file','read_multiple_files','list_directory','get_file_info','search_files','write_file','edit_block','create_directory','move_file','list_skills','read_skill']);
export function grants(s=state()){return fs.readdirSync(s.grants).filter(n=>/^[a-f0-9]{24}\.json$/.test(n)).map(n=>readJSON(path.join(s.grants,n)));}
export function authenticate(token){if(typeof token!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(token))return null;const h=Buffer.from(digest(token),'hex');return grants().find(g=>typeof g.hash==='string'&&/^[a-f0-9]{64}$/.test(g.hash)&&Array.isArray(g.roots)&&Array.isArray(g.tools)&&Date.parse(g.expires)>Date.now()&&timingSafeEqual(h,Buffer.from(g.hash,'hex')))||null;}
export function revoke(id){if(!/^[a-f0-9]{24}$/.test(id||''))throw Error('Invalid grant ID');fs.unlinkSync(path.join(state().grants,id+'.json'));}

export function grantRoots(grant, currentRoots){return currentRoots.filter(r=>grant.roots.includes(r));}
