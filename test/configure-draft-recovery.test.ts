import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { configurePage } from '../src/configure.js';
import {connectionSettings} from '../src/config-validation.js';
import { loadConfig } from '../src/config.js';

const page = configurePage(loadConfig({PUBLIC_MODE:'true'}));
const token = 'a'.repeat(32), other = 'b'.repeat(32), prefix = 'subsyncer:settings:v1:';
const functions = [
  page.slice(page.indexOf('function readDraft()'), page.indexOf('function restoreConfig(')),
  page.slice(page.indexOf('async function initialize()'), page.indexOf('\ninitialize();')),
].join('\n');
const saved = {
  subdlApiKey: 'secret-subdl', subsourceApiKey: 'secret-subsource', wyzieApiKey: 'secret-wyzie',
  opensubtitlesApiKey: 'secret-os', opensubtitlesUsername: 'secret-user', opensubtitlesPassword: 'secret-password',
  aiGeminiKeys: ['secret-gemini', 'secret-backup'], aiOpenRouterKey: 'secret-router', torboxApiKey: 'secret-torbox',
  upstreams: ['https://example.com/secret-addon/manifest.json'], streamAddons: ['https://example.com/secret-stream/manifest.json'], maxResults: 8,
};
async function recover(storage:Record<string,string>,options:{status?:number;editWhileLoading?:boolean}={}) {
  let current:Record<string,unknown>={}, shown='', failure='';
  const context = {
    localStorage: Object.assign(storage, {
      getItem(key:string){return storage[key]??null;},
      setItem(key:string,value:string){storage[key]=value;},
      removeItem(key:string){delete storage[key];},
    }),
    window: { SubSyncerUI: { locale:'en' } }, prefix, token,
    restoreConfig: (config:Record<string,unknown>)=>{current={...config};},
    restoreAIModels: ()=>{},
    collect: ()=>current,connectionSettings,
    translate(){}, updateNavigation(){}, validateDisabled(){}, count(){},
    showInstall: (value:string)=>{shown=value;}, failure:(err:Error)=>{failure=err.message;},
    $:()=>({value:'',style:{}}), formatPresets:[{id:'source',format:'{source}'}],
    fetch:async()=>{
      if(options.editWhileLoading){current={subdlApiKey:'typed-while-loading'};runInNewContext('revision++',context);}
      return {ok:!options.status,status:options.status??200,json:async()=>({config:saved})};
    },
  };
  await runInNewContext(`
    const draftPrefix=prefix,defaultDraftKey=prefix+'draft',pathToken=token;
    const validToken=value=>typeof value==='string' && /^[A-Za-z0-9_-]{32}$/.test(value);
    const snapshot=c=>JSON.stringify(c,Object.keys(c).sort());
    let installToken=token,savedSnapshot='',savedConnections='',restoring=false,revision=0,locale='en';
    ${functions}
    initialize();
  `,context);
  return {current,shown,failure,storage};
}
const draft = (installToken:string,config:Record<string,unknown>)=>JSON.stringify({version:1,installToken,config});

describe('setup draft recovery in the shipped browser script',()=>{
  it('offers 2, 4, 6, 8 and 10 results, selects 6 by default and normalizes legacy choices',()=>{
    const options=page.match(/<select id="max-results">([\s\S]*?)<\/select>/)?.[1]??'';
    expect([...options.matchAll(/<option value="(\d+)"/g)].map(match=>match[1])).toEqual(['2','4','6','8','10']);
    expect(options).toContain('<option value="6" selected>6</option>');
    expect(page).toContain("String([2,4,6,8,10].includes(c.maxResults)?c.maxResults:6)");
  });

  it('hydrates all saved credentials while preserving non-secret draft edits',async()=>{
    const result=await recover({[prefix+token]:draft(token,{maxResults:12,verify:false})});
    expect(result.current).toMatchObject({...saved,maxResults:12,verify:false});
    expect(result.shown).toBe(token);
    expect(JSON.stringify(Object.values(result.storage))).not.toContain('secret-');
  });
  it('recovers saved install links and ignores drafts from another installation',async()=>{
    const result=await recover({[prefix+'draft']:draft(other,{maxResults:4})});
    expect(result.current).toEqual(saved);
    expect(result.shown).toBe(token);
  });
  it('strips legacy plaintext credentials and snapshots before overlaying preferences',async()=>{
    const legacy=JSON.parse(draft(token,{...saved,maxResults:12}));legacy.savedSnapshot='secret-old-snapshot';
    const result=await recover({[prefix+token]:JSON.stringify(legacy)});
    expect(result.current).toMatchObject({...saved,maxResults:12});
    expect(JSON.stringify(Object.values(result.storage))).not.toContain('secret-');
  });
  it('does not overwrite input typed while recovery was loading',async()=>{
    const result=await recover({[prefix+token]:draft(token,{maxResults:12})},{editWhileLoading:true});
    expect(result.current).toEqual({subdlApiKey:'typed-while-loading'});
    expect(result.shown).toBe(token);
  });
  it('does not display a saved installation after authentication fails',async()=>{
    const result=await recover({[prefix+token]:draft(token,{maxResults:12})},{status:401});
    expect(result.current).toEqual({maxResults:12});
    expect(result.shown).toBe('');
    expect(result.failure).toBe('Sign in to configure this addon');
  });
});
