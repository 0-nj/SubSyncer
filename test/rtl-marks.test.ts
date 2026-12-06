import {afterEach,expect,it} from 'vitest';
import {arabicRtl} from '../src/shift/rtl.js';
const R='‫',P='‬';
const srt=(...lines:string[])=>lines.map((l,i)=>`${i+1}\n00:00:0${i},000 --> 00:00:0${i},900\n${l}\n`).join('\n');
const texts=(s:string)=>s.split('\n').filter(l=>/[ء-ي]/.test(l));
afterEach(()=>{delete process.env.ARABIC_RTL_MARKS;});
it('marks Arabic lines only, tags and timecodes outside, idempotent',()=>{
 const out=arabicRtl(srt('لا أعرف.','Hello.','{\\an8}<i>نعم!</i>'));
 expect(texts(out)).toEqual([R+'لا أعرف.'+P,'{\\an8}<i>'+R+'نعم!'+P+'</i>']);
 expect(out).toContain('\nHello.\n');expect(arabicRtl(out)).toBe(out);
});
it('replaces edge marks, keeps lines marked inside',()=>{
 expect(texts(arabicRtl(srt('‏نعم.','نعم ‎ABC‎ لا.')))).toEqual([R+'نعم.'+P,'نعم ‎ABC‎ لا.']);
});
it('repairs a wholly reversed file',()=>{
 const out=arabicRtl(srt('.لا أعرف','!نعم','؟لماذا','نعم؟ -','...لكن','(موسيقى)','كلاريس إم)، طاب صباحك) -'));
 expect(texts(out)).toEqual(['لا أعرف.','نعم!','لماذا؟','- نعم؟','لكن...','(موسيقى)','- (كلاريس إم)، طاب صباحك'].map(x=>R+x+P));
 expect(arabicRtl(out)).toBe(out);
});
it('leaves order alone in a normal file',()=>{
 const lines=['لا أعرف.','نعم!','- لماذا؟','...لكن','.غريب','كنت سأقول -'];
 expect(texts(arabicRtl(srt(...lines)))).toEqual(lines.map(x=>R+x+P));
});
it('handles ASS, CRLF and the off switch',()=>{
 const ass='[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}نعم.\\Nلا.\n';
 expect(arabicRtl(ass)).toContain(',,{\\i1}'+R+'نعم.'+P+'\\N'+R+'لا.'+P);
 expect(arabicRtl('1\r\n00:00:01,000 --> 00:00:02,000\r\nنعم.\r\n')).toContain(R+'نعم.'+P+'\r\n');
 process.env.ARABIC_RTL_MARKS='0';expect(arabicRtl(ass)).toBe(ass);
});
// Cases from NinjaSubs' legacy corpus (github.com/donsaud/NinjaSubs, MIT), as lines of a wholly reversed file.
it('repairs bracket-only, dash-first and spaced reversals in a reversed file',()=>{
 const pairs:[string,string][]=[
  ['(أنا لا أحلم (والت','أنا لا أحلم (والت)'],
  ['كريس) هذا رائع)','(كريس) هذا رائع'],
  ['<i>كريس) قاس على نفسه)','<i>(كريس) قاس على نفسه'],
  ['<b>(مرحبا (أحمد</b>','<b>مرحبا (أحمد)</b>'],
  ['<i><b>دكس)، كيف حالك؟)</b></i>','<i><b>(دكس)، كيف حالك؟</b></i>'],
  ['(سمعته (كريس','سمعته (كريس)'],
  ['- .أجل','- أجل.'],
  ['! كلا، سأتولى هذا','كلا، سأتولى هذا!'],
  ['... إطفاء كل','إطفاء كل...'],
  ['(أجل، في الـ(كيز -','- أجل، في الـ(كيز)'],
 ];
 const out=texts(arabicRtl(srt(...pairs.map(p=>p[0]),'.لا أعرف','!نعم','؟لماذا')));
 const plain=(l:string)=>l.replace(/[‫‬]/g,'');
 expect(out.slice(0,pairs.length).map(plain)).toEqual(pairs.map(p=>p[1]));
 expect(arabicRtl(arabicRtl(srt(...pairs.map(p=>p[0]))))).toBe(arabicRtl(srt(...pairs.map(p=>p[0]))));
 // Balanced brackets and lines in a normal file stay as written.
 expect(texts(arabicRtl(srt('(موسيقى)','قال (أحمد) شيئًا','(موسيقى','.لا أعرف','!نعم','؟لماذا'))).slice(0,3).map(plain)).toEqual(['(موسيقى)','قال (أحمد) شيئًا','(موسيقى']);
 expect(texts(arabicRtl(srt('كريس) هذا رائع)','لا أعرف.'))).map(plain)[0]).toBe('كريس) هذا رائع)');
});
// AMS Localization 2242a00: ♪ is a neutral end mark like ] (song lines, sound tags).
it('anchors song and sound-tag lines and repairs reversed ♪ lines',()=>{
 const lines=['[هدير رعد]','كلمات الأغنية ♪','♪ لا أعرف ♪','{\\an8}♪ نعم'];
 expect(texts(arabicRtl(srt(...lines)))).toEqual([R+'[هدير رعد]'+P,R+'كلمات الأغنية ♪'+P,R+'♪ لا أعرف ♪'+P,'{\\an8}'+R+'♪ نعم'+P]);
 const out=texts(arabicRtl(srt('.أحبك ♪','[هدير رعد]','.لا أعرف','!نعم','؟لماذا')));
 expect(out.slice(0,2)).toEqual([R+'♪ أحبك.'+P,R+'[هدير رعد]'+P]);
 expect(arabicRtl(arabicRtl(srt('.أحبك ♪','.لا أعرف','!نعم','؟لماذا')))).toBe(arabicRtl(srt('.أحبك ♪','.لا أعرف','!نعم','؟لماذا')));
});
