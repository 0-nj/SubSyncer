import {describe,it,expect} from 'vitest';
import {mkdtempSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {keepLogFiles} from '../src/log-file.js';

describe('log files',()=>{
 it('append console lines to a daily file and drop files past the kept days',()=>{
  const dir=mkdtempSync(join(tmpdir(),'logs-'));
  writeFileSync(join(dir,'subsyncer-2020-01-01.log'),'old\n');
  const log=console.log;
  try{keepLogFiles(dir,14);console.log(JSON.stringify({event:'probe',n:1}));}finally{console.log=log;}
  return new Promise<void>(done=>setTimeout(()=>{
   const files=readdirSync(dir);
   expect(files).not.toContain('subsyncer-2020-01-01.log');
   const today=files.find(f=>/^subsyncer-\d{4}-\d{2}-\d{2}\.log$/.test(f))!;
   expect(readFileSync(join(dir,today),'utf8')).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z \{"event":"probe","n":1\}\n$/);
   done();
  },50));
 });
});
