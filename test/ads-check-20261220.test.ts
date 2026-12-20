import { beforeEach, describe, expect, it } from 'vitest';
import { AdMemory, resetAdMemory } from '../src/shift/ad-memory.js';
import { stripAds } from '../src/shift/ads.js';

/** Lines from the 2026-12-20 check: prod logs (speech removed) and a replay of 4,026 stored files (credits kept). */
const time = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},000`;
};
/** A 45-minute Arabic file with `text` as the cue at `at` seconds. */
function file(text: string, at: number, filler = (i: number) => `.هذا كلام عادي في الحلقة رقم ${i}`) {
  const cues: Array<[number, string]> = [];
  for (let t = 40; t <= 2700; t += 30) cues.push([t, filler(t)]);
  cues.push([at, text]);
  cues.sort((a, b) => a[0] - b[0]);
  return cues.map(([t, x], i) => `${i + 1}\n${time(t)} --> ${time(t + 2)}\n${x}`).join('\n\n') + '\n';
}
const cleaned = (text: string, at: number, filler?: (i: number) => string) => stripAds(file(text, at, filler), { removeCredits: true }).content;
const kept = (text: string, at: number) => text.split('\n').every(line => cleaned(text, at).includes(line));
const gone = (text: string, at: number) => text.split('\n').every(line => !cleaned(text, at).includes(line));
const START = 5, MID = 1300, END = 2705;

beforeEach(() => { resetAdMemory(); });

describe('speech that was removed as a credit stays', () => {
  it('a broken é (Ã©, Ă©, أ©) is not a copyright sign', () => {
    expect(kept('Ne vous inquiأ©tez pas', MID)).toBe(true);
    expect(stripAds(file('of 6-year-old JonBenĂ©t Ramsey', END, i => `This is line ${i} of the show.`), { removeCredits: true }).content).toContain('JonBenĂ©t');
  });
  it('"تمّ الضبط" (Set.) at the end of a film', () => {
    expect(kept('60%\nتمّ الضبط', END)).toBe(true);
    expect(kept('تم الضبط', END)).toBe(true);
  });
  it('an interpreter speaking and a translator note', () => {
    expect(kept('المترجم: اه ،', MID)).toBe(true);
    expect(kept('المترجم: (ريكو) تعني قضايا الجريمة المنظمة', MID)).toBe(true);
    expect(kept('المترجم : الدوق فى بريطانيا بمثابة ولي العهد', MID)).toBe(true);
  });
  it('a sentence keeps its words when a link follows it', () => {
    const out = cleaned('يا لقلبي الرقيق هذا. t.me/TurkiiSub', MID);
    expect(out).toContain('يا لقلبي الرقيق هذا.');
    expect(out).not.toContain('t.me/TurkiiSub');
  });
  it('a learned line that is speech stays at the edges', () => {
    const memory: AdMemory = resetAdMemory();
    const teach = (line: string) => {
      for (let i = 0; i < 6; i++) memory.learn(`tt${1000 + i}:1:1`, [line, `own${i}a`, `own${i}b`], [line]);
      for (let i = 0; i < 200; i++) memory.learn(`tt${5000 + i}`, ['Unrelated line', `x${i}`], ['Unrelated line']);
    };
    teach('ما زلت منقلب على ظهري');
    teach('خلامع، انا بغاية اللمعانس');
    teach('مروة عبد الغفار');
    expect(memory.learned('ما زلت منقلب على ظهري')).toBe(true);
    expect(kept('ما زلت منقلب على ظهري', END)).toBe(true);
    expect(kept('خلامع، انا بغاية اللمعانس', END)).toBe(true);
    // a learned name with no speech in it still goes
    expect(gone('مروة عبد الغفار', END)).toBe(true);
  });
  it('a screen card an AI translator once called an ad, with a number in it', () => {
    const memory = resetAdMemory();
    for (let i = 0; i < 3; i++) memory.aiAd('EPISODE 5');
    expect(kept('EPISODE 5', END)).toBe(true);
  });
});

describe('credits that stayed at the edges go', () => {
  it.each([
    'ترجمة وتعريب: AHY78',
    ':مترجم\nPHoeniX',
    'ترجمةاحمد سلام',
    'إعادة-مزامنة & تحرير',
    'إعادة-مزامنة & تح',
    'تمت مزامنته وتمزيقه بواسطة bozxphd',
    'ترجمات من قبل Mikko Lyytikäinen',
    'ترجم من قبل - Narges Sadik',
    'سحب الترجمة د. محمد حباله',
    'تعديـــــــل الترجمـــــــة  -  حــــــيدر مـــدلول',
    '<font color="#ffff00">(تعديل توقيت لترجمة شبيه توم كروز الثاني)</font>',
    '<font color="#ff8000"> █ Seraj_Alomari ∞ ترجمة وتعديل م.حسين هليبص█</font>',
    'هذه ترجمتي الأولى\nأرجو من أعماق قلبي أن تحوز على إعجابكم',
    'ترجمة عاميه , اعذروني على الاخطاء',
    'إلى اللقاء في ترجمات أخرى إن شاء الله',
    '== sync, corrected by\nelderman == @elder_man.',
    'Sync by\nAlexKay',
    'Improved Captions by Sailor420',
    'Fixed & Synced by bozxphd. Enjoy The Flick',
    'English Subtitles by\nTatiana KAMENEVA',
  ])('%s', line => {
    expect(gone(line, START)).toBe(true);
    expect(gone(line, END)).toBe(true);
  });
});

describe('site ads go anywhere', () => {
  it.each([
    'Acesse e apoie MoviesMod.lol',
    '-Official Movie downloading site: msmoviesbd.com --[Check it out]',
    'Visit bird-hd.info for more m720p Movies Encoded By BiRD',
    'www.O P E N S U B T I T L E S.org',
    '[Visit SubScene for more edited transcripts!]',
    '1XBET!',
    ': لا تنس زيارة قسمنا في منتديات سهم الغرام',
    ': زورونا في',
  ])('%s', line => expect(gone(line, MID)).toBe(true));
  it('keeps speech about sites and casinos', () => {
    expect(kept('تدور أقاويل في منتديات صيادي الجوائز', MID)).toBe(true);
    expect(kept('لا تقلق، زورونا في عطلة الأسبوع.', MID)).toBe(true);
    expect(kept('No podrás entrar en un casino.', MID)).toBe(true);
  });
});

describe('a translator card a few minutes in goes', () => {
  it.each([
    ['ترجمة :\nTamodo_Egypt', 239],
    ['الترجمة والتعديل للعربية\nADNAN SH.BEDFORD', 171],
    ['@N_Almoammar و neutral 84 :ترجمة', 239],
    ['Crunchyroll\n:ترجمة', 167],
    ['<font color="#eecd11">ترجمة فريق كلكامش</font>\n( حسن آعرجي ! أكرم ناصر )', 457],
  ] as Array<[string, number]>)('%s', (line, at) => expect(gone(line, at)).toBe(true));
  it('keeps speech about translating there', () => {
    expect(kept('هل يمكنك الترجمة؟\nنعم', 239)).toBe(true);
    expect(kept('- ترجمة؟\n- جون', 239)).toBe(true);
    expect(kept('الترجمة', 239)).toBe(true);
    expect(kept('ترجمة :\nTamodo_Egypt', 900)).toBe(true);
  });
});
