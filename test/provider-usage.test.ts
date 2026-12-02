import {it,expect,vi} from 'vitest';
import {headerAllowance,reportedAllowance} from '../src/provider-usage.js';
import {ProviderHub} from '../src/providers.js';
import {loadConfig} from '../src/config.js';

const config=(values:Record<string,unknown>)=>({...loadConfig({PUBLIC_MODE:'true',PUBLIC_URL:'https://subs.example'}),subtitlecat:false,...values});
it('only reports actual numeric provider counters, including zero, and normalizes reset times',()=>{
 const now=Date.parse('2026-10-13T12:00:00Z');
 expect(headerAllowance(new Headers(),now)).toBeUndefined();
 expect(headerAllowance(new Headers({'x-ratelimit-remaining':'0','x-ratelimit-limit':'60','x-ratelimit-reset':'60'}),now)).toEqual({remaining:0,limit:60,resetAt:'2026-10-13T12:01:00.000Z',updatedAt:'2026-10-13T12:00:00.000Z'});
 expect(reportedAllowance('bad',100,null)).toBeUndefined();expect(reportedAllowance(null,100,null)).toBeUndefined();
 expect(reportedAllowance(18,20,'2026-10-14T00:00:00Z',now)?.resetAt).toBe('2026-10-14T00:00:00.000Z');
 expect(reportedAllowance(18,20,1791936000,now)?.resetAt).toBe('2026-10-14T00:00:00.000Z');
});
it('uses cached OpenSubtitles account counters without returning account details or secrets',async()=>{
 const fetcher=vi.fn<typeof fetch>(async url=>String(url).endsWith('/login')?Response.json({token:'private-token'}):Response.json({data:{allowed_downloads:20,remaining_downloads:18,username:'private-user',api_key:'private-key'}}));
 const hub=new ProviderHub(fetcher),c=config({opensubtitlesApiKey:'private-key',opensubtitlesUsername:'private-user',opensubtitlesPassword:'private-password'});
 const [first,second]=await Promise.all([hub.usage(c),hub.usage(c)]);
 expect(first).toEqual(second);expect(first[0]).toMatchObject({name:'OpenSubtitles',downloads:{limit:20,remaining:18}});
 expect(fetcher).toHaveBeenCalledTimes(2);expect(JSON.stringify(first)).not.toContain('private-');
});
it('omits SubSource and Wyzie from account usage without querying their APIs',async()=>{
 const fetcher=vi.fn<typeof fetch>();const hub=new ProviderHub(fetcher);
 expect(await hub.usage(config({subsourceApiKey:'key-a',wyzieApiKey:'key-b'}))).toEqual([]);
 expect(fetcher).not.toHaveBeenCalled();
});
