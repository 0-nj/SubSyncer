import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { looksLikeAd, looksLikeCredit, stripAds } from '../src/shift/ads.js';

/** Both banners below were observed in files served to this addon. */
const WITH_ADS = `1
00:00:00,000 --> 00:00:05,074
Watch Online Movies and Series for FREE
www.osdb.link/lm

2
00:00:25,370 --> 00:00:26,460
How?

3
00:00:29,920 --> 00:00:32,210
How did this happen?

4
00:23:30,000 --> 00:23:35,000
Subtitles by OpenSubtitles
`;

describe('looksLikeAd', () => {
  it('spots provider banners', () => {
    expect(looksLikeAd('Watch Online Movies and Series for FREE www.osdb.link/lm')).toBe(true);
    expect(looksLikeAd('>>OpenSubtitles v3+ v0.0.4<<')).toBe(true);
    expect(looksLikeCredit('Synchronized and corrected by someone')).toBe(true);
  });

  it('leaves ordinary dialogue alone', () => {
    expect(looksLikeAd('How did this happen?')).toBe(false);
    expect(looksLikeAd("Nezuko, don't die on me.")).toBe(false);
  });
});

describe('credit misses reproduced from the November 9 production audit',()=>{
  const file=(text:string,time='00:10:00,000')=>`1\n00:00:40,000 --> 00:00:42,000\nالبداية.\n\n2\n${time} --> ${time.replace(',000',',900')}\n${text}\n\n3\n02:50:00,000 --> 02:50:02,000\nالنهاية.\n`;
  const credits=[
    '- Synced and corrected by <font color="#ff0000">synk</font> -',
    'الترجمة والمراجعة بواسطة n١٧t٠١ www.addic7ed.com',
    'ترجمة: نزار عز الدين',
    'تمت الترجمة إلى التركية بواسطة ufukbaba',
    'تم تعديل ترجمة هذه الحلقة بواسطة مستخدم يوتيوب NGS KHÁM PHÁ & VUI NHỘN',
    'ترجمة الحوار بواسطة:',
    'رجاء دعمي علي اليوتيوب لاجل استمراري في الترجمة ودعم مجهودي في الترجمة',
    'Abo Arwa ,, تمت الترجمة بواسطة',
  ];
  it.each(credits)('removes only the credit line anywhere: %s',credit=>{
    for(const time of ['00:00:01,000','00:00:57,000','00:10:00,000','02:49:59,000']){
      const result=stripAds(file(`${credit}\n- أين نحن؟`,time));
      expect(result.removed).toBe(1);
      expect(result.content).not.toContain(credit);
      expect(result.content).toContain(`${time} --> ${time.replace(',000',',900')}\n- أين نحن؟`);
      expect(result.content).toContain('البداية.');expect(result.content).toContain('النهاية.');
    }
    // Advertising can still be removed at the edges with credits disabled. Check the switch mid-file.
    expect(stripAds(file(credit),{removeCredits:false})).toEqual({content:file(credit),removed:0});
  });
  it('removes a standalone Addic7ed banner with its sync credit, preserving a title and dialogue',()=>{
    const input=file('THE NEXT CHAPTER\n- Synced and corrected by synk -\n- www.addic7ed.com -\nCome with me.');
    const result=stripAds(input);
    expect(result.removed).toBe(1);expect(result.content).not.toMatch(/synk|addic7ed/);
    expect(result.content).toContain('THE NEXT CHAPTER\nCome with me.');
    const disabled=stripAds(input,{removeCredits:false});
    expect(disabled.content).toContain('Synced and corrected by synk');expect(disabled.content).not.toContain('addic7ed');
  });
  it.each([
    'هل تحتاج إلى ترجمة هذا الكتاب؟','ترجمة هذه الرسالة إلى العربية ستأخذ وقتًا طويلًا يا سيدي.',
    'Go to www.addic7ed.com for details.','تابعوني على تيك توك، تابعوني.',
    'وأشكر باهاتي أوجونلوها على الترجمة اليوم.','رجاء دعمي في مواجهة هذا الرجل.',
    'My friend synced and corrected the recording yesterday.',
  ])('keeps dialogue unchanged: %s',text=>{
    expect(stripAds(file(text))).toEqual({content:file(text),removed:0});
  });
});

