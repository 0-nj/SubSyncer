import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { SECRET_MASK, UserConfigStore, validateUserConfig } from '../src/user-config.js';

describe('saved configuration recovery', () => {
  it('recovers credentials only through the setup API and normalizes legacy limits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'subsyncer-recovery-'));
    const users = new UserConfigStore(dir);
    const saved = validateUserConfig({ preferSynced: true, subdlApiKey: 'recovery-test-key', opensubtitlesApiKey: 'os-test-key', opensubtitlesUsername: 'test-user', opensubtitlesPassword: 'test-password', verify: false, aiGeminiKeys: ['gemini-recovery-key','gemini-backup-key'], aiOpenRouterKey: 'router-recovery-key' });
    saved.maxResults = 12; // previously installed version
    const token = users.save(saved);
    const base = loadConfig({ PUBLIC_MODE: 'true', PUBLIC_URL: 'https://subs.example', TRUST_AUTH_PROXY: 'true' });
    const server = createServer(createApp(base, { users }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      expect((await fetch(origin + '/api/config/' + token)).status).toBe(401);
      const response = await fetch(origin + '/api/config/' + token, { headers: { 'remote-user': 'owner' } });
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://subs.example');
      const body = await response.json() as { config: Record<string, unknown> };
      // Saved credentials come back as placeholders; the page sends them back unchanged to keep them.
      expect(body.config).toMatchObject({ subdlApiKey: SECRET_MASK, opensubtitlesPassword: SECRET_MASK, maxResults: 6, verify: true, aiGeminiKeys: [SECRET_MASK + '0', SECRET_MASK + '1'], aiOpenRouterKey: SECRET_MASK });
      expect(body.config.savedSecrets).toEqual(expect.arrayContaining(['subdlApiKey', 'opensubtitlesPassword', 'aiGeminiKeys']));
      for (const value of ['recovery-test-key', 'os-test-key', 'test-user', 'test-password', 'gemini-recovery-key', 'gemini-backup-key', 'router-recovery-key']) expect(JSON.stringify(body)).not.toContain(value);
      expect(body).not.toHaveProperty('validationToken');
      expect(users.get(token)?.maxResults).toBe(12);
      const manifest = await fetch(origin + '/u/' + token + '/manifest.json').then(r => r.text());
      const page = await fetch(origin + '/u/' + token + '/configure').then(r => r.text());
      for (const value of ['recovery-test-key', 'os-test-key', 'test-password', 'gemini-recovery-key', 'gemini-backup-key', 'router-recovery-key']) {
        expect(manifest).not.toContain(value); expect(page).not.toContain(value);
      }
      expect((await fetch(origin + '/api/config/' + token, { headers: { 'remote-user': 'owner', Origin: 'https://another.example' } })).status).toBe(403);
      expect((await fetch(origin + '/api/config/' + 'a'.repeat(32), { headers: { 'remote-user': 'owner' } })).status).toBe(404);
      users.delete(token);
      expect((await fetch(origin + '/api/config/' + token, { headers: { 'remote-user': 'owner' } })).status).toBe(404);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('saving existing settings',()=>{
 it('saves preferences without provider calls, but requires validation for connection changes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'subsyncer-save-'));
  const users=new UserConfigStore(dir),saved=validateUserConfig({subdlApiKey:'existing-key',preferSynced:true});
  const token=users.save(saved),base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'});
  const server=createServer(createApp(base,{users}));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const post=(path:string,config:unknown)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(config)});
  try{
   const changed={...saved,aiGeminiKeys:[],aiOpenRouterKey:'',fixOcr:true,fixUppercase:true,demoteForced:true,preferSynced:false,maxResults:4,resultFormat:'{rank}. {filename}',resultLocale:'en'};
   const r=await post('/api/config/'+token,changed);expect(r.status).toBe(201);
   expect((await r.json() as {manifestUrl:string}).manifestUrl).toBe(base.publicUrl+'/u/'+token+'/manifest.json');
   expect(users.get(token)).toMatchObject({preferSynced:false,maxResults:4,resultFormat:'{rank}. {filename}',resultLocale:'en',subdlApiKey:'existing-key'});
   expect((await post('/api/config/'+token,{...changed,subdlApiKey:'changed-key'})).status).toBe(428);
   expect(users.get(token)?.subdlApiKey).toBe('existing-key');
   expect((await post('/api/config/'+token,{...changed,streamAddons:['https://example.com/manifest.json']})).status).toBe(428);
   expect((await post('/api/config',changed)).status).toBe(428);
  }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
 });
});


it('requires reinstall when stream forwarding is toggled, without revalidating unchanged connections',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-wrapper-save-')),users=new UserConfigStore(dir);
 const saved=validateUserConfig({streamAddons:['https://example.com/manifest.json']}),token=users.save(saved);
 const base=loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),server=createServer(createApp(base,{users}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  for(const enabled of [true,false]){
   const response=await fetch(origin+'/api/config/'+token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...saved,streamWrapper:enabled})});
   expect(response.status).toBe(201);expect((await response.json() as {reinstallRequired:boolean}).reinstallRequired).toBe(true);
   expect(users.get(token)?.streamWrapper).toBe(enabled);
  }
 }finally{await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
});
