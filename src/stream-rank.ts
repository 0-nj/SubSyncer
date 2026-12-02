/**
 * Stream ranking for the SubSyncer streams wrapper: the best STREAM_LIMIT (default 30) rows, ranked by
 * Vidhin05's "English Ranked Stream Expressions" (github.com/Vidhin05/Releases-Regex, English/expressions.json
 * with its named patterns in English/regexes.json). Those files are written for AIOStreams; this is a small
 * evaluator of the part of that expression language they use (not AIOStreams code):
 *   cond ? list : list      queryType=='movie', isAnime, originalLanguage != 'English', title == '…', season/episode, and/or/not
 *   regexMatched(list, 'Name', …)   resolution / quality / encode / visualTag / audioTag / language (list, 'Value', …)
 *   releaseGroup(list[, 'Group', …]) seasonPack(list) seadex(list[, 'best']) negate(drop, from) merge(a, b, …)
 *   rseMatched(list, 'Expression name', …)   streams another expression (by its /*name*\/) picked
 * A stream's score is the sum of the scores of every enabled expression whose list holds it. Unknown functions
 * make that one expression count for nothing. The files are read from GitHub every 12 h (the repository has
 * no licence, so no copy ships with SubSyncer); a copy is kept on disk as a cache. Without them the addon's
 * own order stays and only the limit applies.
 */
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {publicFetch} from './public-fetch.js';
import type {StreamFacts} from './stream-format.js';

/** The rule files' folder. The default follows the repository's main branch; an operator pins a reviewed commit with
 *  STREAM_RANK_BASE=https://raw.githubusercontent.com/Vidhin05/Releases-Regex/<commit>/English/ (https only). */
const DEFAULT_BASE='https://raw.githubusercontent.com/Vidhin05/Releases-Regex/main/English/';
export function rankBase(value=process.env.STREAM_RANK_BASE):string{
 const v=value?.trim();
 if(!v)return DEFAULT_BASE;
 try{const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password)throw Error('scheme');return u.href.endsWith('/')?u.href:u.href+'/';}
 catch{console.warn(JSON.stringify({event:'stream_rank_base_ignored'}));return DEFAULT_BASE;}
}
const BASE=rankBase();
/** Filename text the patterns are run on: enough for any real release name, short enough that a slow pattern stays cheap. */
const MAX_RANK_TEXT=200;
const REFRESH_MS=12*3600_000;
export const STREAM_LIMIT=(()=>{const n=Number(process.env.STREAM_LIMIT??30);return Number.isSafeInteger(n)&&n>=0&&n<=256?n:30;})();

export interface RankContext {queryType:string;isAnime:boolean;originalLanguage?:string;title?:string;season?:number;episode?:number}
interface Rule {name:string;score:number;ast:Node}
export interface RankRules {rules:Rule[];regexes:Map<string,RegExp[]>}
type Node={k:'list'}|{k:'str';v:string}|{k:'num';v:number}|{k:'id';v:string}|{k:'call';f:string;a:Node[]}|{k:'not';a:Node}
 |{k:'bin';op:'and'|'or'|'=='|'!=';l:Node;r:Node}|{k:'if';c:Node;t:Node;e:Node};

