/** Fixes from the production log and subtitle-cache review of 2026-11-13. */
import {afterEach,describe,expect,it,vi} from 'vitest';
import {stripAds} from '../src/shift/ads.js';
import {parseAISubtitles} from '../src/ai/subtitles.js';
import {pickSubtitle} from '../src/archive.js';
import {loadConfig} from '../src/config.js';
import {VideoTimingService} from '../src/video-sync/service.js';
import {findVideoFiles} from '../src/video-sync/sources.js';

afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

const cue=(n:number,at:number,text:string)=>{
  const t=(s:number)=>`${String(Math.floor(s/3600)).padStart(2,'0')}:${String(Math.floor(s/60)%60).padStart(2,'0')}:${String(s%60).padStart(2,'0')},000`;
  return `${n}\n${t(at)} --> ${t(at+2)}\n${text}`;
};
/** A 22-minute episode: dialogue throughout, the given cues in place. */
const episode=(extra:Array<[number,string]>)=>{
  const rows:Array<[number,string]>=[[5,'Cold open.'],[300,'Middle of the show.'],[700,'Still here.'],[1300,'Last line.'],...extra];
  return rows.sort((a,b)=>a[0]-b[0]).map(([at,text],i)=>cue(i+1,at,text)).join('\n\n')+'\n';
};

describe('credits that got through the filter',()=>{
  it('removes the tvsubtitles.net banner cue with a one-digit time field',()=>{
    const file=episode([])+'\n9999\n00:00:0,500 --> 00:00:2,00\n<font color="#ffff00" size=14>www.tvsubtitles.net</font>\n';
    const out=stripAds(file);
    expect(out.content).not.toContain('tvsubtitles');expect(out.content).toContain('Last line.');
  });
  it('removes a translator card after a cold open, with the show title and page name on it',()=>{
    const card='<font color="pink">Brooklyn Nine Nine</font>\n<font color="Violet">Translated by  KhaLeD OrFhLe  </font>\n<font color="pink">like my page on facebook: </font>\n<font color="Violet">khaled orfhle subs</font>';
    const out=stripAds(episode([[81,card]]));
    expect(out.content).not.toMatch(/KhaLeD|facebook|Brooklyn|orfhle/);expect(out.content).toContain('Cold open.');
  });
  it.each([
    'ترجمات: وسائل الإعلام بيكسلوجيك','الترجمات (الإنجليزية SDH): الوسائط البكسلية','الإنجليزية إس دي إتش',
    'NETFLIX : الترجمة','OSN : الترجمة','»الترجمة مستخرجة من امازون برايم«','تم الترجمه بواسطة @kh_alharbi1',
    'ترجم من قبل: عمر السيد','ترجمها لكم مهند مسلم','MD.EK تعديل التوقيت لتناسب الترجمة','X: @NizarEzzeddine','Facebook: nizar.ezz',
    'll Twitter : @ReDzwe2 ll','Hathef@windowslive.com','@@@@ حاذف ترم @@@@','© By: MrSuLTaN','Synced : AlTiMa2005','Sync: Abdallah Hanafi',
    'Sync & transcript by honeybunny','Subtitles : swsub.com (1.00)','http://xcollect.sf.net - organize your movies','E-mail subtitling@bbc.co.uk',
    'Subtitles downloaded from Podnapisi.NET','join me @somnath66/','Follow my YouTube channel @CyDraven...','[https://t.me/+37U8Tu-CNjE1ODFk :قناة التيليجرام]',
    'فريق الاقلاع للترجمة يقدم لكم ترجمة','سينمانا شبكتي | R@gd@، ترجمة | رفل مهدي','ترجمة @isdqy و @andreahamood','Twitter : @isdqy @andreahamood',
    'Zero-Kon هذا الإصدار مقدم لكم من قبل ©','ترجمة (tt1tt).',':ترجمة شارة البداية',
  ])('removes anywhere: %s',credit=>{
    const out=stripAds(episode([[700+60,`${credit}\n- أين نحن؟`]]));
    expect(out.content).not.toContain(credit);expect(out.content).toContain('- أين نحن؟');
  });
  it('removes the two-line vendor card near the end of a film with a post-credit scene',()=>{
    const film=[cue(1,10,'Start.'),cue(2,3000,'Middle.'),cue(3,7051,'ترجمة رلى حيدر\nأس.دي.آي ميدل إيست، لبنان'),cue(4,7250,'Post-credit line.')].join('\n\n')+'\n';
    const out=stripAds(film);
    expect(out.content).not.toMatch(/رلى|ميدل/);expect(out.content).toContain('Post-credit line.');
  });
  it.each([
    ['@Peaceful_0',60],['H-fansubs.com',90],['Ripped By mstoll',100],['Synchronized by srjanapala',1290],['تعديل التوقيت ابراهيم صالح',1250],
    ['نتمنى لكم مشاهدة ممتعة',79],['ترجمة خالد اورفه لي & احمد العزاوي',86],[':الترجمة العربية لفيلم',40],['like my page on facebook:',40],['تابعوني على صفحتي',34],
  ] as Array<[string,number]>)('removes at the edges: %s',(credit,at)=>{
    const out=stripAds(episode([[at,credit]]));expect(out.content).not.toContain(credit);
  });
  it.each([
    'Follow me on Instagram, everyone!','He was ripped by a bear.','Synchronized by the satellite.','@Mosul2015.','Rich.com',
    'تابعوني على تيك توك، تابعوني.','ترجمة هذه الرسالة إلى العربية ستأخذ وقتًا طويلًا يا سيدي.','Go to www.addic7ed.com for details.',
  ])('keeps mid-film dialogue: %s',text=>{
    const file=episode([[700+60,text]]);expect(stripAds(file)).toEqual({content:file,removed:0});
  });
  it('keeps a recap under a translator line after the first 30 s, and drops a name under a heading',()=>{
    const recap=stripAds(episode([[102,'translated by: Bilal Aboras\nسابقاً في دكستر\nلوغريتا وجدت شريحة دم']]));
    expect(recap.content).not.toContain('Bilal');expect(recap.content).toContain('سابقاً في دكستر\nلوغريتا وجدت شريحة دم');
    for(const card of ['تمت الترجمة بواسطة:\nسوف موتومورا','ترجمة\nLupin\nSSDD_A@hotmail.com','ترجمة وتدقيق\n= حيدر المدني=','ترجمة وتعديل\nأسماء مصطفى & عثمان شامان']){
      for(const at of [20,100,1250]){const out=stripAds(episode([[at,card]]));expect(out.content).not.toContain(card.split('\n')[1]);}
    }
  });
  it('keeps edge dialogue that only mentions social media',()=>{
    for(const text of ['He was ripped by a bear.','Synchronized by the satellite.']){
      const out=stripAds(episode([[60,text]]));expect(out.content).toContain(text);
    }
  });
});

