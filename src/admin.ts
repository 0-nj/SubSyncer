import {readJsonBody} from './request-body.js';
import {createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {readdirSync,readFileSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import type {Config} from './config.js';
import type {UserConfigStore} from './user-config.js';
import type {AISubtitleHTTP} from './ai-http.js';
import type {SharedSyncLibrary} from './shared-sync.js';
import {PrivateRecords} from './private-records.js';
import {AdminAuth} from './admin-auth.js';
import {AdminTelemetry} from './admin-telemetry.js';
import {adminUserId} from './admin-id.js';
import {adminStateDir,aioServerDraft,runtimeSettings,saveRuntimeSettings,selfHostLocked,SELF_HOST_SERVICES} from './runtime-settings.js';
import {checkWebdav,webdavConfig} from './video-sync/webdav.js';
import {aioLogsConfig,checkAioLogs} from './video-sync/aio-logs.js';
import {adminPage} from './admin-page.js';
import {adMemory} from './shift/ad-memory.js';
import type {SubtitleRequests} from './subtitle-requests.js';
import type {AIShareReceiver,AIShareSender} from './ai/share.js';

/** Every install's saved keys, passwords and addon links, hidden from the admin snapshot. A replaceAll per value on every
 *  string took 25 s+ with ~1000 installs (the dashboard sat on Overview until it loaded), so values are grouped by their
 *  first characters and each string is scanned once. */
const SECRET_PREFIX=4;
type Secrets=Map<string,string[]>;
function secretMatcher(values:string[]):Secrets{const byPrefix:Secrets=new Map();
 for(const value of [...new Set(values)].filter(v=>v.length>=SECRET_PREFIX).sort((a,b)=>b.length-a.length)){const key=value.slice(0,SECRET_PREFIX),list=byPrefix.get(key);if(list)list.push(value);else byPrefix.set(key,[value]);}
 return byPrefix;}

interface AdminDependencies {share?:{sender:AIShareSender;receiver:AIShareReceiver};support?:{lookup(code:string):unknown;listInstall(install:string):Array<Record<string,any>>};websiteSyncs?:()=>Array<{id:string;value:any}>;removeWebsiteSync?:(id:string)=>boolean;invalidateSyncBody?:(body:string)=>void;invalidateSync?:(key:string)=>void;users?:UserConfigStore;ai:AISubtitleHTTP;syncLibrary?:SharedSyncLibrary;requests?:SubtitleRequests;telemetry:AdminTelemetry;auth?:AdminAuth}
export class AdminHTTP {
 private auth:AdminAuth;
 constructor(private base:Config,private deps:AdminDependencies){this.auth=deps.auth??new AdminAuth(base.publicUrl.startsWith('https:'));}
 private send(res:ServerResponse,status:number,value:unknown,type='application/json'){
  res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; img-src 'self' https://image.tmdb.org; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});res.end(typeof value==='string'?value:JSON.stringify(value));
 }
 private body(req:IncomingMessage){return readJsonBody(req,16384);}
 private sameOrigin(req:IncomingMessage){return !req.headers.origin||[this.base.publicUrl,'https://'+req.headers.host,'http://'+req.headers.host].includes(req.headers.origin);}
 private rows(path:string):Array<{id:string;value:any}>{if(!existsSync(path))return [];return new PrivateRecords<any>(path).list();}
 private stateRoot(){return process.env.CONFIG_DIR?join(process.env.CONFIG_DIR,'..'):adminStateDir()?join(adminStateDir()!,'..'):undefined;}
 private redact(value:unknown,secrets:Secrets){const text=String(value??'').replace(/https?:\/\/\S+/gi,'[link hidden]');if(!secrets.size)return text.slice(0,1000);
  // One pass over the text: at each position only the saved values starting with these 4 characters are tried, longest first.
  let out='',last=0;for(let i=0;i+SECRET_PREFIX<=text.length;){const hit=secrets.get(text.slice(i,i+SECRET_PREFIX))?.find(secret=>text.startsWith(secret,i));if(hit){out+=text.slice(last,i)+'[redacted]';i+=hit.length;last=i;}else i++;}
  return (out+text.slice(last)).slice(0,1000);}
 private artifacts(secrets:Secrets){const dir=process.env.AI_CACHE_DIR??(this.stateRoot()?join(this.stateRoot()!,'ai-subtitles'):undefined);if(!dir||!existsSync(dir))return [];
  return readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)).flatMap(file=>{try{const a=JSON.parse(readFileSync(join(dir,file),'utf8'));if(!/^[\w-]{32}$/.test(a.id))return [];return[{id:a.id,title:this.redact(a.metadata?.title||a.metadata?.mediaId,secrets),mediaId:a.metadata?.mediaId?this.redact(a.metadata.mediaId,secrets):undefined,type:a.metadata?.mediaType,release:this.redact(a.metadata?.release,secrets),provider:a.provider,model:this.redact(a.model,secrets),public:!!a.public,upload:a.metadata?.source==='upload',...(a.metadata?.source==='network'?{network:true,sharedBy:this.deps.share?.receiver.serverOf(a.id)}:{}),...(a.public?(({reports,hidden})=>({reports,hidden}))(this.deps.ai.adminReportStatus(a.id)):{}),createdAt:a.createdAt,cues:a.cueCount,bytes:statSync(join(dir,file)).size}];}catch{return [];}}).sort((a,b)=>b.createdAt-a.createdAt);
 }
 async snapshot(){
  const root=this.stateRoot(),secrets=secretMatcher(this.deps.users?.adminCredentials()??[]),settings=runtimeSettings(),events=this.deps.telemetry.list().map(e=>({...e,kind:this.redact(e.kind,secrets),mediaId:e.mediaId?this.redact(e.mediaId,secrets):undefined,provider:e.provider?this.redact(e.provider,secrets):undefined,code:e.code?this.redact(e.code,secrets):undefined}));
  const translations=root?this.rows(join(root,'activity','jobs')):[],syncRows=this.websiteSyncs(),feedback=root?this.rows(join(root,'feedback')):[];
  const jobs=translations.map(({id,value:j})=>({id,kind:'translation',userId:adminUserId(j.owner||''),title:this.redact(j.metadata?.title||j.metadata?.mediaId,secrets),mediaId:j.metadata?.mediaId?this.redact(j.metadata.mediaId,secrets):undefined,status:j.status||'offered',createdAt:j.createdAt,updatedAt:j.updatedAt,progress:j.progress?{completed:j.progress.completed,total:j.progress.total}:undefined,error:this.redact(j.error,secrets)}));
  const syncs=syncRows.map(({id,value:j})=>({id,kind:'sync',userId:adminUserId(j.owner||''),mediaId:j.mediaId,status:j.status,createdAt:j.createdAt,corrected:j.result?.corrected,cacheHit:j.result?.cacheHit,offset:j.result?.offset,rate:j.result?.rate,error:this.redact(j.error,secrets)}));
  const users=(this.deps.users?.adminUsers()??[]).map(user=>{
    const own=[...jobs,...syncs].filter(j=>j.userId===user.id),activity=events.filter(e=>e.userId===user.id);
    return {...user,lastActiveAt:Math.max(0,...activity.map(e=>e.at),...own.map(j=>j.createdAt||0)),subtitleRequests:activity.filter(e=>e.kind==='subtitle_request').length,translations:own.filter(j=>j.kind==='translation'&&j.status!=='offered').length,syncAttempts:own.filter(j=>j.kind==='sync').length};
  }).sort((a,b)=>b.lastActiveAt-a.lastActiveAt);
  const artifacts=this.artifacts(secrets),shared=(this.deps.syncLibrary?.all()??[]).map(f=>({id:f.id,mediaId:f.mediaId,type:f.mediaType,release:this.redact(f.release,secrets),agreement:f.agreement,createdAt:f.createdAt,bytes:f.bytes})).sort((a,b)=>b.createdAt-a.createdAt);
  const identities=new Set((this.deps.syncLibrary?.all()??[]).map(f=>f.mediaId+':'+f.contentHash));
  for(const {id,value:j}of syncRows){if(j.status!=='completed'||!j.result?.body)continue;const identity=j.mediaId+':'+createHash('sha256').update(j.result.body).digest('hex');if(identities.has(identity))continue;identities.add(identity);shared.push({id,mediaId:j.mediaId,type:j.mediaType,release:'Website sync',agreement:0,createdAt:j.createdAt,bytes:Buffer.byteLength(j.result.body)});}
  const reports=feedback.map(({id,value:r})=>({id,userId:adminUserId(r.owner||''),subtitleId:r.subtitleId,title:artifacts.find(a=>a.id===r.subtitleId)?.title||r.subtitleId,kind:r.kind,message:this.redact(r.message,secrets),createdAt:r.createdAt,status:r.status||'open'})).sort((a,b)=>b.createdAt-a.createdAt);
  const usage=this.deps.users?.usageStats?.()??null;
  return {version:JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version,settings,selfHostServices:SELF_HOST_SERVICES,
   // Active / new from the install-usage store (every install's last use); the recent-events list is only a fallback.
   summary:{registered:users.length,active24h:usage?.active24h??users.filter(u=>u.lastActiveAt>=Date.now()-86400000).length,active7d:usage?.active7d,active30d:usage?.active30d,new24h:usage?.new24h,new7d:usage?.new7d,aiSubtitles:artifacts.length,syncedSubtitles:shared.length,successfulSyncs:syncs.filter(s=>s.status==='completed').length,openReports:reports.filter(r=>r.status==='open').length,pendingUploads:artifacts.filter(a=>!a.public&&a.mediaId).length,runningJobs:jobs.filter(j=>j.status==='running'||j.status==='queued').length,cacheBytes:artifacts.reduce((n,a)=>n+a.bytes,0)+shared.reduce((n,a)=>n+a.bytes,0)},
   // AI sharing: this server's sending status, and (on the hub) the servers that send here.
   ...(this.deps.share?{aiShare:this.deps.share.sender.status(),...(process.env.AI_SHARE_RECEIVE?.trim().toLowerCase()==='true'?{shareServers:this.deps.share.receiver.list()}:{})}:{}),
   ads:{...adMemory().stats(),suspects:adMemory().suspectList(),learned:adMemory().learnedList(),ai:adMemory().aiList(),manual:adMemory().manualList(),hub:adMemory().hubList(),
    ...(this.deps.share&&process.env.AI_SHARE_RECEIVE?.trim().toLowerCase()==='true'?{shared:this.deps.share.receiver.adList()}:{})},
   users,artifacts,shared,reports,requests:this.deps.requests?.adminList()??[],activity:[...jobs,...syncs].sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)),events};
 }
 private deleteSharedSync(id:string){
  const file=this.deps.syncLibrary?.get(id);if(!file)return false;
  for(const row of this.websiteSyncs())if(row.value.mediaId===file.mediaId&&row.value.result?.body===file.body)this.deleteWebsiteSync(row.id);
  this.deps.invalidateSyncBody?.(file.body);
  return this.deps.syncLibrary!.delete(id);
 }
 private deleteWebsiteSync(id:string){
  if(this.deps.removeWebsiteSync)return this.deps.removeWebsiteSync(id);
  if(!/^[\w-]{32}$/.test(id))return false;const root=this.stateRoot();if(!root)return false;
  const records=new PrivateRecords<any>(join(root,'sync-activity')),row=records.get(id);if(!row?.result?.body)return false;
  const body=row.result.body;records.put(id,{...row,result:undefined,error:'Cached SRT removed by administrator'});
  const directory=join(root,'video-timing','results');if(existsSync(directory))for(const file of readdirSync(directory).filter(f=>/^[a-f0-9]{64}\.json$/.test(f))){try{const value=JSON.parse(readFileSync(join(directory,file),'utf8'));if(value.value?.body===body)this.deps.invalidateSync?.(file.slice(0,-5));}catch{}}
  return true;
 }
 private websiteSyncs(){const root=this.stateRoot();return this.deps.websiteSyncs?.()??(root?this.rows(join(root,'sync-activity')):[]);}
 async handle(req:IncomingMessage,res:ServerResponse,url:URL):Promise<boolean>{
  if(!url.pathname.startsWith('/admin'))return false;
  const path=url.pathname.replace(/\/$/,'');
  try{
   if(path==='/admin/login'&&req.method==='GET'){this.send(res,200,adminPage(true),'text/html');return true;}
   if(path==='/admin/api/login'&&req.method==='POST'){
    if(!this.sameOrigin(req)){this.send(res,403,{err:'Invalid origin'});return true;}
    const result=await this.auth.login(req,res,await this.body(req),this.base.trustAuthProxy);this.send(res,result==='ok'?200:result==='limited'?429:401,result==='ok'?{ok:true}:{err:result==='limited'?'Too many login attempts. Try again later.':'Incorrect username or password'});return true;
   }
   const session=this.auth.session(req);
   if(!session){if(path==='/admin'){res.writeHead(303,{Location:'/admin/login','Cache-Control':'no-store'});res.end();}else this.send(res,401,{err:'Admin login required'});return true;}
   if(path==='/admin'&&req.method==='GET'){this.send(res,200,adminPage(false),'text/html');return true;}
   if(path==='/admin/api/session'&&req.method==='GET'){this.send(res,200,{username:this.auth.username(),csrf:session.csrf});return true;}
   if(path==='/admin/api/snapshot'&&req.method==='GET'){this.send(res,200,await this.snapshot());return true;}
   // Support code lookup (kept 24 hours): report, settings at that moment (no keys), per-source results and logged problems.
   // One install's codes of the last 24 hours, for users who send no code or the wrong one.
   if(path==='/admin/api/support'&&req.method==='GET'&&url.searchParams.has('install')){const install=(url.searchParams.get('install')??'').trim().toLowerCase();
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(install)){this.send(res,400,{err:'Invalid install id'});return true;}
    const codes=(this.deps.support?.listInstall(install)??[]).map(r=>({supportCode:r.supportCode,at:r.at,event:r.event,mediaId:r.mediaId,client:r.client,timingStatus:r.timingStatus,returned:r.returned,failureReason:r.failureReason,
     failedSources:(r.sources??[]).filter((s:any)=>s.status==='error').map((s:any)=>s.name),failedChecks:(r.checks??[]).length,problems:(r.trail??[]).length,error:r.selection?.error}));
    this.send(res,200,{install,codes});return true;}
   if(path==='/admin/api/support'&&req.method==='GET'){const code=(url.searchParams.get('code')??'').trim().toUpperCase();
    if(!/^SS-[0-9A-F]{16}$/.test(code)){this.send(res,400,{err:'Invalid support code. It looks like SS- and 16 letters or digits.'});return true;}
    const found=this.deps.support?.lookup(code);this.send(res,found?200:404,found?{report:found}:{err:'Support code not found. Codes are kept for 24 hours.'});return true;}
   if(req.method!=='POST'){this.send(res,404,{err:'Not found'});return true;}
   if(!this.sameOrigin(req)||!this.auth.csrf(req)){this.send(res,403,{err:'Refresh the dashboard and try again'});return true;}
   const body=await this.body(req);
   if(path==='/admin/api/logout'){this.auth.logout(req,res);this.send(res,200,{ok:true});return true;}
   if(path==='/admin/api/aiostreams-test'){
    if(selfHostLocked())throw Error('Self-host features are locked on this server (SELF_HOST_FEATURES=false)');
    // The typed boxes (not yet saved) when sent; otherwise what is in use.
    const draft=body&&typeof body==='object'&&'aiostreams' in (body as object)?aioServerDraft((body as {aiostreams:unknown}).aiostreams):undefined;
    const [webdav,logs]=await Promise.all([checkWebdav(webdavConfig(draft)),checkAioLogs(aioLogsConfig(draft))]);this.send(res,200,{webdav,logs});return true;
   }
   if(path==='/admin/api/settings'){const settings=saveRuntimeSettings(body);this.deps.telemetry.record({kind:'admin_settings_changed'});this.send(res,200,{settings});return true;}
   if(path==='/admin/api/user'){
    const users=this.deps.users?.adminUsers()??[],user=users.find(u=>u.id===body.id);if(!user||typeof body.disabled!=='boolean')throw Error('Choose a registered installation');
    const ids=new Set(runtimeSettings().disabledUsers);if(body.disabled)ids.add(user.id);else ids.delete(user.id);saveRuntimeSettings({disabledUsers:[...ids]});this.deps.telemetry.record({kind:body.disabled?'admin_user_disabled':'admin_user_enabled',userId:user.id});this.send(res,200,{ok:true});return true;
   }
   if(path==='/admin/api/report'){
    if(!/^[a-f0-9]{64}$/.test(body.id)||!['resolved','dismissed','open'].includes(body.status))throw Error('Choose a report and status');
    const root=this.stateRoot();if(!root)throw Error('Reports are unavailable');const records=new PrivateRecords<any>(join(root,'feedback')),record=records.get(body.id);if(!record)throw Error('Report not found');records.put(body.id,{...record,status:body.status});this.deps.telemetry.record({kind:'admin_report_'+body.status});this.send(res,200,{ok:true});return true;
   }
   if(path==='/admin/api/ad-line'){
    if(typeof body.text!=='string'||!['block','allow','clear'].includes(body.action))throw Error('Choose a line and block, allow or clear');
    if(!adMemory().decide(body.text,body.action))throw Error('This line is empty');
    this.deps.telemetry.record({kind:'admin_ad_line_'+body.action});this.send(res,200,{ok:true});return true;
   }
   if(path==='/admin/api/request'){
    if(body.action!=='delete'||typeof body.id!=='string')throw Error('Choose a subtitle request');
    if(!this.deps.requests?.adminDelete(body.id))throw Error('Subtitle request not found');
    this.deps.telemetry.record({kind:'admin_subtitle_request_deleted'});this.send(res,200,{ok:true});return true;
   }
   if(path==='/admin/api/ai-share-server'){
    if(typeof body.id!=='string'||!this.deps.share?.receiver.update(body.id,{autoApprove:body.autoApprove,blocked:body.blocked}))throw Error('Choose a sharing server');
    this.deps.telemetry.record({kind:'admin_ai_share_server'});this.send(res,200,{ok:true});return true;
   }
   if(path==='/admin/api/ai-share-reset'){if(!this.deps.share)throw Error('Choose a sharing server');this.deps.share.sender.reset();this.send(res,200,{ok:true});return true;}
   if(path==='/admin/api/ai-publish'){if(typeof body.id!=='string')throw Error('Choose a cached subtitle');await this.deps.ai.adminPublishArtifact(body.id);this.deps.telemetry.record({kind:'admin_ai_published'});this.send(res,200,{ok:true});return true;}
   if(path==='/admin/api/ai-reports'){if(body.action!=='clear'||typeof body.id!=='string'||!this.deps.ai.adminClearReports(body.id))throw Error('Report not found');this.deps.telemetry.record({kind:'admin_ai_reports_cleared'});this.send(res,200,{ok:true});return true;}
   if(path==='/admin/api/job'){this.deps.ai.adminJobAction(String(body.id),String(body.action));this.deps.telemetry.record({kind:'admin_job_'+body.action});this.send(res,200,{ok:true});return true;}
   if(path==='/admin/api/cache'){
    const removed=body.kind==='ai'?await this.deps.ai.adminDeleteArtifact(String(body.id)):body.kind==='sync'?this.deleteSharedSync(String(body.id)):body.kind==='website'?this.deleteWebsiteSync(String(body.id)):false;
    if(!removed)throw Error('Cached subtitle not found');this.deps.telemetry.record({kind:'admin_cache_removed'});this.send(res,200,{ok:true});return true;
   }
   this.send(res,404,{err:'Not found'});return true;
  }catch(error){const known=error instanceof Error?error.message:'';this.send(res,400,{err:/^(?:Choose|Unknown setting|Invalid|Send|Job|Report|Cached|Subtitle request|Installation|Persistent|Admin login|Request too large|[a-zA-Z]+ must be)/.test(known)?known:'Admin action failed. Try again.'});return true;}
 }
}