// ------------------------------------------------------------------------------------------- parsing
function tokens(src:string):string[]{
 const out:string[]=[];let i=0;
 while(i<src.length){
  const c=src[i]!;
  if(/\s/.test(c)){i++;continue;}
  if(src.startsWith('/*',i)){const end=src.indexOf('*/',i+2);i=end<0?src.length:end+2;continue;}
  if(c==="'"||c==='"'){let j=i+1,s='';while(j<src.length&&src[j]!==c){if(src[j]==='\\'&&j+1<src.length)j++;s+=src[j];j++;}out.push('\u0000'+s);i=j+1;continue;}
  const two=src.slice(i,i+2);if(['==','!=','&&','||'].includes(two)){out.push(two);i+=2;continue;}
  if('?:()[],!'.includes(c)){out.push(c);i++;continue;}
  const m=/^[A-Za-z_][\w.]*|^-?\d+(?:\.\d+)?/.exec(src.slice(i));if(!m)throw Error('token');out.push(m[0]);i+=m[0].length;
 }
 return out;
}
export function parseExpression(src:string):Node{
 const t=tokens(src);let p=0;
 const peek=()=>t[p],eat=(x?:string)=>{const v=t[p++];if(v===undefined||(x!==undefined&&v!==x))throw Error('expected '+x);return v;};
 const expr=():Node=>{const c=or();if(peek()==='?'){eat('?');const a=expr();eat(':');return {k:'if',c,t:a,e:expr()};}return c;};
 const or=():Node=>{let l=and();while(peek()==='or'||peek()==='||'){eat();l={k:'bin',op:'or',l,r:and()};}return l;};
 const and=():Node=>{let l=not();while(peek()==='and'||peek()==='&&'){eat();l={k:'bin',op:'and',l,r:not()};}return l;};
 const not=():Node=>{if(peek()==='not'||peek()==='!'){eat();return {k:'not',a:not()};}return cmp();};
 const cmp=():Node=>{const l=prim();if(peek()==='=='||peek()==='!='){const op=eat() as '=='|'!=';return {k:'bin',op,l,r:prim()};}return l;};
 const prim=():Node=>{
  const v=eat();
  if(v==='('){const e=expr();eat(')');return e;}
  if(v==='['){eat(']');return {k:'list'};}
  if(v.startsWith('\u0000'))return {k:'str',v:v.slice(1)};
  if(/^-?\d/.test(v))return {k:'num',v:Number(v)};
  if(peek()==='('){eat('(');const a:Node[]=[];while(peek()!==')'){a.push(expr());if(peek()===',')eat(',');}eat(')');return {k:'call',f:v,a};}
  return {k:'id',v};
 };
 const n=expr();if(p!==t.length)throw Error('trailing');return n;
}
/**
 * Whether a pattern can backtrack without bound (safe-regex style): a group repeated without a small bound (`*`, `+`,
 * `{n,}`, `{n,m}` with m > 10) that itself holds a repeat (`*`, `+`, `{n,}`, `{n,m}` with m ≥ 2) — `(\w+\s?)+`,
 * `(a*)*`, `(?:x{1,9})+`. Optional parts (`(?:H[ .-]?)?`) and lookaheads with `.*` are fine.
 */
