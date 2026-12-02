import {createWriteStream,mkdirSync,readdirSync,unlinkSync,type WriteStream} from 'node:fs';
import {join} from 'node:path';
import {format} from 'node:util';
import {tagLine} from './log-context.js';

/** Log lines also go to LOG_DIR/subsyncer-YYYY-MM-DD.log, so they outlive the container: a deploy creates a new
 *  container and Docker drops the old one's logs. Same lines as stdout (no tokens: installs are admin ids);
 *  files older than keepDays are deleted when the day changes. */
let installed=false;
export function keepLogFiles(dir:string,keepDays=14){
 if(installed)return;installed=true;
 mkdirSync(dir,{recursive:true,mode:0o700});
 let day='',stream:WriteStream|undefined;
 const prune=()=>{
  const oldest=new Date(Date.now()-keepDays*86400_000).toISOString().slice(0,10);
  for(const f of readdirSync(dir)){const d=/^subsyncer-(\d{4}-\d{2}-\d{2})\.log$/.exec(f)?.[1];if(d&&d<oldest)try{unlinkSync(join(dir,f));}catch{}}
 };
 const write=(line:string)=>{
  const now=new Date(),today=now.toISOString().slice(0,10);
  if(today!==day){stream?.end();day=today;stream=createWriteStream(join(dir,'subsyncer-'+day+'.log'),{flags:'a',mode:0o600});stream.on('error',()=>{});prune();}
  stream!.write(now.toISOString()+' '+line+'\n');
 };
 for(const name of ['log','info','warn','error'] as const){
  const previous=console[name].bind(console);
  console[name]=(first?:unknown,...rest:unknown[])=>{try{write(format(tagLine(first),...rest));}catch{}previous(first,...rest);};
 }
}
