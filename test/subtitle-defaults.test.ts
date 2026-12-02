import {expect,it} from 'vitest';
import {loadConfig} from '../src/config.js';
import {validateUserConfig,applyUserConfig} from '../src/user-config.js';

const expected={verify:true,autoShift:true,removeHearingImpaired:false,removeCredits:true,relabel:true,dropMismatches:true,fixOverlaps:false};
const legacy={verify:false,autoShift:false,removeHearingImpaired:false,removeCredits:false,relabel:false,dropMismatches:false,fixOverlaps:true};
it('enables automatic processing and disables overlap merging for new installs',()=>{
 expect(validateUserConfig({})).toMatchObject(expected);
 expect(loadConfig({PUBLIC_MODE:'true'})).toMatchObject(expected);
});
it('accepts 2, 4, 6, 8 or 10 total results, defaults to 6, and rejects unsupported new limits',()=>{
 for(const maxResults of [2,4,6,8,10])expect(applyUserConfig(loadConfig({PUBLIC_MODE:'true'}),validateUserConfig({maxResults})).maxResults).toBe(maxResults);
 for(const maxResults of [1,12])expect(()=>validateUserConfig({maxResults})).toThrow('2, 4, 6, 8 or 10');
 expect(validateUserConfig({}).maxResults).toBe(6);
});
it('ignores obsolete choices submitted by older setup pages',()=>{
 expect(validateUserConfig(legacy)).toMatchObject(expected);
});
it('applies automatic processing to existing saved installs without rewriting credentials',()=>{
 const saved={...legacy,upstreams:['https://example.com/manifest.json'],language:'ar',resultLocale:'en' as const,subdlApiKey:'saved-key',maxResults:12};
 const effective=applyUserConfig(loadConfig({PUBLIC_MODE:'true'}),saved);
 expect(effective).toMatchObject({...expected,subdlApiKey:'saved-key',maxResults:6});
 expect(saved).toMatchObject(legacy);
});