export function nestedQuantifier(source:string):boolean{
 const stack:boolean[]=[false];
 const quantifier=(at:number):{unbounded:boolean;repeats:boolean}|null=>{
  const c=source[at];
  if(c==='*'||c==='+')return {unbounded:true,repeats:true};
  if(c==='?')return {unbounded:false,repeats:false};
  if(c==='{'){
   const m=/^\{(\d+)(,(\d*))?\}/.exec(source.slice(at,at+24));if(!m)return null;
   const lo=Number(m[1]),hi=m[2]===undefined?lo:m[3]===''?Infinity:Number(m[3]);
   return {unbounded:hi>10,repeats:hi>=2&&hi>lo};
  }
  return null;
 };
 for(let i=0;i<source.length;i++){
  const c=source[i]!;
  if(c==='\\'){i++;continue;}
  if(c==='['){i++;if(source[i]==='^')i++;if(source[i]===']')i++;while(i<source.length&&source[i]!==']'){if(source[i]==='\\')i++;i++;}continue;}
  if(c==='('){stack.push(false);continue;}
  if(c===')'){
   if(stack.length<2)continue;
   const inner=stack.pop()!,q=quantifier(i+1);
   if(q?.unbounded&&inner)return true;
   if(inner)stack[stack.length-1]=true;
   continue;
  }
  const q=quantifier(i);
  if(q?.repeats)stack[stack.length-1]=true;
 }
 return false;
}
/** "/pattern/flags" (or a bare pattern) → RegExp; null when JavaScript cannot read it, or it could backtrack without bound. */
function regex(raw:string):RegExp|null{
 const m=/^\/([\s\S]*)\/([a-z]*)$/.exec(raw);
 const source=m?m[1]!:raw;
 if(nestedQuantifier(source))return null;
 try{return m?new RegExp(source,m[2]!.replace(/[gy]/g,'')):new RegExp(raw,'i');}catch{return null;}
}
/** The two files → rules. Bad entries are left out one by one. */
export function buildRules(expressions:unknown,regexes:unknown):RankRules|null{
 if(!Array.isArray(expressions)||!Array.isArray(regexes)||expressions.length>2000||regexes.length>2000)return null;
 const named=new Map<string,RegExp[]>();
 for(const r of regexes){
  if(!r||typeof r.name!=='string'||typeof r.pattern!=='string'||r.pattern.length>20000)continue;
  const re=regex(r.pattern);if(re)named.set(r.name,[...(named.get(r.name)??[]),re]);
 }
 const rules:Rule[]=[];
 for(const e of expressions){
  if(!e||e.enabled===false||typeof e.expression!=='string'||e.expression.length>4000||typeof e.score!=='number'||!Number.isFinite(e.score))continue;
  // the expression's name is its first comment that is not a "#tag"
  const name=[...e.expression.matchAll(/\/\*([\s\S]*?)\*\//g)].map(m=>m[1]!.trim()).find(c=>c&&!c.startsWith('#'))??'';
  try{rules.push({name,score:e.score,ast:parseExpression(e.expression)});}catch{/* one unreadable expression */}
 }
 return rules.length?{rules,regexes:named}:null;
}

// ------------------------------------------------------------------------------------------- scoring
const norm=(s:unknown)=>String(s??'').toLowerCase().replace(/[\s\-_.]/g,'');
const LANG_NAMES=new Intl.DisplayNames(['en'],{type:'language'});
/** TMDB's "en" → "English", as the expressions compare names. */
export function languageName(code?:string){if(!code)return undefined;if(code.length>3)return code;try{return LANG_NAMES.of(code)??code;}catch{return code;}}

/** Score of each stream (same order as `facts`); `picked`, when given, gets the names of the expressions that chose each one. */
export function scoreStreams(rules:RankRules,facts:StreamFacts[],ctx:RankContext,picked?:string[][]):number[]{
 const all=facts.map((_,i)=>i),text=facts.map(f=>(f.filename??'').slice(0,MAX_RANK_TEXT));
 const matched=new Map<string,boolean>();
 const hits=(name:string,i:number)=>{
  const key=name+'\u0000'+i;let v=matched.get(key);
  if(v===undefined){v=(rules.regexes.get(name)??[]).some(re=>{re.lastIndex=0;return re.test(text[i]!);});matched.set(key,v);}
  return v;
 };
 const byName=new Map<string,Set<number>>(),busy=new Set<string>();
 const chosen=(name:string):Set<number>=>{
  if(byName.has(name))return byName.get(name)!;
  if(busy.has(name))return new Set();busy.add(name);
  const out=new Set<number>();for(const r of rules.rules)if(r.name===name)for(const i of asList(ev(r.ast)))out.add(i);
  busy.delete(name);byName.set(name,out);return out;
 };
 const asList=(v:unknown):number[]=>Array.isArray(v)?v:[];
 const strs=(a:Node[])=>a.slice(1).map(x=>String(ev(x)));
 const where=(list:number[],test:(f:StreamFacts,i:number)=>boolean)=>list.filter(i=>test(facts[i]!,i));
 const among=(vals:string[],want:string[])=>{const w=new Set(want.map(norm));return vals.some(v=>w.has(norm(v)));};
 const ev=(n:Node):unknown=>{
  switch(n.k){
   case 'list':return [];
   case 'str':case 'num':return n.v;
   case 'id':return n.v==='streams'?all:n.v==='queryType'?ctx.queryType:n.v==='isAnime'?ctx.isAnime:n.v==='originalLanguage'?(ctx.originalLanguage??''):n.v==='title'?(ctx.title??''):n.v==='season'?(ctx.season??''):n.v==='episode'?(ctx.episode??''):n.v==='true'?true:n.v==='false'?false:undefined;
   case 'not':return !truthy(ev(n.a));
   case 'if':return truthy(ev(n.c))?ev(n.t):ev(n.e);
   case 'bin':{
    if(n.op==='and')return truthy(ev(n.l))&&truthy(ev(n.r));
    if(n.op==='or')return truthy(ev(n.l))||truthy(ev(n.r));
    const eq=String(ev(n.l)??'').toLowerCase()===String(ev(n.r)??'').toLowerCase();return n.op==='=='?eq:!eq;
   }
   case 'call':{
    const list=()=>asList(ev(n.a[0]!)),args=()=>strs(n.a);
    switch(n.f){
     case 'regexMatched':{const names=args();return where(list(),(_,i)=>names.length?names.some(x=>hits(x,i)):[...rules.regexes.keys()].some(x=>hits(x,i)));}
     case 'resolution':{const w=args();return where(list(),f=>among([f.resolution??'Unknown'],w));}
     case 'quality':{const w=args();return where(list(),f=>among([f.quality??'Unknown'],w));}
     case 'encode':{const w=args();return where(list(),f=>among([f.encode??'Unknown'],w));}
     case 'visualTag':{const w=args();return where(list(),f=>among(f.visualTags,w));}
     case 'audioTag':{const w=args();return where(list(),f=>among(f.audioTags,w));}
     case 'language':{const w=args();return where(list(),f=>among(f.languages,w));}
     case 'releaseGroup':{const w=args();return where(list(),f=>w.length?among([f.releaseGroup??''],w):!!f.releaseGroup);}
     case 'seasonPack':return where(list(),f=>f.seasonPack===true);
     case 'seadex':{const best=args().some(x=>norm(x)==='best');return where(list(),f=>best?f.seadexBest===true:f.seadex===true);}
     case 'negate':{const drop=new Set(asList(ev(n.a[0]!)));return asList(ev(n.a[1]!)).filter(i=>!drop.has(i));}
     case 'merge':{const out=new Set<number>();for(const a of n.a)for(const i of asList(ev(a)))out.add(i);return [...out].sort((x,y)=>x-y);}
     case 'rseMatched':{const names=args(),hit=new Set<number>();for(const x of names)for(const i of chosen(x))hit.add(i);return list().filter(i=>hit.has(i));}
     default:throw Error('unknown function '+n.f);
    }
   }
  }
 };
 const truthy=(v:unknown)=>Array.isArray(v)?v.length>0:!!v;
 const scores=facts.map(()=>0);
 for(const r of rules.rules){
  if(!r.score&&!picked)continue;
  let list:number[];try{list=asList(ev(r.ast));}catch{continue;}
  for(const i of new Set(list)){scores[i]!+=r.score;if(picked&&r.name)(picked[i]??=[]).push(r.name);}
 }
 return scores;
}

/** AIOStreams' nSeScore: the score as a share of the best one in the list, 0–100 (negative = 0); none when nothing scored above 0. */
export function normalisedScores(scores:number[]):(number|undefined)[]{
 const max=Math.max(0,...scores);
 return scores.map(s=>max>0?Math.max(0,Math.min(100,Math.round(s/max*100))):undefined);
}
/** Indexes of the best `limit` streams: highest score first, the addon's own order between equal scores. */
export function rankOrder(scores:number[],limit:number):number[]{
 const order=scores.map((s,i)=>({s,i})).sort((a,b)=>b.s-a.s||a.i-b.i).map(x=>x.i);
 return limit>0?order.slice(0,limit):order;
}

// ------------------------------------------------------------------------------------------- the files
let current:RankRules|null=null,loadedAt=0,loading:Promise<void>|null=null;
const cacheFile=()=>process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..','stream-rank','english.json'):undefined;
function fromDisk(){
 const file=cacheFile();if(!file)return;
 try{const j=JSON.parse(readFileSync(file,'utf8'));const r=buildRules(j.expressions,j.regexes);if(r){current=r;loadedAt=Number(j.at)||0;}}catch{/* no cache yet */}
}
async function refresh(){
 try{
  const get=async(f:string)=>{const r=await publicFetch(BASE+f,{signal:AbortSignal.timeout(15000),maxBytes:2_000_000});if(!r.ok)throw Error(f+' '+r.status);return JSON.parse(await r.text());};
  const [expressions,regexes]=await Promise.all([get('expressions.json'),get('regexes.json')]);
  const r=buildRules(expressions,regexes);if(!r)throw Error('unreadable');
  current=r;loadedAt=Date.now();
  const file=cacheFile();if(file)try{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,JSON.stringify({at:loadedAt,expressions,regexes}));}catch{/* cache only */}
  console.log(JSON.stringify({event:'stream_rank_loaded',rules:r.rules.length,patterns:r.regexes.size}));
 }catch(e){console.warn(JSON.stringify({event:'stream_rank_load_failed',error:String((e as Error)?.message??e).slice(0,120)}));loadedAt=Date.now()-REFRESH_MS+600_000;/* try again in 10 min */}
}
/** The rules in hand (null until first read); a stale copy starts a background refresh. */
export function rankRules():RankRules|null{
 if(!current&&!loadedAt)fromDisk();
 if(Date.now()-loadedAt>REFRESH_MS&&!loading)loading=refresh().finally(()=>{loading=null;});
 return current;
}
/** The rules, waiting up to `ms` for a first read still on its way (the first listing after a restart). */
export async function rankRulesReady(ms=3000):Promise<RankRules|null>{
 const now=rankRules();if(now||!loading)return now;
 let timer:NodeJS.Timeout|undefined;
 await Promise.race([loading,new Promise(r=>{timer=setTimeout(r,ms);})]).finally(()=>clearTimeout(timer));
 return current;
}
// read at start (the cache on disk, then GitHub when stale), not on the first viewer's listing
if(!process.env.VITEST)rankRules();
/** Tests only. */
export function setRankRules(r:RankRules|null){current=r;loadedAt=r?Date.now():0;}
