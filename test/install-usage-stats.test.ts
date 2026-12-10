import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {UserConfigStore,validateUserConfig} from '../src/user-config.js';

const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const DAY=86400000;

it('counts installs used in the last day / 7 / 30 days and new ones from the install-usage store',()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-usage-'));dirs.push(dir);
 const users=new UserConfigStore(join(dir,'configs'),join(dir,'install-usage'));
 const a=users.save(validateUserConfig({})),b=users.save(validateUserConfig({}));users.save(validateUserConfig({}));
 const now=Date.now();
 expect(users.usageStats(now)).toEqual({installs:3,active24h:0,active7d:0,active30d:0,new24h:3,new7d:3,neverUsed:3});
 users.touch(a,now-1000);users.touch(b,now-10*DAY);
 expect(users.usageStats(now)).toMatchObject({installs:3,active24h:1,active7d:1,active30d:2,neverUsed:1});
 expect(users.usageStats(now+2*DAY)).toMatchObject({active24h:0,active7d:1,new24h:0,new7d:3});
});

it('records a later use in the same day (hourly), so "active in 24 hours" follows the last use',()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-usage-'));dirs.push(dir);
 const users=new UserConfigStore(join(dir,'configs'),join(dir,'install-usage'));
 const a=users.save(validateUserConfig({})),start=Date.UTC(2026,11,10,0,5);
 users.touch(a,start);users.touch(a,start+20*3600000);
 expect(users.usageStats(start+40*3600000)?.active24h).toBe(1);
});

it('has no counts without the usage store',()=>{
 const dir=mkdtempSync(join(tmpdir(),'subsyncer-usage-'));dirs.push(dir);
 expect(new UserConfigStore(join(dir,'configs'),undefined).usageStats()).toBeNull();
});