describe('stripAds', () => {
  // Credit windows are a tenth of the runtime (at least 30 s / 90 s, at most 150 s / 300 s): here 60 s and 90 s.
  it('uses a scaled opening window and a 90-second closing window for a ten-minute file',()=>{
    const file='1\n00:00:59,000 --> 00:01:00,000\nTranslated by A with love from the team\n\n'+
      '2\n00:01:01,000 --> 00:01:02,000\nTranslated by B with love from the team\n\n'+
      '3\n00:08:29,000 --> 00:08:30,000\nSubtitles by C with love from the team\n\n'+
      '4\n00:08:30,000 --> 00:08:31,000\nSubtitles by D with love from the team\n\n'+
      '5\n00:10:00,000 --> 00:10:01,000\nThe end.\n';
    const result=stripAds(file);
    expect(result.removed).toBe(2);
    expect(result.content).toContain('Translated by B');
    expect(result.content).toContain('Subtitles by C');
    expect(result.content).not.toContain('Translated by A');
    expect(result.content).not.toContain('Subtitles by D');
  });
  it('removes banners at both ends and keeps the dialogue', () => {
    const { content, removed } = stripAds(WITH_ADS);
    expect(removed).toBe(2);
    expect(content).toContain('How?');
    expect(content).toContain('How did this happen?');
    expect(content).not.toContain('osdb.link');
    expect(content).not.toContain('Subtitles by OpenSubtitles');
  });

  it('renumbers the remaining cues contiguously', () => {
    const { content } = stripAds(WITH_ADS);
    const numbers = content.split('\n').filter((l) => /^\d+$/.test(l.trim()));
    expect(numbers).toEqual(['1', '2']);
  });

  it('does not touch a file with no ads', () => {
    const clean = '1\n00:00:25,370 --> 00:00:26,460\nHow?\n';
    expect(stripAds(clean)).toEqual({ content: clean, removed: 0 });
  });

  it('keeps a mid-film line that merely mentions a website', () => {
    // Far from either edge, so it is dialogue rather than a banner.
    const mid = '1\n00:00:10,000 --> 00:00:12,000\nstart\n\n' +
      '2\n00:10:00,000 --> 00:10:02,000\nGo to www.example.com for details\n\n' +
      '3\n00:20:00,000 --> 00:20:02,000\nend\n';
    const { removed, content } = stripAds(mid);
    expect(removed).toBe(0);
    expect(content).toContain('www.example.com');
  });

  it('leaves ASS files untouched', () => {
    const ass = 'Dialogue: 0,0:00:01.00,0:00:05.00,Default,,0,0,0,,OpenSubtitles\n';
    expect(stripAds(ass).removed).toBe(0);
  });
});

