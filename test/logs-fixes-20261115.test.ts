/** Fixes from the production log and subtitle-cache review of 2026-11-15, and "one subtitle source is enough" in setup. */
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {stripAds} from '../src/shift/ads.js';
import {loadConfig} from '../src/config.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {searchProblem} from '../src/providers.js';
import {ProviderError} from '../src/provider-error.js';

afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

const cue=(n:number,at:number,text:string)=>{
  const t=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
  return `${n}\n${t(at)} --> ${t(at+2)}\n${text}`;
};
/** A 24-minute episode: dialogue throughout, the given cues in place. */
const episode=(extra:Array<[number,string]>)=>{
  const rows:Array<[number,string]>=[[3,'Cold open.'],[300,'Middle of the show.'],[700,'Still here.'],[1440,'Last line.'],...extra];
  return rows.sort((a,b)=>a[0]-b[0]).map(([at,text],i)=>cue(i+1,at,text)).join('\n\n')+'\n';
};

describe('credits and banners that got through the filter',()=>{
  it('removes the whole OpenSubtitles VIP banner at the start and at the end',()=>{
    const banner='ادعمنا وكن عضوا VIP\nلإزالة جميع الإعلانات من www.OpenSubtitles.org';
    const out=stripAds(episode([[6,banner],[1500,banner]]));
    expect(out.content).not.toMatch(/VIP|OpenSubtitles/);expect(out.content).toContain('Last line.');
  });
  it.each([
    [200,'<font color="#ffff00"> Synced by: George Samir Gerges'],[140,'~ Addic7ed.com ~'],[230,'manga-sekai.com'],
    [200,'Www.Suzaku-V.Info :زورونا للمزيد من أعمالنا'],[150,'<b>زوروني بالمدونة الخاصة بترجماتي'],[2,'{\\an9}H-fansubs.com || #Hotaka@irc.Rizon.net'],
    [60,'اتصل بـ www.OpenSubtitles.org اليوم'],[400,'Sato :تدقيق'],[400,'@Shadow95subs :تويتر'],[400,'CAPA & جوج :ترجمة وتدقيق'],
    [400,'MAX PAiN .قام بالترجمة: مــحــمــد ع.أ'],[400,'مع جزيل الشكر للمترجم الأصلي ومن قام بمراجعة الترجمة وتعديلها'],
    [400,'AsiaWorldTeam الترجمة مقدمة من فريق'],[400,'|| ترجمة (Copyright) وائل ممدوح ||'],[400,'Aimad Beddouza ترجمة عماد بدوزة'],
    [400,'WEB-DL resynced by lonewolf'],[400,'Time Modification : ضبط التوقيت'],[400,'yabai95.wordpress.com :مدوّنتا'],[400,'النص: yetts.net'],
    [400,'مراجعة نهائية وتعديل : ZeRy3a'],[400,'تعديل ومزامنة التوقيت : مصطفى نجم - المحامى'],[400,'Edited By: Jalal_317'],
  ] as Array<[number,string]>)('removes %is: %s',(at,line)=>{
    const out=stripAds(episode([[at,line]]));
    expect(out.removed).toBe(1);expect(out.content).toContain('Middle of the show.');
  });
  it('keeps the dialogue that shares a cue with a site line',()=>{
    const out=stripAds(episode([[7,'‫ArabicSubs.com الفهرس العربي الأكبر‬\n‫أي نوع من الأماكن هذا؟‬']]));
    expect(out.content).not.toContain('ArabicSubs');expect(out.content).toContain('أي نوع من الأماكن هذا؟');
  });
  it('takes what is left of a banner card at the start: "Presents", a decorated name',()=>{
    const out=stripAds(episode([[0,'www.dvd4arab.com\nPresents'],[9,'<b>تمّ التعديل وإضافة التترات الناقصة وترجمة الأغاني بواسطة\n^X^  Yasser Asa\'ad (Mr. Joker) - ياسر أسعد  ^X^']]));
    expect(out.content).not.toMatch(/dvd4arab|Presents|Yasser|التترات/);expect(out.content).toContain('Cold open.');
  });
  it('still removes a whole signed card mid-film once its heading is taken first',()=>{
    const out=stripAds(episode([[540,'<font color="Silver" size=24>تـمت الترجمة بـواسطة</font>\n{\\c&H000000&}Mesho_Kimi & KiLLeR SpIDeR\n"مشاهدة مُمتعة"']]));
    expect(out.content).not.toMatch(/Mesho|KiLLeR|ممتعة|مُمتعة/);
  });
  it.each([
    'Synced by the time we land.','I saw it on Facebook before I did.','X.com, this is Julie.','Come on','Presents',
    'هل اشتركت بمسابقة؟','I brought a translation book','ترجمة الحقائق لشفرة مورس','لقد قمت بتوقيت ذلك.',
  ])('keeps dialogue: %s',line=>{
    const out=stripAds(episode([[400,line]]));
    expect(out.removed).toBe(0);
  });
  it('keeps short dialogue next to a banner when it is not a card word',()=>{
    const out=stripAds(episode([[5,'www.OpenSubtitles.org\nCome on']]));
    expect(out.content).toContain('Come on');expect(out.content).not.toContain('OpenSubtitles');
  });
});

