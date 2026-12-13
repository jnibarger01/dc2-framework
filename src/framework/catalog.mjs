import fs from 'node:fs';
import {createPublicKey,verify} from 'node:crypto';
import {validateManifest,installEntry} from './extensions.mjs';
const MAX=512*1024;
function read(file,limit=MAX){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>limit)throw Error('Invalid catalog input file');return fs.readFileSync(file);}
async function download(url,limit=MAX){
 const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.hash)throw Error('Catalog requires HTTPS without embedded credentials');
 const r=await fetch(u,{redirect:'error',signal:AbortSignal.timeout(10000)});if(!r.ok||!r.body)throw Error('Catalog fetch failed');
 let size=0;const chunks=[];for await(const c of r.body){size+=c.length;if(size>limit){await r.body.cancel().catch(()=>{});throw Error('Catalog exceeds size limit');}chunks.push(Buffer.from(c));}return Buffer.concat(chunks);
}
export async function catalogManage(action,name,{catalog,signature,key,url}){
 if(!key)throw Error('Explicit trusted Ed25519 public key required');
 const pub=createPublicKey(read(key,8192));if(pub.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519 public key');
 let data,sig;
 if(url){if(catalog||signature)throw Error('Choose local or HTTPS catalog');const u=new URL(url);if(u.search)throw Error('Catalog URL must not have a query');const detached=new URL(u);detached.pathname+='.sig';[data,sig]=await Promise.all([download(u),download(detached,1024)]);}
 else{if(!catalog||!signature)throw Error('Catalog and signature required');data=read(catalog);sig=read(signature,1024);}
 const encoded=sig.toString('utf8').trim();
 if(!/^[A-Za-z0-9+/]{86}==$/.test(encoded)||!verify(null,data,pub,Buffer.from(encoded,'base64')))throw Error('Catalog signature invalid');
 const c=JSON.parse(data.toString('utf8'));
 if(c.apiVersion!==1||!Number.isFinite(Date.parse(c.expires))||Date.parse(c.expires)<=Date.now()||!Array.isArray(c.extensions)||c.extensions.length>128)throw Error('Catalog invalid or expired');
 // Structure is checked for every entry; host compatibility only for the entry being installed
 // (installEntry runs the full check), so one foreign-platform entry cannot poison the catalog.
 const names=new Set();for(const e of c.extensions){validateManifest(e.manifest,e.skill??null,{checkPlatform:false});if(names.has(e.manifest.name))throw Error('Duplicate catalog name');names.add(e.manifest.name);}
 if(action==='list'||action==='verify')return c.extensions.map(e=>({name:e.manifest.name,type:e.manifest.type,version:e.manifest.version,description:e.manifest.description,compatible:e.manifest.platforms.includes(process.platform)}));
 if(action==='install'){const e=c.extensions.find(x=>x.manifest.name===name);if(!e)throw Error('Extension not in catalog');return {installed:installEntry(e.manifest,e.skill??null),enabled:false};}
 throw Error('Unknown registry action');
}
