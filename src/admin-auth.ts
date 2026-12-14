import {createHash,createHmac,randomBytes,scrypt,scryptSync,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {PrivateRecords} from './private-records.js';
import {adminStateDir} from './runtime-settings.js';
import {RequestIdentity,rateSubject} from './request-rate.js';
interface AuthConfig {username:string;passwordHash:string;sessionSecret:string}
interface Session {expires:number;csrf:string}
const WINDOW=15*60000,MAX_FAILURES=12,MAX_TRACKED=500,MAX_VERIFYING=4;
/** Wrong passwords from everyone together per WINDOW: holds even when every try comes from a new address. */
const MAX_TOTAL_FAILURES=40;
/** Past MAX_TOTAL_FAILURES the login slows down instead of closing: one password check per SLOW_GAP for everyone,
 * so a few attacker addresses cannot lock the operator out (brute force stays ~60 tries per WINDOW). */
const SLOW_GAP=15000;
const DUMMY_SALT=randomBytes(16),sha=(v:string)=>createHash('sha256').update(v).digest();
/** ADMIN_USERNAME and ADMIN_PASSWORD (6+ characters; the owner's choice since 2026-12-14, sign-ins stay rate limited): a sign-in for self-hosted servers without a hand-made auth.json.
 *  The password is hashed at start and never stored; the session key is derived from it, so sign-ins survive restarts
 *  and end when the password changes. An auth.json in the admin state directory takes precedence. */
export function envAdminAuth(env:NodeJS.ProcessEnv=process.env):AuthConfig|undefined{
 const username=env.ADMIN_USERNAME?.trim(),password=env.ADMIN_PASSWORD;
 if(!username||!password||password.length<6||username.length>100)return;
 const salt=randomBytes(16);
 return {username,passwordHash:salt.toString('hex')+':'+scryptSync(password,salt,64).toString('hex'),sessionSecret:scryptSync(password,'subsyncer-admin-session:'+username,32).toString('hex')};
}
export class AdminAuth {
 private config?:AuthConfig;private sessions:PrivateRecords<Session>;
 private attempts=new Map<string,{at:number;count:number}>();
 private failures:number[]=[];private lastSlow=0;
 /** Password hashing in flight, per client and overall. */
 private verifying=new Map<string,number>();private verifyingTotal=0;
 constructor(private secure:boolean,options?:AuthConfig,private clients=new RequestIdentity()){const dir=adminStateDir();try{this.config=options??(dir?JSON.parse(readFileSync(join(dir,'auth.json'),'utf8')):undefined);}catch{}if(!this.config&&!options)this.config=envAdminAuth();this.sessions=new PrivateRecords(dir?join(dir,'sessions'):undefined);setInterval(()=>{try{this.pruneSessions();}catch{}},3600000).unref();}
 get enabled(){return !!this.config&&/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(this.config.passwordHash)&&/^[a-f0-9]{64}$/.test(this.config.sessionSecret);}
 private sign(value:string){return createHmac('sha256',this.config!.sessionSecret).update(value).digest('base64url');}
 private cookieName(){return this.secure?'__Host-subsyncer-admin':'subsyncer-admin';}
 /** Expired sessions are removed on a timer rather than only when presented. */
 pruneSessions(now=Date.now()){for(const {id,value}of this.sessions.list())if(!(value.expires>now))this.sessions.delete(id);}
 session(req:IncomingMessage):Session|undefined {
  if(!this.enabled)return;
  const raw=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(this.cookieName()+'='))?.slice(this.cookieName().length+1);
  if(!raw)return;const [id,signature]=raw.split('.');if(!id||!signature||!/^[\w-]{32}$/.test(id))return;
  const expected=Buffer.from(this.sign(id)),actual=Buffer.from(signature);if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return;
  const session=this.sessions.get(id);if(!session||session.expires<=Date.now()){if(session)this.sessions.delete(id);return;}return session;
 }
 csrf(req:IncomingMessage){const s=this.session(req),header=req.headers['x-admin-csrf'];if(!s||typeof header!=='string')return false;const actual=Buffer.from(header),expected=Buffer.from(s.csrf);return actual.length===expected.length&&timingSafeEqual(actual,expected);}
 /** Track failures per client; when full, forget the oldest client that is not locked out (then the oldest overall). */
 private attempt(key:string,now:number){
  for(const [k,v]of this.attempts)if(now-v.at>WINDOW)this.attempts.delete(k);
  let attempt=this.attempts.get(key);
  if(!attempt||now-attempt.at>WINDOW){
   if(this.attempts.size>=MAX_TRACKED){let victim:string|undefined;for(const [k,v]of this.attempts)if(v.count<MAX_FAILURES){victim=k;break;}this.attempts.delete(victim??this.attempts.keys().next().value!);}
   attempt={at:now,count:0};this.attempts.set(key,attempt);
  }
  return attempt;
 }
 async login(req:IncomingMessage,res:ServerResponse,input:{username?:unknown;password?:unknown},trustAuthProxy=false){
  if(!this.enabled)throw Error('Admin login is not configured');
  const identity=trustAuthProxy&&typeof req.headers['remote-user']==='string'&&await this.clients.trustedPeer(req)?req.headers['remote-user']:undefined;
  // The client address bucket and the global slow-down always apply: a Remote-User header is only as good as the proxy
  // in front, and one passed through unchecked would otherwise let each guess pick a fresh bucket. The identity is one
  // more bucket on top, never a replacement.
  const now=Date.now(),keys=[rateSubject(await this.clients.address(req)),...(identity?['user:'+createHash('sha256').update(identity).digest('hex')]:[])];
  const attempts=keys.map(key=>this.attempt(key,now));
  this.failures=this.failures.filter(at=>now-at<WINDOW);
  let over=false;for(const attempt of attempts)if(++attempt.count>MAX_FAILURES)over=true;
  if(over||keys.some(key=>(this.verifying.get(key)??0)>=1)||this.verifyingTotal>=MAX_VERIFYING)return 'limited';
  if(!input||typeof input!=='object'||typeof input.username!=='string'||typeof input.password!=='string'||input.password.length>512||input.username.length>512)return 'invalid';
  if(this.failures.length>=MAX_TOTAL_FAILURES){if(now-this.lastSlow<SLOW_GAP)return 'limited';this.lastSlow=now;}
  const [salt,hash]=this.config!.passwordHash.split(':');
  const userOk=timingSafeEqual(sha(input.username),sha(this.config!.username));
  for(const key of keys)this.verifying.set(key,(this.verifying.get(key)??0)+1);this.verifyingTotal++;let actual:Buffer;
  // The password is always hashed (with a throwaway salt for an unknown user) so timing does not reveal the username.
  try{actual=await new Promise<Buffer>((resolve,reject)=>scrypt(input.password as string,userOk?Buffer.from(salt!,'hex'):DUMMY_SALT,64,(err,key)=>err?reject(err):resolve(key)));}
  finally{this.verifyingTotal--;for(const key of keys){const n=(this.verifying.get(key)??1)-1;if(n>0)this.verifying.set(key,n);else this.verifying.delete(key);}}
  if(!timingSafeEqual(actual,Buffer.from(hash!,'hex'))||!userOk){this.failures.push(now);return 'invalid';}
  for(const key of keys)this.attempts.delete(key);const id=randomBytes(24).toString('base64url'),session={expires:now+8*3600000,csrf:randomBytes(24).toString('base64url')};
  this.sessions.put(id,session);res.setHeader('Set-Cookie',this.cookieName()+'='+id+'.'+this.sign(id)+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800'+(this.secure?'; Secure':''));return 'ok';
 }
 logout(req:IncomingMessage,res:ServerResponse){const raw=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(this.cookieName()+'='))?.slice(this.cookieName().length+1),id=raw?.split('.')[0];if(id&&/^[\w-]{32}$/.test(id))this.sessions.delete(id);res.setHeader('Set-Cookie',this.cookieName()+'=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(this.secure?'; Secure':''));}
 username(){return this.config?.username;}
}