describe('what the user is told about a failed source search',()=>{
  it.each([
    ['Wyzie',new ProviderError(404),'Wyzie has nothing for this title'],
    ['Wyzie',new ProviderError(429),'Wyzie is busy (rate limited); try again in a few minutes'],
    ['SubSource',new ProviderError(401),'SubSource rejected the key; check it in setup'],
    ['SubDL',new ProviderError(502),'SubDL is down right now; try again later'],
    ['SubDL',Object.assign(Error('The operation was aborted due to timeout'),{name:'AbortError'}),'SubDL search timed out'],
    ['Subtitle Cat',Error('read ECONNRESET'),'Subtitle Cat could not be reached; try again later'],
    ['Subtitle Cat',Error('Subtitle Cat title lookup unavailable'),'Subtitle Cat unavailable right now; try again later'],
    ['OpenSubtitles',Error('Bad answer'),'OpenSubtitles unavailable; check credentials or quota'],
  ] as Array<[string,unknown,string]>)('%s: %s',(name,error,want)=>{
    expect(name+searchProblem(name,error)).toBe(want);
  });
});

describe('TorBox polling',()=>{
  it('does not poll again for ten seconds when the player switches to another file of the same title',async()=>{
    vi.useFakeTimers();
    const files=vi.fn(async()=>[]);
    const s=new VideoTimingService({findFiles:files});
    const config={...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'title-key'};
    const first=s.prepare(config,{filename:'Film.2160p.mkv',videoSize:1000},'movie','tt7');await vi.advanceTimersByTimeAsync(11000);await first;
    const polls=files.mock.calls.length;expect(polls).toBeGreaterThan(2);
    const second=s.prepare(config,{filename:'Film.1080p.mkv',videoSize:2000},'movie','tt7');await vi.advanceTimersByTimeAsync(11000);await second;
    expect(files.mock.calls.length).toBe(polls+1);
    const other=s.prepare(config,{filename:'Other.mkv',videoSize:3000},'movie','tt8');await vi.advanceTimersByTimeAsync(11000);await other;
    expect(files.mock.calls.length).toBeGreaterThan(polls+2);
  });
});

describe('setup: one subtitle source is enough',()=>{
  const script=readFileSync(new URL('../assets/ui/live-checks.js',import.meta.url),'utf8');
  class Element {
    value='';type='text';dataset:Record<string,string>={};className='';textContent='';placeholder='';hidden=false;disabled=false;
    children:Element[]=[];listeners:Record<string,()=>void>={};
    addEventListener(name:string,callback:()=>void){this.listeners[name]=callback;}
    setAttribute(){} closest(){return this;} after(){}
    append(...children:Element[]){this.children.push(...children);}
    querySelector(selector:string){return this.children.find(child=>child.className.split(' ').includes(selector.slice(1)))!;}
  }
  function setup(){
    const ids=['subdl-key','subsource-key','wyzie-key','opensubtitles-key','os-username','os-password','account'];
    const inputs=Object.fromEntries(ids.map(id=>[id,new Element()])),created:Element[]=[];
    const fetcher=vi.fn(async(_url:string,init:{body:string})=>{const body=JSON.parse(init.body);return Response.json({kind:body.kind,valid:true});});
    const context={
      window:{SubSyncerUI:{locale:'en',setToken(){}}},
      document:{getElementById:(id:string)=>inputs[id]??null,querySelector:(selector:string)=>created.find(el=>selector===`[data-check-for="${el.dataset.checkFor}"]`),
        createElement:()=>{const el=new Element();created.push(el);return el;},addEventListener(){}},
      collect:()=>({subdlApiKey:inputs['subdl-key']!.value,subsourceApiKey:inputs['subsource-key']!.value,wyzieApiKey:inputs['wyzie-key']!.value}),
      fetch:fetcher,AbortSignal,addEventListener(){},removeEventListener(){},dispatchEvent(){},CustomEvent:class{},queueMicrotask,setTimeout,clearTimeout,
    };
    runInNewContext(script,context);
    const checks=(context.window as unknown as {SubSyncerChecks:{ready:(s?:string)=>boolean;problems:()=>Array<{name:string;reason:string}>;state:(n:string)=>string}}).SubSyncerChecks;
    const press=async(name:string)=>{created.find(el=>el.dataset.checkFor===name)!.querySelector('.check-test').listeners.click!();await new Promise<void>(r=>setImmediate(r));};
    return {inputs,checks,press};
  }
  it('lets an install with no key through (built-in sources), and one green source while the others stay empty',async()=>{
    const ui=setup();
    ui.checks.ready('sources');await Promise.resolve(); // the first look marks the untouched fields seen
    expect(ui.checks.ready('sources')).toBe(true);
    expect(ui.checks.problems()).toEqual([]);
    ui.inputs['subsource-key']!.value='one-key';ui.inputs['subsource-key']!.listeners.input!();
    await ui.press('subsource');
    expect(ui.checks.state('subsource')).toBe('valid');
    expect(ui.checks.ready('sources')).toBe(true);expect(ui.checks.problems()).toEqual([]);
  });
  it('still blocks a second source that is filled in but not tested',async()=>{
    const ui=setup();
    ui.inputs['subsource-key']!.value='one-key';ui.inputs['subsource-key']!.listeners.input!();await ui.press('subsource');
    ui.inputs['subdl-key']!.value='typed';ui.inputs['subdl-key']!.listeners.input!();
    expect(ui.checks.ready('sources')).toBe(false);expect(ui.checks.problems().map(p=>p.name)).toEqual(['subdl']);
  });
});

