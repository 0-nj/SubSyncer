/**
 * Checks and fixes for AI Arabic, after the ideas in AMS Localization's arabic_post_qa / gender_number_checks
 * (github.com/9jfcc/ams-localization, MIT); written here.
 *  - persianLetters: ک → ك, ی → ي/ى (the model sometimes types Persian letters)
 *  - balanceLines:   lines over 42 characters split into two, bottom line the longer, never after a preposition
 *  - arabicProblems: what a second pass should fix (dialect words in Fusha, translationese, lost dual, "2 أيام",
 *                    English left in the line, a term translated word for word, letters of another script or a Latin
 *                    acronym inside the Arabic, "you" forms that contradict the model's own "g" or the cast list)
 */
import { foldArabic, forbiddenUsed, termUsed, type Term } from './terms/genre-terms.js';
import { hintGender } from './hint-gender.js';

/** Common words that end in alef maqsura: a Persian ی at their end is ى, elsewhere ي. */
const MAQSURA = new Set(('على إلى حتى متى لدى سوى مستوى معنى مستشفى أعلى أدنى أقصى أقوى أولى أخرى كبرى صغرى فتى موسيقى ' +
  'ليلى منى هدى سلمى بقى مضى أتى رأى مشى جرى لقى سعى ألقى أبقى أنثى ذكرى شكوى فوضى مبنى منتهى أذى هوى عسى لدى أمسى أضحى').split(' ').map(w => w.slice(0, -1)));
export function persianLetters(text: string): string {
  if (!/[کی۰-۹]/.test(text)) return text;
  return text.replace(/ک/g, 'ك')
    .replace(/([ء-يی]*)ی(?![ء-يیً-ٟ])/g, (_all, stem: string) => stem + (MAQSURA.has(stem.replace(/ی/g, 'ي')) ? 'ى' : 'ي'))
    .replace(/ی/g, 'ي')
    .replace(/[۰-۹]/g, d => String.fromCharCode(d.charCodeAt(0) - 0x06f0 + 0x0660));
}

export const MAX_LINE = 42;
/** A line never ends on these (preposition, particle, article-like word): the next word belongs with it. */
const DANGLING = new Set(('في على من الى عن مع حتى منذ عند بين لدى نحو ضد بعد قبل فوق تحت امام خلف دون بلا حول عبر لا لم لن ان قد لقد سوف لكن ' +
  'لكي كي او ثم و ف بل هل اذا لو لان كان عندما حين بينما كما مثل يا الذي التي الذين هذا هذه ذلك تلك هؤلاء كل بعض غير ليس ما').split(' '));
const visible = (s: string) => s.replace(/<[^<>]*>|\{[^{}]*\}/g, '').length;
/** One cue's text in at most two lines of up to MAX_LINE characters where possible: the break sits nearest the
 *  middle with the bottom line the longer, never after a dangling word or between a number and its noun. Two
 *  speakers ("- …" lines) and styled lines are left alone. */
export function balanceLines(text: string): string {
  const lines = text.split('\n');
  if (lines.every(line => visible(line) <= MAX_LINE) || lines.length > 2 || /[<{]/.test(text)) return text;
  if (lines.length === 2 && lines.every(line => /^\s*[-–—]/.test(line))) return text;
  const words = lines.join(' ').split(/\s+/).filter(Boolean);
  if (words.length < 2) return text;
  const total = words.join(' ').length;
  let best = -1, bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const top = words.slice(0, i).join(' '), bottom = words.slice(i).join(' ');
    const last = foldArabic(words[i - 1]!).replace(/[^ء-ي0-9٠-٩]/g, '');
    let score = Math.abs(bottom.length - top.length) + (top.length > bottom.length ? 4 : 0);
    if (DANGLING.has(last)) score += 100;
    if (/^[0-9٠-٩]+$/.test(last)) score += 100;
    if (Math.max(top.length, bottom.length) > MAX_LINE) score += 50 + Math.max(top.length, bottom.length) - MAX_LINE;
    if (score < bestScore) { bestScore = score; best = i; }
  }
  if (best < 0 || total <= MAX_LINE) return text;
  return words.slice(0, best).join(' ') + '\n' + words.slice(best).join(' ');
}