const arabicCredit = String.raw`1
00:00:00,001 --> 00:00:50,001
{\3c&H00C5D2&\fnArabic Typesetting\b1\4c&H000170&\c&H000000&\fs28}ترجمة وتعديل
{\3c&HAA9600&\4c&H00003E&\c&H000000&}|| د.علي طلال & فؤاد الخفاجي ||
`;
const wyzieBanner="You're on the free plan. Unlock every source, AI translation & ad-free subs → store.wyzie.io";
const facebookCredit=String.raw`‫<font color="#ffff00">{\an8}<font face="Sakkal Majalla" size="13">My Facebook page</font>
‫<font color="#ff8000"><font face="Sakkal Majalla" size="15">George Anwar Zekry Subtitles</font>`;
describe('Wyzie banners and social-page credits',()=>{
  it('removes the supplied banner, mixed promotional cue, social credit and styling-only cue',()=>{
    const file=`1\n00:00:00,000 --> 00:00:04,984\n${wyzieBanner}\n\n2\n00:00:04,984 --> 00:00:06,000\n-${wyzieBanner}\n-${facebookCredit}\n\n3\n00:00:06,000 --> 00:00:18,609\n${facebookCredit}\n\n4\n00:01:31,976 --> 00:01:34,976\n‫<b><font color="#00fffc"> </font></b>\n\n5\n00:02:00,000 --> 00:02:03,000\n42\n`;
    const result=stripAds(file);
    expect(result.removed).toBe(4);
    expect(result.content).toBe('1\n00:02:00,000 --> 00:02:03,000\n42\n');
  });
  it('preserves dialogue and its timestamps when a banner or social credit shares the cue',()=>{
    const file=`1\n00:00:04,984 --> 00:00:06,000\n-${wyzieBanner}\n-Where are you?\n\n2\n00:00:06,000 --> 00:00:18,609\n${facebookCredit}\n‫أنا هنا.\n`;
    const result=stripAds(file);
    expect(result.removed).toBe(2);
    expect(result.content).toBe('1\n00:00:04,984 --> 00:00:06,000\n-Where are you?\n\n2\n00:00:06,000 --> 00:00:18,609\n‫أنا هنا.\n');
  });
  it('removes the distinctive Wyzie injection in the middle without removing ordinary free-plan dialogue',()=>{
    const file=`1\n00:00:10,000 --> 00:00:12,000\nYou’re on the free plan. That should be enough.\n\n2\n00:10:00,000 --> 00:10:03,000\n${wyzieBanner}\n\n3\n00:20:00,000 --> 00:20:03,000\nGoodbye\n`;
    const result=stripAds(file);expect(result.removed).toBe(1);expect(result.content).not.toContain('wyzie');expect(result.content).toContain('That should be enough.');
  });
  it('retains legitimate top-positioned subtitles and ordinary social-page dialogue',()=>{
    const file=String.raw`1
00:00:12,000 --> 00:00:15,000
{\an8}<font color="#ffff00">THREE DAYS EARLIER</font>

2
00:00:18,000 --> 00:00:20,000
My Facebook page was hacked yesterday.
`;
    expect(stripAds(file)).toEqual({content:file,removed:0});
  });
  it('keeps social translator credits when disabled while still removing Wyzie advertising',()=>{
    const file=`1\n00:00:00,000 --> 00:00:04,984\n${wyzieBanner}\n\n2\n00:00:06,000 --> 00:00:18,609\n${facebookCredit}\n`;
    const result=stripAds(file,{removeCredits:false});expect(result.removed).toBe(1);expect(result.content).toContain('George Anwar Zekry Subtitles');expect(result.content).not.toContain('wyzie');
  });
});
describe('translator intro and outro removal', () => {
  it.each([0x061c,0x200e,0x200f,0x202a,0x202b,0x202c,0x202d,0x202e,0x2066,0x2067,0x2068,0x2069,0xfeff])('recognizes styled credits with invisible direction marker U+%s without rewriting dialogue', codepoint => {
    const mark=String.fromCodePoint(codepoint);
    const creditText=arabicCredit.split('\n').slice(2).join('\n').replace(/^(?=\{)/gm,mark);
    const file='1\n00:00:00,001 --> 00:00:50,300\n'+creditText+'\n2\n00:02:23,410 --> 00:02:24,912\n\u202bلا أتذكرك.\n\n3\n00:20:00,000 --> 00:20:04,000\n'+creditText;
    expect(looksLikeCredit(creditText)).toBe(true);
    const result=stripAds(file);
    expect(result.removed).toBe(2);
    expect(result.content).toBe('1\n00:02:23,410 --> 00:02:24,912\n\u202bلا أتذكرك.\n');
    expect(stripAds(file,{removeCredits:false})).toEqual({content:file,removed:0});
  });
  it('removes the supplied styled Arabic credit, keeps dialogue times and numeric dialogue', () => {
    const file = arabicCredit + '\n2\n00:02:00,001 --> 00:02:02,001\nمرحبًا\n\n3\n00:10:00,000 --> 00:10:02,000\n42\n\n4\n00:20:00,000 --> 00:20:04,000\nPlease support this subtitle\n';
    const result = stripAds(file);
    expect(result.removed).toBe(2);
    expect(result.content).not.toContain('طلال');
    expect(result.content).not.toContain('support');
    expect(result.content).toContain('1\n00:02:00,001 --> 00:02:02,001\nمرحبًا');
    expect(result.content).toContain('2\n00:10:00,000 --> 00:10:02,000\n42');
  });
  it('keeps translator credits when switched off', () => {
    expect(stripAds(arabicCredit,{removeCredits:false})).toEqual({content:arabicCredit,removed:0});
    const english='1\n00:00:00,000 --> 00:00:05,000\nSubtitles by Someone\n';
    expect(stripAds(english,{removeCredits:false}).removed).toBe(0);
    expect(stripAds(english).removed).toBe(1);
  });
  it('removes a styled Arabic translation card with a wrapped heading and Facebook credit',()=>{
    const file=String.raw`1
00:00:09,000 --> 00:00:15,000
{\fad}{\fnArabic Typesetting\fs40}# ترجمة #
{\fnArabic Typesetting\fs40}| عمر الشفيعي
{\r}{\fnArabic Typesetting\fs40}| إسلام الجيزاوي
{\fnArabic Typesetting\fs28}صفحتى الرسمية: "FB.com/eslamgiza"

2
00:01:00,000 --> 00:01:03,000
ماذا حدث؟`;
    const result=stripAds(file);
    expect(result.removed).toBe(1);
    expect(result.content).not.toContain('عمر الشفيعي');
    expect(result.content).not.toContain('FB.com');
    expect(result.content).toContain('ماذا حدث؟');
  });
  it('removes Arabic download credits such as “مسحوبة من قبل” at the opening',()=>{
    const file='1\n00:00:08,000 --> 00:00:12,000\nمسحوبة من قبل: JJeha_TQ\n\n2\n00:00:30,000 --> 00:00:33,000\nمرحبًا.\n';
    const result=stripAds(file);
    expect(result.removed).toBe(1);
    expect(result.content).not.toContain('JJeha_TQ');
    expect(result.content).toContain('مرحبًا.');
  });
  it('preserves a credit-like line in the middle of a film and ordinary Arabic dialogue at its edges', () => {
    const file='1\n00:00:01,000 --> 00:00:03,000\nهل تحتاج إلى ترجمة هذا الكتاب؟\n\n2\n00:10:00,000 --> 00:10:03,000\nTranslated by my friend\n\n3\n00:20:00,000 --> 00:20:03,000\nشكرا لك.\n';
    expect(stripAds(file)).toEqual({content:file,removed:0});
  });
  it('cleans WebVTT credits with minute-only timestamps and retains its header and settings', () => {
    const file='WEBVTT\n\n00:00.001 --> 00:05.001\nTranslated by Someone\n\n02:00.000 --> 02:03.000 align:start\nHello\n';
    const result=stripAds(file);expect(result.removed).toBe(1);expect(result.content).toContain('WEBVTT');expect(result.content).toContain('02:00.000 --> 02:03.000 align:start');
  });
});

describe('opening timing credits',()=>{
 const styled=String.raw`{\fnArial\3c&HFFFFFF&\1c&FF0000&\fs20\b1\an0}تعديل التوقيت: D:LUFFY`;
 const cue=(text:string,start='00:00:06,000')=>`1\n${start} --> ${start.replace(',000',',900')}\n${text}\n\n2\n00:10:00,000 --> 00:10:03,000\nهذا حوار\n\n3\n00:20:00,000 --> 00:20:03,000\nالنهاية\n`;
 it('removes the screenshot credit including its literal ASS styling tags',()=>{
  expect(looksLikeCredit(styled)).toBe(true);
  const result=stripAds(cue(styled));expect(result.removed).toBe(1);
  expect(result.content).not.toContain('LUFFY');expect(result.content).not.toContain('fnArial');expect(result.content).toContain('هذا حوار');
 });
 it('removes only the timing credit line while preserving separate names and dialogue',()=>{
  const result=stripAds(cue(styled+'\nD:LUFFY\nأين نحن؟'));
  expect(result.removed).toBe(1);expect(result.content).toContain('D:LUFFY');expect(result.content).not.toContain('تعديل التوقيت');expect(result.content).toContain('أين نحن؟');
 });
 it('keeps normal dialogue mentioning Luffy and timing',()=>{
  for(const text of ['D:LUFFY','ضبط التوقيت مهم الآن','تصحيح التوقيت: Someone','لوفي، أين أنت؟','D:LUFFY is here.','علينا تعديل التوقيت الآن.','تعديل التوقيت سيؤثر على الخطة.'])expect(stripAds(cue(text))).toEqual({content:cue(text),removed:0});
 });
 it('honors the credit switch and keeps mid-film timing text',()=>{
  expect(stripAds(cue(styled),{removeCredits:false})).toEqual({content:cue(styled),removed:0});
  const middle=cue(styled,'00:10:00,000');expect(stripAds(middle)).toEqual({content:middle,removed:0});
 });
});


describe('spaced Arabic translation and release-sync cards',()=>{
  it.each(['ترجمة و تعديل','تـرجـمـة و تـعـديـل','ترجمة وتعديل','ترجمةو تعديل'])('removes the supplied credit heading %s and translator signature',heading=>{
    const input=`1\n00:00:01,000 --> 00:00:06,000\n<font color="#00aaff">${heading}</font>\nشريف وهبه & الدكتور علي طلال\n\n2\n00:00:08,000 --> 00:00:12,000\nSynced for REMUX version: AlTiMa2005\n\n3\n00:02:00,000 --> 00:02:02,000\nمرحبًا.\n`;
    const result=stripAds(input);
    expect(result.removed).toBe(2);
    expect(result.content).toBe('1\n00:02:00,000 --> 00:02:02,000\nمرحبًا.\n');
    expect(stripAds(input,{removeCredits:false})).toEqual({content:input,removed:0});
  });
  it('keeps dialogue about translation and version syncing',()=>{
    const input='1\n00:00:01,000 --> 00:00:05,000\nترجمة و تعديل هذا الكتاب يستغرق وقتًا.\n\n2\n00:00:06,000 --> 00:00:09,000\nWe synced for the next version yesterday.\n';
    expect(stripAds(input)).toEqual({content:input,removed:0});
  });
});


it('removes the observed bare Arabic end signature and preserves mixed release-sync dialogue',()=>{
 const input='1\n00:00:01,000 --> 00:00:05,000\nSynced for REMUX version: AlTiMa2005\nWhere are you?\n\n2\n00:20:00,000 --> 00:20:04,000\nترجمة عنان خضر\n';
 const result=stripAds(input);
 expect(result.removed).toBe(2);
 expect(result.content).toBe('1\n00:00:01,000 --> 00:00:05,000\nWhere are you?\n');
});
it('removes styled "# ترجمة #" translator cards at both edges and signed ones mid-film, keeping dialogue',()=>{
 const card='‫{\\fnArabic Typesetting\\fs40\\b1\\c&H6D7806&\\3c&H03BBFF&\\blur3}# تــرجــمــة # {\\c&H6D7806&\\fs40}\n‫\\\\ {\\c&HFF4600&\\fs40} الأَخْضَرْ قُرْطِي {\\c&H6D7806&\\fs40}//';
 const input='1\n00:00:02,473 --> 00:00:48,473\n'+card+'\n\n2\n00:00:49,497 --> 00:00:53,001\n‫يمكنني أن أشتري لكِ زهوراً،\n\n3\n00:40:00,000 --> 00:40:02,000\n# ترجمة #\nالأخضر قرطي\n\n4\n01:33:25,386 --> 01:33:27,088\n‫هيا بنا نذهب للبحث عن أخيك.\n\n5\n01:33:27,112 --> 01:38:10,112\n'+card+'\n';
 const result=stripAds(input);
 expect(result.removed).toBe(3);
 expect(result.content).not.toContain('قُرْطِي');expect(result.content).not.toContain('الأخضر قرطي');
 expect(result.content).toContain('يمكنني أن أشتري');expect(result.content).toContain('هيا بنا');
 expect(stripAds(input,{removeCredits:false}).removed).toBe(0);
});
it('drops dash-only lines left for untranslated lyrics and keeps real dialogue dashes',()=>{
 const input='1\n00:00:11,578 --> 00:00:14,965\n‫-‬\n‫- ‬\n‫-‬\n\n2\n00:00:25,425 --> 00:00:27,060\n‫- هينري، قل مرحباً.‬\n‫-‬\n\n3\n00:10:00,000 --> 00:10:02,000\n- مرحباً\n- أهلاً\n';
 const result=stripAds(input);
 expect(result.content).not.toContain('00:00:11,578');
 expect(result.content).toContain('‫- هينري، قل مرحباً.‬\n\n');
 expect(result.content).toContain('- مرحباً\n- أهلاً');
});

describe('signed credits in the middle of a file',()=>{
 const cue=(n:number,start:string,text:string)=>`${n}\n${start},000 --> ${start},900\n${text}\n`;
 const file=(middle:string)=>[cue(1,'00:00:40','مرحبا'),cue(2,'00:04:14',middle),cue(3,'00:20:00','وداعا'),cue(4,'00:40:00','النهاية')].join('\n');
 it('removes a whole-cue credit with a signature mark anywhere in the file',()=>{
  const out=stripAds(file('<font color="#e61b1a">ترجمة وتعديل \n|| حيدر المدني ||</font>'));
  expect(out.content).not.toContain('حيدر');expect(out.removed).toBe(1);
  expect(stripAds(file('تمت الترجمة بواسطة\nفلان')).content).not.toContain('فلان');
 });
 it('keeps unsigned credit-like dialogue, and everything when credits are kept',()=>{
  expect(stripAds(file('ترجمة\nهذه ترجمة سيئة')).content).toContain('هذه ترجمة سيئة');
  expect(stripAds(file('|| حيدر المدني ||')).content).toContain('حيدر');
  expect(stripAds(file('ترجمة وتعديل \n|| حيدر المدني ||'),{removeCredits:false}).content).toContain('حيدر');
 });
});

describe('betting sponsor pre-roll',()=>{
 const srt=(cues:Array<[string,string]>)=>cues.map(([at,text],i)=>`${i+1}\n${at} --> ${at.replace(/,\d+$/,',900')}\n${text}`).join('\n\n');
 it('removes the whole opening sponsor clip when a clear gap follows it',()=>{
  const body=srt([['00:00:00,000','.مرحبا بك في متنزه OneXBet الترفيهي'],['00:00:03,700','!رائع'],['00:00:07,920','.كل ما تحتاجه من الكازينوهات موجود هنا'],['00:00:27,360','هل سيكون هذا الرهان صحيحا؟'],['00:00:45,410','.الرياضات الإلكترونية'],['00:03:22,160','.صباح الخير عزيزتي'],['00:03:26,120','كيف تشعر هذا الصباح؟']]);
  const out=stripAds(body);
  expect(out.removed).toBe(5);expect(out.content).not.toMatch(/OneXBet|رائع|الرياضات/);expect(out.content).toContain('صباح الخير عزيزتي');
 });
 it('removes only the brand line when dialogue follows without a gap, and ignores brands later in the film',()=>{
  const body=srt([['00:00:05,000','Sponsored by 1xBet'],['00:00:08,000','Good morning.'],['00:00:12,000','Morning.'],['00:50:00,000','He lost it all on 1xbet.']]);
  const out=stripAds(body);
  expect(out.content).not.toContain('Sponsored by 1xBet');expect(out.content).toContain('Good morning.');expect(out.content).toContain('He lost it all on 1xbet.');
 });
});

describe('credits and site banners seen in cached Arabic files (2026-10-31)',()=>{
  const film=(...cues:Array<[string,string]>)=>([['00:00:40,000','بداية الحوار.'],...cues,['01:30:00,000','آخر جملة في الفيلم.']] satisfies Array<[string,string]>).map(([t,x],i)=>`${i+1}\n${t} --> ${t.replace(/,\d+$/,',900')}\n${x}\n`).join('\n');
  const kept=(content:string)=>stripAds(content).content;
  it.each([
    'ترجمة "علي بدر"','"ترجمة "خالد المنسي','ترجمة زين العابدين','مشرف الجودة مروة عبد الغفار','مشرف الجودة: وليد حماد',
    'مع تــحيات ديــــار','نلقــــاكم في الحلقة القادمـــــة','مشاهدة ممتعة',
  ])('removes the closing credit %s as the last cue',line=>{
    const content=film(['01:31:00,000',line]);
    expect(kept(content)).not.toContain(line);expect(kept(content)).toContain('آخر جملة في الفيلم.');
  });
  it.each([
    ['00:00:02,000','تم التنزيل من YTS.BZ'],['00:00:08,000','الموقع الرسمي لأفلام YIFY: YTS.BZ'],
    ['00:08:00,000','سَحب الترجمة: Mohammed Bakkali'],['00:30:00,000','.RaYYaN...سحب وتعديل'],['00:42:22,000','Retail by: Null69'],
    ['00:20:00,000','||| OSN+ ترجمة |||'],['00:15:00,000','@i3izi : حسابي في إكس'],['00:00:04,000','© NOOR PLAY جميع الحقوق محفوظة حصريًا لصالح @NAIM2007'],
    ['00:07:48,000','ترجمة فريق كلكامش ( حسن آعرجي ! أكرم ناصر ) t.me/GilgameshSubs'],['01:14:00,000','التوقيت و الترجمة مقدمة لكم من فريق ☀ الشمس السوداء ☀ @ Viki.com'],
    ['00:07:32,000','الاقتباس | المراجعة | المزامنة: البريد الإلكتروني | loschulosteam@gmail.com'],['00:10:00,000','NETFLIX : الترجمة  D.LUFFY :تعديل التوقيت'],
    ['00:12:00,000','المزامنة والتصحيحات من قبل ماساكا'],['00:06:16,000','* مشاهدة ممتعة *'],['00:06:16,000','HANY1968 مشاهدة ممتعة OzOz'],
    ['00:33:57,000','اتبع Digi Movies على الشبكات الاجتماعية'],
  ])('removes %s %s wherever it sits',(time,line)=>{
    const content=film([time,line]);expect(kept(content)).not.toContain(line);expect(kept(content)).toContain('بداية الحوار.');
  });
  it('removes a decorated translator card and the name under it, keeping dialogue in the cue',()=>{
    const content=film(['00:01:33,000','= ترجمة وتدقـــيق =\n= حيـــدر المدنـــي =']);
    expect(kept(content)).not.toMatch(/تدق|المدن/);
    expect(kept(film(['00:20:00,000','- اسحب المسامير.\n- توقيت مثالي!']))).toContain('توقيت مثالي!');
  });
  it('keeps the same words in dialogue and recaps',()=>{
    for(const line of ['في الحلقات السابقة','اسحب المسامير وامسك بالمقابض.','توقيت مثالي.','مشاهدة ممتعة يا جماعة، البرنامج سيبدأ.','لا يستعمل أحد القناة الثامنة. شكرا!','جميع الأحداث في هذا المسلسل من وحي خيال الكاتب'])
      expect(kept(film(['00:20:00,000',line]))).toContain(line);
    expect(kept(film(['01:29:50,000','ترجمة هذه الرسالة إلى العربية ستأخذ وقتًا طويلًا يا سيدي.']))).toContain('ستأخذ وقتًا');
  });
  it('logs a removed mid-file credit once per subtitle',()=>{
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    const content=film(['00:30:00,000','تمت الترجمة بواسطة سلمان']);
    stripAds(content);stripAds(content);stripAds(content);
    const lines=log.mock.calls.map(c=>String(c[0])).filter(l=>l.includes('credit_removed_midfile'));
    expect(lines).toHaveLength(1);expect(JSON.parse(lines[0]!)).toMatchObject({subtitle:expect.stringMatching(/^[a-f0-9]{12}$/),at:1800});
    log.mockRestore();
  });
});

describe('credits removed in production (credit_removed_midfile, 2026-11-19)',()=>{
  // Every distinct line the filter removed mid-file in production that is a real credit. Known false positives
  // ("turn the heat down", "www.fbi.gov", "... من قبل" as "before") are left out and kept by the tests below.
  const removedInProd:string[]=JSON.parse(readFileSync(new URL('./fixtures/credits-removed-20261119.json',import.meta.url),'utf8'));
  const film=(line:string)=>`1\n00:00:40,000 --> 00:00:42,000\nبداية الحوار.\n\n2\n00:30:00,000 --> 00:30:02,000\n${line}\n\n3\n01:30:00,000 --> 01:30:02,000\nآخر جملة في الفيلم.\n`;
  it('still removes each of them as a whole cue in the middle of a film',()=>{
    const kept=removedInProd.filter(line=>stripAds(film(line)).content.includes('00:30:00,000'));
    expect(kept).toEqual([]);
  });
});

describe('credit filter review 2026-11-19',()=>{
  const cue=(at:string,text:string,end?:string)=>`${at} --> ${end??at.replace(/,\d+$/,',900')}\n${text}`;
  const srt=(...cues:Array<[string,string]>)=>cues.map(([at,text],i)=>`${i+1}\n${cue(at,text)}`).join('\n\n')+'\n';
  /** A 90-minute film with the given cues between an opening and a closing line. */
  const film=(...cues:Array<[string,string]>)=>srt(['00:00:40,000','بداية الحوار.'],...cues,['01:30:00,000','آخر جملة في الفيلم.']);
  const at=['00:00:05,000','00:01:00,000','00:30:00,000','01:29:30,000'];
  describe('keeps dialogue seen removed in production',()=>{
    it.each([
      "I'm sorry, Dad, I'm gonna have to turn the heat down.",'of heat down on you, you know?',
      '،عند مراجعة ملفات قضاياهم من قبل','لم أرَ هذا التعديل من قبل','لم أر هذه الترجمة من قبل',
      'Corrected by Dad','Edited by Maxwell Perkins','Translated by Grandpa','Taken by surprise',
      'مراجعة من قبل الطبيب','ترجمة الوثيقة صعبة جدا','ترجمة الوثائق\nستستغرق يومين','((مكتب الترجمة))',
      'Edited by Maxwell Perkins,\nthe best editor in New York.',
    ])('%s',line=>{
      for(const time of at)expect(stripAds(film([time,line])).content).toContain(line);
    });
    it('keeps a bare government address in the middle of a film',()=>{
      expect(stripAds(film(['00:30:00,000','www.fbi.gov'])).content).toContain('www.fbi.gov');
    });
    it('keeps the line and cue that a credit-like heading shares with dialogue on the next line',()=>{
      const out=stripAds(film(['00:01:00,000','ترجمة الوثائق\nستستغرق يومين'])).content;
      expect(out).toContain('ترجمة الوثائق\nستستغرق يومين');
    });
  });
  describe('removes credits that slipped through',()=>{
    it.each([
      '&rlm;ترجمة: محمد علي','ترجمة&nbsp;: محمد علي','Sync &amp; corrections by honeybunny','(ترجمة: محمد علي)','[ترجمة: محمد علي]',
      '🎬 ترجمة: محمد علي','إعداد: محمد علي','توقيت: محمد علي','تعديل: محمد علي','تصحيح: محمد علي',
      'ترجمة وتعديل محمد النعيمي & د.علي طلال & فؤاد الخفاجي','ترجمة و تعديل احمد جواد - د. حيدر المدني','ترجمة وتعديل الدكتور علي طلال & فؤاد الخفاجي',
      'Advertise your product or brand here','Support us and become VIP member','Help other users to choose the best subtitles',
      'Please rate this subtitle at www.osdb.link/abcd','www.osdb.link/lm',
      'Corrected by ThreeSixes','Corrected by actumaxime','Translated By Gilardino','Translated by Mohammed AL-Saied','Sync & corrections by honeybunny',
      'www.addic7ed.com','((ترجمة: عماد عبدالله))','== sync, corrected by elderman ==','Re-Synced By: MEE2day','تمت هذه الترجمة من قبل',
    ])('%s in the middle of a film',line=>{
      const out=stripAds(film(['00:30:00,000',`${line}\n- أين نحن؟`])).content;
      expect(out).not.toContain(line);expect(out).toContain('00:30:00,000');expect(out).toContain('- أين نحن؟');
    });
    it('removes the name in the next cue under a heading-only cue',()=>{
      for(const heading of ['Extracted & Re-sync By:','تمت الترجمة بواسطة',':تمت الترجمة بواسطة','تمت هذه الترجمة من قبل']){
        const out=stripAds(film(['00:30:00,000',heading],['00:30:02,500','محمد علي'],['00:30:10,000','- أين نحن؟'])).content;
        expect(out).not.toContain('محمد علي');expect(out).toContain('- أين نحن؟');
      }
      // Punctuated speech, or a cue long after the heading, is not the name.
      const speech=stripAds(film(['00:30:00,000','Extracted & Re-sync By:'],['00:30:02,500','Hello?'],['00:30:30,000','John Smith'])).content;
      expect(speech).toContain('Hello?');expect(speech).toContain('John Smith');
    });
    it('checks text after a blank line in a cue and cues without milliseconds',()=>{
      const blank='1\n00:00:40,000 --> 00:00:42,000\nبداية الحوار.\n\n2\n00:30:00,000 --> 00:30:02,000\n- أين نحن؟\n\nwww.addic7ed.com\n\n3\n01:30:00,000 --> 01:30:02,000\nآخر جملة في الفيلم.\n';
      const out=stripAds(blank).content;
      expect(out).not.toContain('addic7ed');expect(out).toContain('- أين نحن؟');expect(out).toContain('آخر جملة');
      const noMs='1\n00:00:40 --> 00:00:42\nبداية الحوار.\n\n2\n00:30:00 --> 00:30:02\nترجمة: محمد علي\n\n3\n01:30:00 --> 01:30:02\nآخر جملة في الفيلم.\n';
      const out2=stripAds(noMs).content;
      expect(out2).not.toContain('محمد علي');expect(out2).toContain('آخر جملة');
      // An untouched file with a blank line inside a cue comes back unchanged.
      const plain=blank.replace('www.addic7ed.com','- هنا.');
      expect(stripAds(plain)).toEqual({content:plain,removed:0});
    });
    it('removes a translator card shortly after a long cold open',()=>{
      const cold:Array<[string,string]>=[];
      for(let s=40;s<=230;s+=3)cold.push([`00:0${Math.floor(s/60)}:${String(s%60).padStart(2,'0')},000`,'- كلام.']);
      const out=stripAds(film(...cold,['00:04:20,000','ترجمة سارة الريس'],['00:04:24,000','- مرحبا.'],['00:30:00,000','ترجمة سارة الريس'])).content;
      expect(out).not.toContain('00:04:20,000');expect(out).toContain('- مرحبا.');
      expect(out).toContain('00:30:00,000');
    });
  });
  it('does not apply outro rules to an unfinished (partial) file',()=>{
    const partial=srt(['00:00:40,000','- مرحبا.'],['00:10:00,000','- كلام.'],['00:20:00,000','ترجمة سارة الريس']);
    expect(stripAds(partial).content).not.toContain('سارة');
    expect(stripAds(partial,{partial:true}).content).toContain('سارة');
  });
  it('logs every removal with its rule',()=>{
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    stripAds(film(['00:00:05,000','www.addic7ed.com'],['00:30:00,000','Advertise your product or brand here\n- أين؟'],['00:31:00,000','ترجمة: فلان علي']));
    const events=log.mock.calls.map(c=>{try{return JSON.parse(String(c[0]));}catch{return null;}}).filter(e=>e&&/^credit_removed/.test(e.event));
    log.mockRestore();
    expect(events.map(e=>[e.event,e.rule,e.text])).toEqual(expect.arrayContaining([
      ['credit_removed_edge','explicit','www.addic7ed.com'],
      ['credit_removed_midfile','site_ad','Advertise your product or brand here'],
      ['credit_removed_midfile','explicit','ترجمة: فلان علي'],
    ]));
  });
});

describe('ads and credits in every language (2026-12-04 scan of 8,625 cached downloads)',()=>{
  // The line sits mid-film (10:00 of a 2 h 50 m file), where only anywhere rules apply.
  const mid=(text:string)=>`1\n00:00:40,000 --> 00:00:42,000\nStart.\n\n2\n00:10:00,000 --> 00:10:03,000\n${text}\n\n3\n02:50:00,000 --> 02:50:02,000\nEnd.\n`;
  const gone=[
    '== https://subscene.com ==','Subtitrari-noi Team/www.subtitrari-noi.ro','(subtitrări-noi.ro Team)','Legende conosco!\nunited4ever.tv',
    'youtube.com/lorezika','http://','© NightBaronTeam.com 2020','Sitio oficial de películas de YIFY:','Trang web phim YIFY chính thức:',
    'For best IPTV provider, please visit: WWW.IPTV.CAT','Thuyết minh được thực hiện bởi XEM14.NET.',
    'Siga-nos no twitter:\n@thetuunz // @Maubri84','E SIGA-NOS NOS TWITTERS:','Suivez-nous sur Instagram',
    'منتديات الإقلاع','منتديات ستار تايمز\u200e','"فريق "منتديات ستار تايمز للترجمة','عمل حصري لمنتديات مسومس',
    'هذه الحلقات مقدّمة لجميع أصدقائنا من كلّ المنتديات','# تابعوا تغطيتنا للمسلسل في منتديات إنترميلان العربية - قسـم الفـن#',
    '// تفضّلوا بـ زيارة تغطية المسلسل في منتديات إنترميلان العربية','للمزيد من الأعمال تابعوا قناة التليغرام',
    'لمزيد من الأنميات زورونا على','تابعونا عبر مواقع التواصل الاجتماعي إنستغرام & تويتر','استخدم روبوت التليجرام الخاص بنا',
    '.لتوضيح سبب عدم وضوح الترجمة زوروا مدونتي','celestial-dragons.com :لا تنسوا زيارتنا على موقعنا','« زیرنویس پارسی اختصاصی مارول ریپورتر »',
    'Tradução: Mário Menezes','TRADUÇÃO: IvanHalen','Tradução e Revisão: PT-Subs','Legenda - pia','Legendas: João Felipe da Costa',
    '(Legenda: dannyfields da internet brasileira)','LEGENDADO por stén, sincronia por MorettoJR','Tradução by: StorcKK, Nonexd, avviillaa, NickRock, nentendo!!',
    'Traducción: Bárbara Morelos-Zaragoza B.','Subtítulos por aRGENTeaM','Subtitulado por Deluxe','Traducido por: Nazaret Setiabudi',
    'Sous-titres : Kevin Stocker','Sous-titrage: difuze','Traduction, adaptation :','Çeviri: Cem İltir / twitter: @cemiltir','Çeviri ve alt yazı: Orhan Cevher',
    'Prevod: GLODA','Prevod by Skajler','Prijevod titlova: Tomislav Fogec','Subtitrare: Retail','Vertaling: Femke Meijer','Υποτιτλισμός: Αγγελική Πανοτάρα',
    'Phụ đề thực hiện bởi RoPhim','Phụ đề Tiếng Việt được thực hiện bởi Blog Đào Lê Minh',
    'Legenda:\nThe_Tozz | Lola','Tradução:\nNameless, rcientista, tellos0',
    'hussamroshan@gmail.com : حسام روشن','fuisaru @ HotMail.CoM','npdv.indoheroes[at]yahoo.com',
  ];
  it.each(gone)('removes %j mid-film',text=>{
    const out=stripAds(mid(text));
    expect(out.removed).toBe(1);
    expect(out.content).not.toContain('00:10:00,000');
  });
  const kept=[
    'Yeah, it\'s phatballllz@hotmail.com.','It\'s our website. Nickkurtdale.com.','Sí, veo tu instagram.','Oh, no, we\'re the singing telegram',
    'من المنتديات؟','‫في المنتديات الإلكترونية.','‫تابعونا في "يوم من أيام الأسبوع','لكني أتحقق من TikTok وInstagram.',
    'Dịch vụ miễn phí của\nhệ thống hành tinh thứ 8612 đã kết thúc.','Traducción de la carta, por favor.','Subtítulos por favor',
    'His exploits are legendary.','Siga-me até o carro.','‫يتحدث مثل التلغرام‬','على موقع tattlecrime.Com.','"Tomo del artesano legendario".',
  ];
  it.each(kept)('keeps dialogue %j',text=>{
    expect(stripAds(mid(text)).content).toContain(text.split('\n')[0]);
  });
  it('keeps the dialogue line under a foreign label that is not a name list',()=>{
    const out=stripAds(mid('Legenda:\n- Onde você estava ontem à noite?')).content;
    expect(out).not.toContain('Legenda:');expect(out).toContain('Onde você estava');
  });
  it('removes a bare foreign label only near the edges',()=>{
    const edge=`1\n00:00:02,000 --> 00:00:04,000\nTradução\n\n2\n00:00:40,000 --> 00:00:42,000\nOlá.\n\n3\n02:50:00,000 --> 02:50:02,000\nFim.\n`;
    expect(stripAds(edge).content).not.toContain('Tradução');
    expect(stripAds(mid('Tradução')).content).toContain('Tradução');
  });
});
