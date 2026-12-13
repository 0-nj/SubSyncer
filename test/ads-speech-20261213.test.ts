import { describe, expect, it } from 'vitest';
import { stripAds } from '../src/shift/ads.js';

/** The line as cue 20 of 40 ordinary lines: removed or kept by the mid-file rules. */
function removedMidFile(line:string):boolean{
  const cues=Array.from({length:40},(_,i)=>`${i+1}\n00:${String(10+i).padStart(2,'0')}:00,000 --> 00:${String(10+i).padStart(2,'0')}:02,000\n${i===19?line:'Ordinary line number '+(i+1)+'.'}\n`);
  return !stripAds(cues.join('\n'),{removeCredits:true}).content.includes(line);
}
import { aioLinkProblem } from '../src/video-sync/sources.js';

/** Lines removed in prod logs 2026-12-10..13: speech that only names an app or the word "downloaded". */
describe('speech that names Instagram/Telegram or "preuzeto" stays (2026-12-13)', () => {
  it.each([
    'قراره تو اینستاگرامتون انقلاب بشه؟',
    'در اینستاگرام خود؟',
    'عکسهاتون همه جای اینستاگرامه',
    'اینستاگرام رو برداشته.',
    'اینستاگرام پر از عکسای شما دوتاست.',
    '- Je li preuzeto?',
  ])('keeps %s', line => expect(removedMidFile(line)).toBe(false));
  it.each([
    'کانال تلگرام علي نصرابادي',
    'ایدی تلگرام NAcinema@',
    'فیلامینگو را در اینستاگرام دنبال کنید',
    '« مستر مووی را در تلگرام و اینستاگرام فالو کنید »',
    'در تلگرام:',
    'Preuzeto sa www.titlovi.com',
    'PREUZETO SA WWW.TITLOVI.COM',
    'Preuzeto sa',
  ])('still removes %s', line => expect(removedMidFile(line)).toBe(true));
});

describe('aioLinkProblem', () => {
  const origin = 'https://aio.example.com';
  it('names why a link is not opened', () => {
    expect(aioLinkProblem(undefined, origin)).toBe(':nourl');
    expect(aioLinkProblem('https://other.example.com/api/v1/debrid/playback/abcdefghij', origin)).toBe(':origin');
    expect(aioLinkProblem('http://aio.example.com/api/v1/debrid/playback/abcdefghij', origin)).toBe(':scheme');
    expect(aioLinkProblem('https://aio.example.com/api/v1/debrid/playback/abcdefghij?x=1', origin)).toBe(':query');
    expect(aioLinkProblem('https://aio.example.com/api/v1/debrid/playback/abcdefghij', origin)).toBe('');
  });
});
