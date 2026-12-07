import http from 'node:http';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildRuntime } from '../index.mjs';
import { createServer } from '../core/server.mjs';
import { authenticate, runtimeEnv, SAFE_REMOTE, grantRoots, config } from './state.mjs';
const MAX_BODY=256*1024;
export async function serveHttp(port=8765,{oauth=false,issuer,redirects=[]}={}){
 if(!Number.isInteger(port)||(port!==0&&port<1024)||port>65535)throw Error('Port must be 1024–65535');
 // Loopback only. Public TLS and client identity must be provided by an owner-managed reverse proxy.
 // Stateless per-request MCP: permission and revocation are evaluated again for every request.
 let active=0, auth, ready=false;
 const matchesGrant=g=>g&&(auth?g.resource===auth.resource:!g.resource);
 const listener=http.createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
  const reject=(code,msg)=>{if(!res.headersSent)res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32000,message:msg}}));};
  if(!ready)return reject(503,'Server initializing');
  if(!['localhost:'+listener.address().port,'127.0.0.1:'+listener.address().port].includes(req.headers.host))return reject(403,'Untrusted host');
  if(auth&&req.url!=='/mcp')return auth.app(req,res);
  if(req.headers.origin)return reject(403,'Untrusted origin');
  if(req.url!=='/mcp')return reject(404,'Not found');
  if(req.method!=='POST'){res.setHeader('Allow','POST');return reject(405,'Stateless transport supports POST only');}
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return reject(415,'Expected JSON');
  let grant;try{grant=authenticate((/^Bearer ([-_A-Za-z0-9]{43})$/.exec(req.headers.authorization||'')||[])[1]);}catch{return reject(503,'Authorization unavailable');}
  if(!matchesGrant(grant)){res.setHeader('WWW-Authenticate',auth?'Bearer resource_metadata="'+new URL('/.well-known/oauth-protected-resource/mcp',auth.resource).href+'"':'Bearer');return reject(401,'Invalid or expired credential');}
  if(active>=8)return reject(429,'Busy');active++;
  let server,transport;
  try{
   let bytes=0;const chunks=[];for await(const part of req){bytes+=part.length;if(bytes>MAX_BODY){reject(413,'Request too large');return;}chunks.push(part);}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(Array.isArray(body)||!body||typeof body!=='object')return reject(400,'Expected single JSON-RPC message');
   const current=authenticate((/^Bearer ([-_A-Za-z0-9]{43})$/.exec(req.headers.authorization||'')||[])[1]);if(!matchesGrant(current)||current.id!==grant.id)return reject(401,'Grant revoked');
   const runtime=await buildRuntime({...runtimeEnv(),DC2_ENABLE_SHELL:'0',DC2_ENABLE_DRAFTS:'0',DC2_ENABLE_SANDBOX:'0',DC2_ENABLE_WORKERS:'0',DC2_ALLOWED_ROOTS:grantRoots(current,config().roots).join(path.delimiter)});
   // No meta tools that enumerate ungranted tools or expose audit/config. Discovery uses MCP tools/list.
   const allowed=name=>SAFE_REMOTE.has(name)&&current.tools.includes(name);
   runtime.ctx.actor = `remote:${current.id}`;
   server=createServer(runtime,{allow:allowed,validateArgs:(name,args)=>name!=='search_files'||args?.literalSearch===true});transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
   await server.connect(transport);await transport.handleRequest(req,res,body);
  }catch{reject(400,'Request failed');}finally{active--;if(transport)await transport.close().catch(()=>{});if(server)await server.close().catch(()=>{});}
 });await new Promise((resolve,reject)=>{listener.once('error',reject);listener.listen(port,'127.0.0.1',resolve);});
 if(oauth){try{const {oauthApp}=await import('./oauth.mjs');auth=oauthApp(issuer??'http://127.0.0.1:'+listener.address().port,redirects);}catch(e){await new Promise(r=>listener.close(r));throw e;}}
 ready=true;
 console.error(`DC2 MCP: http://127.0.0.1:${listener.address().port}/mcp (owner-managed TLS proxy required for remote access)`);return listener;
}
