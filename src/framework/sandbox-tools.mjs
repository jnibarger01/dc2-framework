import path from 'node:path';
import {z} from 'zod';
import {config} from './state.mjs';
import {runSandbox,sandboxAvailable} from './sandbox.mjs';
export function authorizedWorkspace(request,ctx){
 const root=ctx.policy.check(request);
 const c=config();
 if(!c.shell||!c.roots.includes(root))throw Error('Sandbox requires an explicit current workspace root and owner shell permission');
 if(ctx.policy.overlapsProtected(root))throw Error('Workspace overlaps protected state; choose a dedicated project directory');
 if(root===path.parse(root).root||['/tmp','/home','/mnt','/media','/opt'].includes(root)||['/usr','/bin','/sbin','/lib','/lib64','/etc','/dev','/proc','/sys','/run','/var','/boot'].some(p=>root===p||root.startsWith(p+'/')))throw Error('Sandbox requires a dedicated non-system project directory');
 return root;
}
export function registerSandbox(registry){
 registry.register({name:'run_sandboxed',description:'Run a bounded Linux command in a private network and PID namespace with one explicitly granted workspace.',risk:'exec',
 schema:z.object({command:z.string().min(1).max(10000),workspace:z.string(),timeout_ms:z.number().int().min(1).max(600000).optional()}),
 handler:async({command,workspace,timeout_ms},ctx)=>{if(!sandboxAvailable())throw Error('Sandbox unavailable; no fallback');return runSandbox({command,workspace:authorizedWorkspace(workspace,ctx),timeout:Math.min(timeout_ms??ctx.config.commandTimeoutMs,ctx.config.commandTimeoutMs)});}},'core');
}
