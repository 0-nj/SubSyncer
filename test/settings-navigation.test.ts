import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {requiresConnectionValidation} from '../src/config-validation.js';
import {createApp} from '../src/server.js';
import {loadConfig} from '../src/config.js';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';
import {DailyBudget} from '../src/daily-budget.js';
import {SyncDailyBudget} from '../src/sync-budget.js';
import {saveRuntimeSettings} from '../src/runtime-settings.js';
const dirs:string[]=[];
afterEach(()=>{vi.unstubAllEnvs();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function temporary(){const path=mkdtempSync(join(tmpdir(),'subsyncer-settings-'));dirs.push(path);return path;}
const active={aiEnabled:true,aiProvider:'gemini',aiApiKey:'saved-key',aiGeminiKeys:['saved-key','backup-key'],aiModel:'gemini-2.5-flash',subdlApiKey:'saved-subdl',streamAddons:['https://example.com/manifest.json']};
describe('validating only connections that need a check',()=>{
 it('saves disabling AI, deleting keys and removing manifests without checking unchanged accounts',()=>{
  expect(requiresConnectionValidation(active,{...active,aiEnabled:false})).toBe(false);
  const {subdlApiKey,...removed}=active;
  expect(requiresConnectionValidation(active,removed)).toBe(false);
  expect(requiresConnectionValidation(active,{...active,aiGeminiKeys:['saved-key'],streamAddons:[]})).toBe(false);
  expect(requiresConnectionValidation(active,{...active,aiEnabled:false,aiApiKey:'',aiGeminiKeys:[]})).toBe(false);
 });
 it('requires validation for new keys, models, manifests and enabling inactive credentials',()=>{
  expect(requiresConnectionValidation(active,{...active,aiApiKey:'changed-key'})).toBe(true);
  expect(requiresConnectionValidation(active,{...active,aiModel:'gemini-2.5-pro'})).toBe(true);
  expect(requiresConnectionValidation(active,{...active,streamAddons:['https://other.example/manifest.json']})).toBe(true);
  expect(requiresConnectionValidation({...active,aiEnabled:false},active)).toBe(true);
 });
});
it('saves AI-off under the same installation without a proof, retaining keys and model for later',async()=>{
 const users=new UserConfigStore(temporary()),saved=validateUserConfig(active),token=users.save(saved);
 const server=createServer(createApp(loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),{users}));
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 const post=(body:unknown)=>fetch(origin+'/api/config/'+token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  const off={...saved,aiEnabled:false};const response=await post(off);
  expect(response.status).toBe(201);expect(await response.json()).toMatchObject({manifestUrl:'https://subs.example/u/'+token+'/manifest.json',reinstallRequired:false});
  expect(users.get(token)).toMatchObject({aiEnabled:false,aiProvider:'gemini',aiModel:'gemini-2.5-flash',aiGeminiKeys:['saved-key','backup-key']});
  // Re-enabling a connection still needs a current proof.
  expect((await post(saved)).status).toBe(428);
  const removed={...off,aiApiKey:'',aiGeminiKeys:[],subdlApiKey:'',streamAddons:[]};
  expect((await post(removed)).status).toBe(201);expect(users.get(token)?.subdlApiKey).toBeUndefined();expect(users.get(token)?.aiGeminiKeys).toEqual([]);
  const page=await fetch(origin+'/u/'+token+'/requests').then(r=>r.text());expect(page).toContain('data-page="requests"');expect(page).toContain('id="nav-requests" href="/requests" aria-current="page"');expect(page).not.toContain('data-view="requests"');
  const old=await fetch(origin+'/u/'+token+'/activity',{redirect:'manual'});expect(old.status).toBe(302);expect(old.headers.get('Location')).toBe('/u/'+token+'/requests');
  const faq=await fetch(origin+'/faq').then(r=>r.text());expect(faq.indexOf('id="support-diagnostics-root"')).toBeGreaterThan(faq.lastIndexOf('</details>'));
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
it('zero disables both persisted daily caps and keeps queued-job allowances usable',()=>{
 const dir=temporary();vi.stubEnv('ADMIN_STATE_DIR',join(dir,'admin'));
 saveRuntimeSettings({aiDailyLimit:0,syncDailyLimit:0});
 const ai=new DailyBudget(1,join(dir,'ai')),sync=new SyncDailyBudget(join(dir,'sync')),owner='a'.repeat(32);
 for(let i=0;i<25;i++){ai.reserve('key');sync.reserve(owner);}
 expect(ai.status('key')).toMatchObject({limit:0,used:25,enforced:false});expect(ai.status('key').remaining).toBeGreaterThan(10000);
 expect(sync.status(owner)).toMatchObject({limit:0,used:25,enforced:false});expect(sync.status(owner).remaining).toBeGreaterThan(10000);
});