/** Colloquial words a Fusha translation must not use (AMS register policy), compared after folding. */
const DIALECT_WORDS = new Set(['عشان', 'علشان', 'اللي', 'ايش', 'شو', 'ليش', 'وش', 'هيك', 'هلق', 'بدي', 'بدك', 'دلوقتي', 'دلوقت', 'كده', 'كدا', 'ازاي', 'فين', 'ليه', 'مش', 'اوي', 'امبارح', 'النهارده', 'عايز', 'عاوز', 'شلون', 'مو', 'ايه', 'اكو', 'ماكو', 'هسه', 'برشا']);
const DIALECT_PHRASES = ['هيا عاد', 'يلا عاد', 'يا عم', 'خلاص بقي', 'ولا يهمك'];
const TRANSLATIONESE: Array<[RegExp, string]> = [
  [/(?:^|\s)(?:قام|قامت|قاموا|قمت|قمنا|يقوم|تقوم|يقومون|ساقوم|سنقوم)\s+ب/, '"قام بـ" + verbal noun: use the verb itself'],
  [/(?:^|\s)(?:تم|يتم|سيتم|تمت)\s+[ء-ي]/, '"تم" + verbal noun: use the passive verb (قُتل، سُرق)'],
  [/هيا يا رجل/, '"هيا يا رجل" for "Come on, man": say it naturally'],
  [/انه من المستحيل/, '"إنه من المستحيل": write يستحيل'],
];
const SOURCE_DUAL = /\b(?:you two|both of you|you both|the two of you|you guys both)\b/i;
const ARABIC_DUAL = /(?:انتما|هما|كما|تما)(?![ء-ي])|[ء-ي]{2,}(?:ان|ين|تان|تين)(?![ء-ي])/;
/** English words an Arabic line should not keep: lowercase words (names, brands and acronyms are capitalised). */
const LATIN_LEFTOVER = /(?<![A-Za-z])[a-z][a-z'-]{2,}(?![A-Za-z])/;

/** Letters of a script that never belongs in an Arabic line (Haiku wrote غريتا أبشتراイター, 2026-12-08). */
const OTHER_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Greek}\p{Script=Thai}\p{Script=Devanagari}\u30fc]+/u;
/** An acronym copied from the source in Latin letters (CIA, MI6, FBI). */
const LATIN_ACRONYM = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,5}(?![A-Za-z0-9])/g;

