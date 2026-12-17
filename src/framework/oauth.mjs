import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import express from 'express';
import {authorizationHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import {tokenHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import {clientRegistrationHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import {revocationHandler} from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import {createOAuthMetadata,mcpAuthMetadataRouter} from '@modelcontextprotocol/sdk/server/auth/router.js';
import {InvalidGrantError,InvalidClientMetadataError,InvalidRequestError,InvalidScopeError,InvalidTokenError,UnsupportedGrantTypeError} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import {state,privateDir,readJSON,writeJSON,config,digest,createGrant,authenticate,revoke,SAFE_REMOTE} from './state.mjs';
const rand=()=>randomBytes(32).toString('base64url');
const dir=type=>privateDir(path.join(state().h,'oauth-'+type));
const idOK=id=>typeof id==='string'&&/^[0-9a-f-]{36}$/.test(id);
function records(type){const d=dir(type);return fs.readdirSync(d).filter(n=>n.endsWith('.json')).map(n=>({file:path.join(d,n),value:readJSON(path.join(d,n))}));}
function fresh(e){return Date.parse(e.expires)>Date.now();}
function bounded(type,limit){for(const {file,value} of records(type))if(value.expires&&!fresh(value))fs.unlinkSync(file);if(records(type).length>=limit)throw Error('OAuth storage capacity reached');}
// Dynamic registration is unauthenticated, so client records need a lifecycle or 128 calls lock the
// endpoint for good. Unpaired registrations live one hour; a client that completes owner pairing is
// kept 30 days from its last successful pairing. At capacity the oldest unpaired registration is
// evicted, so a registration flood cannot displace paired clients or block new ones indefinitely.
const CLIENT_LIMIT=128,UNPAIRED_TTL=3600000,PAIRED_TTL=30*86400000,PAIR_TTL=600000;
// Records written by 0.3.0-alpha.1 carry no expiry or paired flag: they age out 30 days after issue
// and are evictable at capacity (a client that loses its record re-registers).
const clientExpiry=v=>v.expires?Date.parse(v.expires):(Number(v.client_id_issued_at)||0)*1000+PAIRED_TTL;
const clientFresh=v=>clientExpiry(v)>Date.now();
const publicClient=({expires,paired,...c})=>c;
function admitClient(){
 let live=[];for(const r of records('clients'))if(clientFresh(r.value))live.push(r);else fs.unlinkSync(r.file);
 if(live.length<CLIENT_LIMIT)return;
 const unpaired=live.filter(r=>!r.value.paired).sort((a,b)=>clientExpiry(a.value)-clientExpiry(b.value));
 if(!unpaired.length)throw Error('OAuth storage capacity reached');
 fs.unlinkSync(unpaired[0].file);
}
function pairPath(id){if(!idOK(id))throw Error('Invalid pair ID');return path.join(dir('pairs'),id+'.json');}
export function pairManage(action,id,tools=[]){
 if(action==='list')return records('pairs').filter(x=>fresh(x.value)).map(({value})=>({id:value.id,client:value.client,redirectUri:value.redirectUri,status:value.status,expires:value.expires,resource:value.resource}));
 const file=pairPath(id),e=readJSON(file);
 if(action==='show')return {id:e.id,client:e.client,redirectUri:e.redirectUri,resource:e.resource,status:e.status,expires:e.expires,tools:e.tools,roots:e.roots};
 if(action==='reject'){fs.unlinkSync(file);return {rejected:id};}
 if(action!=='approve'||!fresh(e)||e.status!=='pending')throw Error('Pair request not pending or expired');
 if(!tools.length||tools.some(t=>!SAFE_REMOTE.has(t)))throw Error('Explicit supported remote tools required');
 e.status='approved';e.tools=[...new Set(tools)];e.roots=config().roots;writeJSON(file,e);return {approved:id,tools:e.tools,roots:e.roots};
}
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function oauthApp(issuer,redirects){
 const base=new URL(issuer),resource=new URL('/mcp',base);
 if(base.pathname!=='/'||base.search||base.hash||base.username||base.password||!(base.protocol==='https:'||(base.protocol==='http:'&&['127.0.0.1','localhost'].includes(base.hostname))))throw Error('OAuth issuer must be an HTTPS origin or loopback HTTP origin');
 const allowed=new Set(redirects.map(s=>{const u=new URL(s);if(u.hash||u.username||u.password||!(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))throw Error('Invalid redirect allowlist');return s;}));
 if(!allowed.size)throw Error('OAuth requires an explicit redirect allowlist');
 const clientsStore={
  getClient(id){if(!idOK(id))return undefined;const e=readJSON(path.join(dir('clients'),id+'.json'),null);return e&&clientFresh(e)&&e.redirect_uris.every(u=>allowed.has(u))?publicClient(e):undefined;},
  registerClient(c){
   if(c.token_endpoint_auth_method!=='none'||!c.redirect_uris.length||c.redirect_uris.some(x=>!allowed.has(x))||c.grant_types?.some(g=>g!=='authorization_code')||c.response_types?.some(x=>x!=='code'))throw new InvalidClientMetadataError('Only allowlisted public PKCE authorization-code clients are supported');
   admitClient();
   const client={client_id:randomUUID(),client_id_issued_at:Math.floor(Date.now()/1000),client_name:String(c.client_name??'Unnamed client').slice(0,120),redirect_uris:c.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code']};
   writeJSON(path.join(dir('clients'),client.client_id+'.json'),{...client,paired:false,expires:new Date(Date.now()+UNPAIRED_TTL).toISOString()});return client;
  },
  markPaired(id){
   if(!idOK(id))return;
   const file=path.join(dir('clients'),id+'.json'),e=readJSON(file,null);
   if(e&&clientFresh(e))writeJSON(file,{...e,paired:true,expires:new Date(Date.now()+PAIRED_TTL).toISOString()});
  }
 };
 function codeRecord(client,code){
  if(typeof code!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(code))throw new InvalidGrantError('Invalid code');
  const file=path.join(dir('codes'),digest(code)+'.json'),e=readJSON(file,null);
  if(!e||!fresh(e)||e.clientId!==client.client_id||e.resource!==resource.href)throw new InvalidGrantError('Invalid or expired code');
  return {file,e};
 }
 const provider={
  clientsStore,
  async authorize(client,p,res){
   if(!allowed.has(p.redirectUri)||!/^[-_A-Za-z0-9]{43}$/.test(p.codeChallenge)||String(p.state??'').length>1024||p.resource?.href!==resource.href)throw new InvalidRequestError('Invalid redirect, resource or PKCE challenge');
   if(p.scopes?.length)throw new InvalidScopeError('Permissions are granted by the owner, not requested scopes');
   // A pair request must never outlive the client registration: /pair/finish re-checks the client,
   // so a pair created near the registration deadline would let the owner approve into a dead end
   // (fresh pair, expired client, spurious 403). If the registration cannot cover the full approval
   // window, fail here and let the client re-register instead of extending the registration's life.
   const record=idOK(client.client_id)?readJSON(path.join(dir('clients'),client.client_id+'.json'),null):null,clientExpires=record?clientExpiry(record):0;
   if(clientExpires-Date.now()<PAIR_TTL)throw new InvalidRequestError('Client registration expires before owner approval can complete; re-register and retry authorization');
   bounded('pairs',64);const id=randomUUID(),e={id,status:'pending',client:client.client_name,clientId:client.client_id,redirectUri:p.redirectUri,challenge:p.codeChallenge,oauthState:p.state,resource:resource.href,expires:new Date(Math.min(Date.now()+PAIR_TTL,clientExpires)).toISOString()};
   writeJSON(pairPath(id),e);
   res.set({'Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
   res.type('html').send('<!doctype html><meta charset="utf-8"><title>DC2 owner approval</title><h1>Connect an MCP client</h1><p>Client: '+escape(e.client)+'</p><p>Redirect: '+escape(e.redirectUri)+'</p><p>Pair request: <code>'+id+'</code></p><p>On the computer, inspect this request with dc2 pair show ID and approve it with explicit tool grants. Then continue here.</p><form method="POST" action="/pair/finish"><input type="hidden" name="id" value="'+id+'"><button>Continue after owner approval</button></form>');
  },
  async challengeForAuthorizationCode(client,code){return codeRecord(client,code).e.challenge;},
  async exchangeAuthorizationCode(client,code,verifier,redirectUri,target){
   const {file,e}=codeRecord(client,code);
   if(redirectUri!==e.redirectUri||target?.href!==resource.href)throw new InvalidGrantError('Redirect or resource mismatch');
   // Consume before minting a token. A failed mint requires a new authorization.
   fs.unlinkSync(file);
   const g=createGrant(e.tools,1,{clientId:e.clientId,resource:e.resource,roots:e.roots.filter(r=>config().roots.includes(r))});
   return {access_token:g.token,token_type:'Bearer',expires_in:3600};
  },
  async exchangeRefreshToken(){throw new UnsupportedGrantTypeError('Refresh tokens not supported; authorize again');},
  async verifyAccessToken(token){const g=authenticate(token);if(!g||g.resource!==resource.href)throw new InvalidTokenError('Invalid token');return {token,clientId:g.clientId,scopes:[],expiresAt:Math.floor(Date.parse(g.expires)/1000),resource};},
  async revokeToken(client,request){const g=authenticate(request.token);if(g?.clientId===client.client_id&&g.resource===resource.href)revoke(g.id);}
 };
 const app=express();app.disable('x-powered-by');
 app.use((req,res,next)=>{res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});if(req.headers.origin&&req.headers.origin!==base.origin)return res.sendStatus(403);next();});
 app.use('/authorize',authorizationHandler({provider}));app.use('/token',tokenHandler({provider}));app.use('/register',clientRegistrationHandler({clientsStore}));app.use('/revoke',revocationHandler({provider}));
 const metadata=createOAuthMetadata({provider,issuerUrl:base,scopesSupported:[]});metadata.grant_types_supported=['authorization_code'];metadata.token_endpoint_auth_methods_supported=['none'];metadata.revocation_endpoint_auth_methods_supported=['none'];
 app.use(mcpAuthMetadataRouter({oauthMetadata:metadata,resourceServerUrl:resource,scopesSupported:[],resourceName:'DC2 Framework'}));
 app.post('/pair/finish',express.urlencoded({extended:false,limit:'2kb'}),(req,res)=>{
  if(req.headers.origin!==base.origin)return res.sendStatus(403);
  try{
   const file=pairPath(req.body?.id),e=readJSON(file,null);
   if(!e||e.status!=='approved'||!fresh(e)||e.resource!==resource.href||!clientsStore.getClient(e.clientId)||!allowed.has(e.redirectUri))return res.status(403).send('Owner approval required or request expired');
   bounded('codes',64);fs.unlinkSync(file);clientsStore.markPaired(e.clientId);const code=rand();writeJSON(path.join(dir('codes'),digest(code)+'.json'),{...e,expires:new Date(Date.now()+300000).toISOString()});
   const cb=new URL(e.redirectUri);cb.searchParams.set('code',code);if(e.oauthState!==undefined)cb.searchParams.set('state',e.oauthState);return res.redirect(302,cb.href);
  }catch{return res.status(403).send('Invalid pair request');}
 });
 app.use((req,res)=>res.sendStatus(404));return {app,resource:resource.href,clientsStore};
}
