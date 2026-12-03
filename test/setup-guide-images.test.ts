import {expect,it} from 'vitest';
import {existsSync,readFileSync} from 'node:fs';

// Every picture a setup guide shows must exist and be on the server's /ui/guide/ list (server.ts), or it answers 404.
it('serves every setup guide picture',()=>{
 const wizard=readFileSync(new URL('../assets/ui/setup-wizard.js',import.meta.url),'utf8');
 const server=readFileSync(new URL('../src/server.ts',import.meta.url),'utf8');
 const names=[...new Set([...wizard.matchAll(/\bimg:'([\w-]+)'/g)].map(m=>m[1]!))];
 const list=/guide\\\/(\(\?:[^\n]*?\))\\\.webp/.exec(server)?.[1];
 expect(names.length).toBeGreaterThan(8);expect(list).toBeTruthy();
 const allowed=new RegExp('^'+list!+'$');
 for(const name of names){
  expect(existsSync(new URL('../assets/ui/guide/'+name+'.webp',import.meta.url)),name).toBe(true);
  expect(allowed.test(name),name).toBe(true);
 }
});