describe('AI subtitle parsing keeps a file with one damaged block',()=>{
  const good=[cue(1,10,'One.'),cue(2,20,'Two.'),cue(3,30,'Three.'),cue(4,40,'Four.')].join('\n\n');
  it('skips an empty cue, a lone number and a cast list, and reads a one-digit time field',()=>{
    const file=good+'\n\n520\n00:52:10,428 --> 00:52:12,138\n\n2827\n\n1 name\n2 name\n3 name\n\n9999\n00:00:0,500 --> 00:00:2,00\nbanner\n';
    const cues=parseAISubtitles(file);
    expect(cues.map(c=>c.text)).toEqual(['One.','Two.','Three.','Four.','banner']);
    expect(cues.at(-1)).toMatchObject({start:500,end:2000});
  });
  it('keeps text after a blank line inside a cue with that cue',()=>{
    expect(parseAISubtitles(good+'\n\nand more.\n').at(-1)!.text).toBe('Four.\nand more.');
  });
  it('still refuses a mostly damaged file',()=>{
    expect(()=>parseAISubtitles(cue(1,10,'One.')+'\n\n'+'a\nb\nc\n\n'.repeat(5))).toThrow('Malformed subtitle cue');
    expect(()=>parseAISubtitles('1\n00:00:01,000 --> 00:00:00,500\nBackwards\n')).toThrow('Malformed subtitle cue');
  });
});

describe('season packs',()=>{
  const files=(names:string[])=>Object.fromEntries(names.map(n=>[n,new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\n${n}\n`)]));
  it.each([
    [['Show [04].srt','Show [05].srt','Show [06].srt'],5,1,'Show [05].srt'],
    [['Show.104.srt','Show.105.srt','Show.106.srt'],5,1,'Show.105.srt'],
    [['مسلسل الحلقة 4.srt','مسلسل الحلقة 5.srt'],5,1,'مسلسل الحلقة 5.srt'],
  ] as Array<[string[],number,number,string]>)('finds the episode in %j',(names,episode,season,want)=>{
    expect(pickSubtitle(files(names),{episode,season})).toContain(want);
  });
  it('does not guess when more than one number changes',()=>{
    expect(()=>pickSubtitle(files(['A 1 x 4.srt','A 2 x 5.srt']),{episode:5,season:1})).toThrow('Episode not found');
  });
});

describe('TorBox lookups',()=>{
  const hint={filename:'Example.mkv',videoSize:1000000};
  it('stops asking TorBox with a key it refused, for fifteen minutes',async()=>{
    const fetcher=vi.fn<typeof fetch>(async()=>Response.json({success:false,error:'AUTH_ERROR'},{status:403}));
    const config={...loadConfig({PUBLIC_MODE:'true'}),torboxApiKey:'refused-key-20261113'};
    for(let i=0;i<3;i++)await expect(findVideoFiles(config,hint,'movie','tt1',{fetch:fetcher})).rejects.toMatchObject({status:403});
    expect(fetcher).toHaveBeenCalledTimes(3);
    const later=Date.now()+15*60000+1;vi.spyOn(Date,'now').mockReturnValue(later);
    await expect(findVideoFiles(config,hint,'movie','tt1',{fetch:fetcher})).rejects.toMatchObject({status:403});
    expect(fetcher).toHaveBeenCalledTimes(6);
  });
  it('looks once, not for ten seconds, for a video a full poll just did not find',async()=>{
    vi.useFakeTimers();
    const files=vi.fn(async()=>[]);
    const s=new VideoTimingService({findFiles:files});
    const config={...loadConfig({PUBLIC_MODE:'true',AUTO_SHIFT:'true'}),torboxApiKey:'quiet-key'};
    const h={...hint,videoHash:'0123456789abcdef'};
    const first=s.reference(config,h,'movie','tt1');await vi.advanceTimersByTimeAsync(11000);expect(await first).toBeNull();
    const polls=files.mock.calls.length;expect(polls).toBeGreaterThan(2);
    await vi.advanceTimersByTimeAsync(3000);
    // A full empty poll is final for the quiet period (review 2026-11-19, 1.12): no lookup at all, where the
    // old two-second retryable failure cost one lookup per request.
    const second=s.reference(config,h,'movie','tt1');await vi.advanceTimersByTimeAsync(11000);expect(await second).toBeNull();
    expect(files.mock.calls.length).toBe(polls);
    await vi.advanceTimersByTimeAsync(5*60000);
    const third=s.reference(config,h,'movie','tt1');await vi.advanceTimersByTimeAsync(11000);await third;
    expect(files.mock.calls.length).toBeGreaterThan(polls+2);
  });
});