describe('credit lines match any name, not only exact names',()=>{
  it.each([
    'synced by moob','Synced by hdis','Synced by Ahmed Ali Hassan','synced by moob & hdis','Synced by moob, hdis & kr','Synced and corrected by moob & hdis',
    'Ripped by moob & hdis','Translated By Ahmed Ali Hassan','Subtitles by moob & hdis','Subtitled by moob','Corrected by moob','Corrections by moob & hdis',
    'Edited by moob','Encoded by moob & hdis','Captioned by Ahmed Ali Hassan','Transcript by moob','Re-synced by moob & hdis','Sync by moob / hdis',
    'Synchronized by Ahmed Ali Hassan','Ripped & synced by moob & hdis','Subs by moob','- Colored HI by GoldBerg_44',
    'ترجمة: محمد & علي','ترجمة: محمد علي حسن و أحمد سعيد','ترجمة: محمد، علي، حسن','تعديل التوقيت: محمد علي','مزامنة: محمد علي','مزامنة بواسطة محمد علي',
    'تدقيق: محمد علي','مراجعة: محمد علي','ترجمة إلى اللغة التركية و','التزامن ufukbaba','ضبط التوقيت: Someone','SYNCED BY MOOB','Subtitles by Someone',
  ])('removes mid-film and at the edges: %s',line=>{
    expect(stripAds(episode([[500,line]])).removed).toBe(1);expect(stripAds(episode([[100,line]])).removed).toBe(1);
  });
  it.each([
    'Synced by tomorrow','Synced by the time we land.','Translated by Google, it means hello.','Edited by me','Edited by my sister.','Corrected by hand',
    'Subtitles by default','Ripped by a bear','Ripped by wolves!','Translated by someone','Encoded by the machine','Synced by noon?','Ripped by force',
    'Ripped by experts','Captioned by volunteers.','Edited by Tuesday','taken from you...','ترجمة هذه الرسالة صعبة','مراجعة: لاحقًا','تدقيق الحسابات غدًا',
    'ترجمة إلى اللغة الإنجليزية من فضلك.','التزامن مهم جدا',
  ])('keeps dialogue anywhere: %s',line=>{
    expect(stripAds(episode([[500,line]])).removed).toBe(0);expect(stripAds(episode([[100,line]])).removed).toBe(0);
  });
  // Translated / corrected / edited by a plain capitalised name reads as speech mid-film (2026-11-19 review:
  // "Corrected by Dad", "Edited by Maxwell Perkins"); near the edges a translator's name still goes.
  it.each(['Translated by Ahmed Ali Hassan','Edited by Maxwell Perkins','Corrected by Dad'])('keeps %s mid-film',line=>{
    expect(stripAds(episode([[500,line]])).removed).toBe(0);
  });
  it('removes a translator with a plain name near the edges',()=>{
    expect(stripAds(episode([[100,'Translated by Ahmed Ali Hassan']])).removed).toBe(1);
  });
});