/** "Martha Schmitt (f), Aaron (m)" → each name word with its gender; a word both genders share (a family name) is left out. */
export function castGenderWords(characters: string | undefined): Map<string, 'm' | 'f'> {
  const found = new Map<string, 'm' | 'f' | null>();
  for (const part of (characters ?? '').split(/,\s*/)) {
    const match = /^(.+?)\s*\((m|f)\)$/.exec(part.trim());
    if (!match) continue;
    for (const word of match[1]!.split(/[\s.]+/)) {
      if (word.length < 3 || !/^\p{Lu}/u.test(word) || TITLE_WORDS.has(word.toLowerCase())) continue;
      const had = found.get(word);
      found.set(word, had === undefined || had === match[2] ? match[2] as 'm' | 'f' : null);
    }
  }
  return new Map([...found].filter((entry): entry is [string, 'm' | 'f'] => entry[1] !== null));
}
const TITLE_WORDS = new Set('mr mrs miss ms dr doctor sir lady lord colonel general captain major officer agent detective professor father mother sister brother aunt uncle king queen prince princess'.split(' '));
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A listed name called in the line ("Martha, wait", "Where are you, Martha?"): that person is the one addressed. */
function addressedByName(source: string, cast: Map<string, 'm' | 'f'>): [string, 'm' | 'f'] | undefined {
  const plain = source.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [name, gender] of cast) {
    const n = escapeRe(name);
    if (new RegExp(`(?:^|[.!?]\\s+)(?:[-–]\\s*)?(?:Oh,?\\s+|Hey,?\\s+)?${n}\\s*(?:!|,(?!\\s*(?:and|or|\\p{Lu}[\\p{L}'-]*\\s*(?:,|and\\b|or\\b))))|,\\s*${n}\\s*[.!?…]*$`, 'u').test(plain)) return [name, gender];
  }
  return undefined;
}
/** The speaker label at the start of the cue ("MARTHA:"), if it names a listed character. */
function labelledSpeaker(source: string, cast: Map<string, 'm' | 'f'>): [string, 'm' | 'f'] | undefined {
  const label = /^\s*(?:[-–]\s*)?([A-Z][A-Z .'-]{1,24}):/.exec(source.replace(/<[^<>]*>|\{[^{}]*\}/g, ''))?.[1];
  if (!label) return undefined;
  for (const [name, gender] of cast) if (label.split(/\s+/).some(word => word === name.toUpperCase())) return [name, gender];
  return undefined;
}
/** Second-person endings the prompt asks the model to mark when gender is ambiguous: ـكَ ـتَ (a man), ـكِ ـتِ (a woman). */
const YOU_MASCULINE = /[\u062a\u0643]\u064e(?![\u0621-\u064a])/, YOU_FEMININE = /[\u062a\u0643]\u0650(?![\u0621-\u064a])/;
const genderWord = (g: 'm' | 'f') => g === 'f' ? 'a woman: use feminine forms (أنتِ، لكِ، اذهبي)' : 'a man: use masculine forms (أنتَ، لكَ، اذهب)';
/** Problems with whom the line is between: the model's own "g" against the cast list and against its own "you" endings. */
export function genderProblems(source: string, arabic: string, g: string | undefined, characters: string | undefined): string[] {
  // a cue with two speakers ("- …" on each line) has no single speaker or addressee
  if (source.split('\n').filter(line => /^\s*(?:<[^<>]*>)*\s*[-–]/.test(line)).length >= 2) return [];
  const out: string[] = [], cast = castGenderWords(characters);
  const stated = /^([mfp?])>([mfp?])$/.exec((g ?? '').replace(/\s+/g, ''));
  let addressee = stated?.[2] as 'm' | 'f' | 'p' | '?' | undefined;
  const called = cast.size ? addressedByName(source, cast) : undefined;
  if (called) {
    if (addressee && addressee !== called[1] && addressee !== 'p') out.push(`${called[0]}, who is addressed in this line, is ${genderWord(called[1])}`);
    addressee = called[1];
  }
  const speaker = cast.size ? labelledSpeaker(source, cast) : undefined;
  if (speaker && stated && stated[1] !== '?' && stated[1] !== speaker[1]) out.push(`the speaker ${speaker[0]} is ${genderWord(speaker[1])} when speaking about herself or himself`);
  const plain = arabic.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ');
  if (!out.length && addressee === 'f' && YOU_MASCULINE.test(plain) && !YOU_FEMININE.test(plain)) out.push(`"you" is written for a man, but the person addressed is ${genderWord('f')}`);
  if (!out.length && addressee === 'm' && YOU_FEMININE.test(plain) && !YOU_MASCULINE.test(plain)) out.push(`"you" is written for a woman, but the person addressed is ${genderWord('m')}`);
  return out;
}

/**
 * The hint's own gender forms (hint-gender.ts) against the model's "g" and its "you" endings: a hint that plainly says
 * "you, a man" under a line the model gave to a woman is sent back (GPT-6 Luna Pro, Breaking Bad 1x01, 2026-12-09).
 */
export function hintProblems(source: string, arabic: string, hint: string | undefined, g: string | undefined): string[] {
  if (!hint || source.split('\n').filter(line => /^\s*(?:<[^<>]*>)*\s*[-–]/.test(line)).length >= 2) return [];
  const found = hintGender(hint);
  if (!found.speaker && !found.addressee) return [];
  const stated = /^([mfp?])>([mfp?])$/.exec((g ?? '').replace(/\s+/g, ''));
  const out: string[] = [];
  const who = (x: 'm' | 'f') => x === 'f' ? 'a woman' : 'a man';
  if (found.addressee && stated && (stated[2] === 'm' || stated[2] === 'f') && stated[2] !== found.addressee) out.push(`the hint's verb forms show the person addressed is ${who(found.addressee)}, but g says ${stated[2]}: use ${genderWord(found.addressee)} unless the hint belongs to another line`);
  if (found.speaker && stated && (stated[1] === 'm' || stated[1] === 'f') && stated[1] !== found.speaker) out.push(`the hint's verb forms show the speaker is ${who(found.speaker)}, but g says ${stated[1]}: the speaker is ${who(found.speaker)} unless the hint belongs to another line`);
  if (!out.length && found.addressee) {
    const plain = arabic.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ');
    const wrong = found.addressee === 'f' ? YOU_MASCULINE.test(plain) && !YOU_FEMININE.test(plain) : YOU_FEMININE.test(plain) && !YOU_MASCULINE.test(plain);
    if (wrong) out.push(`"you" is written for ${found.addressee === 'f' ? 'a man' : 'a woman'}, but the hint's verb forms show the person addressed is ${genderWord(found.addressee)}`);
  }
  return out;
}

export interface ProblemOptions { dialect?: boolean; terms?: Term[]; /** the model's "g" for this cue */ gender?: string; /** context.characters */ characters?: string;
  /** the voice heard during the line (voice.ts, self-hosted servers only) */ voice?: 'low' | 'high';
  /** the voice of the line answered, probably the person addressed (voice.ts voiceHints) */ to?: 'low' | 'high';
  /** the same moment in a Hebrew or Slavic subtitle (oracle.ts) */ hint?: string }

/** "Miss Akhmedova?" answered آنية ("vessel", Gemini 3.8 Flash, 2026-12-09): a title before a name must be there in Arabic. */
const TITLES: Array<[RegExp, RegExp, string]> = [
  [/\bMiss\s+\p{Lu}/u, /آنس|انس/, 'آنسة'],
  [/\b(?:Mrs|Ms)\.?\s+\p{Lu}/u, /سيد|مدام|مدموازيل|انس/, 'السيدة'],
  [/\bMr\.?\s+\p{Lu}/u, /سيد|سير|استاذ/, 'السيد'],
];
export function titleProblems(source: string, arabic: string): string[] {
  const folded = foldArabic(arabic);
  for (const [re, ar, word] of TITLES) if (re.test(source) && !ar.test(folded)) return [`the title "${re.exec(source)![0].split(/\s/)[0]}" before the name is missing or misspelled: write ${word}`];
  return [];
}

/** The voice heard during a line against the speaker in the model's "g": a high voice speaking as a man, or a low one as a woman. */
export function voiceProblems(voice: 'low' | 'high' | undefined, g: string | undefined, to?: 'low' | 'high'): string[] {
  const [, speaker, addressee] = /^([mfp?])>([mfp?])?/.exec((g ?? '').replace(/\s+/g, '')) ?? [];
  if (voice === 'high' && speaker === 'm') return ['the voice heard in this line is high (a woman, or a child): check that the speaker is not a woman'];
  if (voice === 'low' && speaker === 'f') return ['the voice heard in this line is low (a man): check that the speaker is not a man'];
  // the answering voice is only "probably" the addressee: flagged once for a second look, and the model may keep its choice
  if (to === 'high' && addressee === 'm') return ['the voice answering in this back-and-forth is a woman\'s: check that "you" is not a woman'];
  if (to === 'low' && addressee === 'f') return ['the voice answering in this back-and-forth is a man\'s: check that "you" is not a man'];
  return [];
}

/**
 * Two people talking: one line is "m>f" and the next, said within a second and a half, must be the same speaker again
 * ("m>f") or the reply ("f>m"). Anything else ("m>m" after "m>f") turns a person's gender round mid-exchange, the error
 * reviewers found most often in the bugged-flat scene (2026-12-09). Lines with two speakers are skipped; the later line
 * is flagged, since the earlier one may be the right one.
 */
export function conversationFlips(cues: Array<{ id: number; start: number; end: number; text: string }>, genders: Map<number, string>): Map<number, string> {
  const out = new Map<number, string>();
  const parse = (id: number) => /^([mf])>([mf])$/.exec((genders.get(id) ?? '').replace(/\s+/g, ''));
  const twoSpeakers = (text: string) => text.split('\n').filter(line => /^\s*(?:<[^<>]*>)*\s*[-–]/.test(line)).length >= 2;
  for (let i = 1; i < cues.length; i++) {
    const a = cues[i - 1]!, b = cues[i]!;
    if (b.start - a.end > 1500 || twoSpeakers(a.text) || twoSpeakers(b.text)) continue;
    const x = parse(a.id), y = parse(b.id);
    if (!x || !y) continue;
    const same = x[1] === y[1] && x[2] === y[2], reply = x[1] === y[2] && x[2] === y[1];
    if (!same && !reply) out.set(b.id, `the line before is ${x[1]}>${x[2]} (speaker>addressee) and this one ${y[1]}>${y[2]}: in a two-person exchange this line is said by the same person again (${x[1]}>${x[2]}) or is the reply (${x[2]}>${x[1]}); check who speaks to whom`);
  }
  return out;
}
/** Short English reasons for the repair pass; empty when the line looks right. */
export function arabicProblems(source: string, arabic: string, options: ProblemOptions = {}): string[] {
  const out: string[] = [], plain = arabic.replace(/<[^<>]*>|\{[^{}]*\}/g, ' '), folded = foldArabic(plain);
  // a line with no Arabic at all is the untranslated pass's business (or a line kept in its source text on purpose)
  if (!/[\u0621-\u064a]/.test(plain)) return [];
  if (!options.dialect) {
    const words = folded.split(/[^ء-ي]+/).filter(Boolean).map(w => w.replace(/^(?:و|ف)(?=..)/, ''));
    const found = [...new Set(words.filter(w => DIALECT_WORDS.has(w)))];
    const phrases = DIALECT_PHRASES.filter(p => folded.includes(p));
    if (found.length || phrases.length) out.push(`colloquial dialect word (${[...found, ...phrases].join('، ')}): write Simplified Modern Standard Arabic`);
    if (SOURCE_DUAL.test(source) && !ARABIC_DUAL.test(folded)) out.push(`the source says "${SOURCE_DUAL.exec(source)![0]}": address two people with the dual (أنتما، تعاليا، لكما)`);
  }
  for (const [re, reason] of TRANSLATIONESE) if (re.test(folded)) out.push('translationese: ' + reason);
  if (/(?:^|\s)[2٢]\s+[ء-ي]/.test(plain)) out.push('"2 + noun": write the dual as one word (يومان، رجلان)');
  // a stray English word in an Arabic line (at least 60% Arabic letters, or one or two English words); more English is the untranslated pass's case
  const arabicLetters = (plain.match(/[\u0621-\u064a]/g) ?? []).length, latinLetters = (plain.match(/[A-Za-z]/g) ?? []).length;
  const latinWords = (plain.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length;
  const latin = arabicLetters >= (arabicLetters + latinLetters) * 0.6 || (latinWords <= 2 && arabicLetters >= 3) ? LATIN_LEFTOVER.exec(plain.replace(/https?:\S+/g, '')) : null;
  // only a word copied from the source counts: anything else may be a name the model wrote in lower case
  if (latin && new RegExp(`(?<![A-Za-z])${latin[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`, 'i').test(source)) out.push(`English word "${latin[0]}" left in the Arabic: translate it`);
  const other = OTHER_SCRIPT.exec(plain);
  if (other && !OTHER_SCRIPT.test(source)) out.push(`letters of another alphabet ("${other[0]}") inside the Arabic: write the whole word in Arabic letters`);
  const acronyms = [...new Set([...plain.matchAll(LATIN_ACRONYM)].map(m => m[0]).filter(word => new RegExp(`(?<![A-Za-z0-9])${word}(?![A-Za-z0-9])`).test(source)))];
  if (acronyms.length) out.push(`acronym ${acronyms.join(', ')} left in Latin letters: write it in Arabic, by meaning or spelled out in Arabic letters`);
  out.push(...genderProblems(source, arabic, options.gender, options.characters), ...titleProblems(source, plain), ...voiceProblems(options.voice, options.gender, options.to));
  // the hint is checked only when the cast list and the line itself found nothing: one reason per line is enough
  if (!out.some(p => /addressed|speaker/.test(p))) out.push(...hintProblems(source, arabic, options.hint, options.gender));
  for (const term of options.terms ?? []) {
    if (!termUsed(term, source)) continue;
    const bad = forbiddenUsed(term, plain);
    if (bad.length) out.push(`"${term.term}" means ${term.means ?? ''}${term.ar?.length ? ' (' + term.ar.slice(0, 2).join(' / ') + ')' : ''}, not ${bad.join('، ')}`);
  }
  return out;
}
