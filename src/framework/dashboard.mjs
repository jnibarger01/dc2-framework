import http from 'node:http';
import {randomBytes,timingSafeEqual,randomUUID} from 'node:crypto';
import {config,state,grants,revoke,writeJSON} from './state.mjs';
import {entries,manage,manageDraft} from './extensions.mjs';
import {listJobs,cancelJob} from './jobs.mjs';
import {workerList,workerManage} from './workers.mjs';
import {pairManage} from './oauth.mjs';
import {AuditLog} from '../core/audit.mjs';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const token=()=>randomBytes(32).toString('base64url');
function same(a,b){return typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));}
export async function dashboard(port=8766,{onSecret=secret=>console.error('Dashboard owner login: '+secret)}={}){
 const secret=token(),sessions=new Map();let failures=0,reset=Date.now()+60000;
 const listener=http.createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
  const origin='http://127.0.0.1:'+listener.address().port,host='127.0.0.1:'+listener.address().port;
  const headers={'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
  const send=(status,body='',extra={})=>{res.writeHead(status,{...headers,...extra});res.end(body);};
  if(req.headers.host!==host||req.headers.origin&&req.headers.origin!==origin)return send(403,'Untrusted origin');
  const now=Date.now();for(const [id,s] of sessions)if(s.expires<now)sessions.delete(id);
  const id=(/(?:^|;\s*)dc2session=([-_A-Za-z0-9]{43})(?:;|$)/.exec(req.headers.cookie||'')||[])[1],session=sessions.get(id);
  const page=(body)=>'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>DC2 Command Center</title><style>body{font:16px system-ui;background:#101827;color:#e5e7eb;max-width:960px;margin:32px auto;padding:20px}section{background:#192538;padding:20px;border-radius:12px;margin:15px 0}button,input{font:inherit;padding:8px;margin:4px}form{display:inline-block}code{overflow-wrap:anywhere}small{color:#aab4c3}li{margin:12px 0}</style><h1>DC2 Command Center</h1>'+body+'</html>';
  try{
   if(req.method==='GET'&&req.url==='/'){
    if(!session)return send(200,page('<section><h2>Owner sign-in</h2><form method="post" action="/login"><label>Terminal login code <input type="password" name="secret" required autocomplete="off"></label><button>Sign in</button></form></section>'));
    const c=config(),field=(k,v)=>'<input type="hidden" name="'+esc(k)+'" value="'+esc(v)+'">',form=(label,action,fields={})=>'<form method="post" action="/action">'+field('csrf',session.csrf)+field('action',action)+Object.entries(fields).map(([k,v])=>field(k,v)).join('')+'<button>'+esc(label)+'</button></form>';
    const section=(title,items)=>'<section><h2>'+title+'</h2><ul>'+ (items.length?items.map(x=>'<li>'+x+'</li>').join(''):'<li>None</li>')+'</ul></section>';
    return send(200,page('<small>Local owner session · Revocation applies to subsequent calls; reconnect to discover new permissions and extensions.</small>'+
     section('Runtime',[esc('Shell: '+c.shell+' · drafts: '+c.drafts+' · workers: '+c.workers),...c.roots.map(esc),form('Disable shell','disable-shell')+form('Disable drafts','disable-drafts')+form('Disable workers','disable-workers')])+
     section('Extensions',entries().map(e=>esc(e.manifest.name+' · '+e.manifest.type+' · '+(e.enabled?'enabled':'disabled'))+form(e.enabled?'Disable':'Enable',e.enabled?'disable':'enable',{name:e.manifest.name,type:e.manifest.type})))+
     section('Drafts',manageDraft('list').map(d=>esc(d.name+' · '+d.id+' · '+d.expires)+form('Reject','reject-draft',{id:d.id})+'<p>Review and approve using owner CLI.</p>'))+
     section('Workers',workerList().map(w=>esc(w.name+' · '+(w.enabled?'enabled':'disabled'))+(w.enabled?form('Disable','disable-worker',{name:w.name}):'')))+
     section('Remote grants',grants().filter(g=>Date.parse(g.expires)>now).map(g=>esc(g.id+' · '+g.tools.join(', '))+form('Revoke','revoke',{id:g.id})))+
     section('Pair requests',pairManage('list').map(p=>esc(p.client+' · '+p.id+' · '+p.redirectUri)+form('Reject','reject-pair',{id:p.id})+'<p>Inspect and approve tool grants with owner CLI.</p>'))+
     section('Jobs',listJobs().map(j=>esc(j.id+' · '+j.status)+(['queued','running'].includes(j.status)?form('Cancel','cancel-job',{id:j.id}):'')))+form('Sign out','logout')));
   }
   if(req.method!=='POST'||req.headers.origin!==origin||!['/login','/action'].includes(req.url)||!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||''))return send(403,'Forbidden');
   let size=0;const chunks=[];for await(const part of req){size+=part.length;if(size>8192)return send(413,'Too large');chunks.push(part);}
   const data=new URLSearchParams(Buffer.concat(chunks).toString('utf8')),v=k=>data.get(k);
   if(req.url==='/login'){
    if(now>reset){failures=0;reset=now+60000;}if(failures>=10)return send(429,'Try again later');
    if(!same(v('secret'),secret)){failures++;return send(403,'Invalid login');}
    if(sessions.size>=8)return send(429,'Session limit');
    const sid=token();sessions.set(sid,{csrf:token(),expires:now+3600000});return send(303,'',{'Location':'/','Set-Cookie':'dc2session='+sid+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600'});
   }
   if(!session||!same(v('csrf'),session.csrf))return send(403,'Invalid session or CSRF');
   const action=v('action');
   if(action==='logout'){sessions.delete(id);return send(303,'',{'Location':'/','Set-Cookie':'dc2session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});}
   new AuditLog(state().audit).record({phase:'management-intent',actor:'owner-dashboard',action,callId:randomUUID()});
   if(['enable','disable'].includes(action))manage(v('type'),action,v('name'));
   else if(action==='reject-draft')manageDraft('reject',v('id'));
   else if(action==='reject-pair')pairManage('reject',v('id'));
   else if(action==='disable-worker')await workerManage('disable',v('name'));
   else if(action==='revoke')revoke(v('id'));
   else if(action==='cancel-job')cancelJob(v('id'));
   else if(['disable-shell','disable-drafts','disable-workers'].includes(action)){const c=config();c[action.slice(8)]=false;writeJSON(state().config,c);}
   else return send(400,'Unknown action');
   return send(303,'',{'Location':'/'});
  }catch{return send(400,'Request failed; review local CLI state');}
 });
 await new Promise((resolve,reject)=>{listener.once('error',reject);listener.listen(port,'127.0.0.1',resolve);});
 console.error('Command Center: http://127.0.0.1:'+listener.address().port);onSecret(secret);return listener;
}
