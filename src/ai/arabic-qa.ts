/**
 * Checks and fixes for AI Arabic, after the ideas in AMS Localization's arabic_post_qa / gender_number_checks
 * (github.com/9jfcc/ams-localization, MIT); written here.
 *  - persianLetters: ک → ك, ی → ي/ى (the model sometimes types Persian letters)
 *  - balanceLines:   lines over 42 characters split into two, bottom line the longer, never after a preposition
 *  - arabicProblems: what a second pass should fix (dialect words in Fusha, translationese, lost dual, "2 أيام",
 *                    English left in the line, a term translated word for word, letters of another script or a Latin
 *                    acronym inside the Arabic, "you" forms that contradict the model's own "g" or the cast list,
 *                    a verb not shortened after أن / لن / لم, "you" in the plural for two people)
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
  // only after a noun with ال: "أمر خاص بي" (private to me) is right
  [/(?:^|[^ء-ي])[وفبك]?(?:ال|لل)[ء-ي]+\s+(?:ال|لل)خاص(?:ه|ين|ون|ان|تين|تان|ات)?\s+ب(?:ي|ك|كم|كما|كن|ه|ها|هم|هما|هن|نا)(?![ء-ي])/, '"الخاص بك": attach the possessive (سيارتك، هاتفي)'],
  // بشكل عام / خاص / ما are idioms
  [/(?:^|[^ء-ي])بشكل\s+(?!(?:عام|خاص|ما|او)(?![ء-ي]))[ء-ي]/, '"بشكل" + adjective: use an adverb or comparative (أفضل، بسرعة، دائماً) unless it is about a shape'],
];

/** "لقد وصلت" → "وصلت": the English perfect carried over. Dropped only at the start of a sentence and before a verb
 *  that cannot be read as an order without it ("لقد غادروا" → "غادروا" would say "leave!"), and kept where the source
 *  stresses the fact ("I did tell you"). */
const NEEDLESS_LAQAD = /(^|[\n.!؟?،…:"«]\s*|-\s*)لقد\s+(?=(?:كان|كانا|كانوا|كن|كنا|[ء-يً-ْ]{2,}ت[ً-ْ]?(?:ك|كم|كما|ه|ها|هم|هما|ني|نا)?[ً-ْ]?)(?![ء-يً-ْ]))/g;
const STRESSED = /\b(?:did|do|does|really|indeed|truly|certainly)\b/i;
export function dropLaqad(source: string, arabic: string): string {
  return STRESSED.test(source) ? arabic : arabic.replace(NEEDLESS_LAQAD, '$1');
}
// not "you're both": "you're both a coward and a liar" is one person
const SOURCE_DUAL = /\b(?:you two|both of you|you both|the two of you|you guys both|the pair of you|n?either of you)\b/i;
const ARABIC_DUAL = /(?:انتما|هما|كما|تما)(?![ء-ي])|[ء-ي]{2,}(?:ان|ين|تان|تين)(?![ء-ي])/;
/** English words an Arabic line should not keep: lowercase words (names, brands and acronyms are capitalised). */
const LATIN_LEFTOVER = /(?<![A-Za-z])[a-z][a-z'-]{2,}(?![A-Za-z])/;

/** Letters of any script that never belongs in an Arabic line: everything but Arabic and Latin
 *  (Haiku wrote غريتا أبشتراイター, 2026-12-08; Georgian, Bengali and Armenian letters turned up too). */
const OTHER_SCRIPTS = /(?:(?=[\p{L}\p{M}])[^\p{Script=Arabic}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]|\u30fc)+/gu;
/** The first run of another alphabet in an Arabic line. A run the source itself shows beside Latin or Arabic text (a sign,
 *  a quoted word) belongs there; a source wholly in that alphabet excuses nothing. */
export function strayLetters(source: string, arabic: string): string | undefined {
  if (arabic === source) return undefined;
  const mixed = /[\p{Script=Latin}\p{Script=Arabic}]/u.test(visibleText(source));
  return (visibleText(arabic).match(OTHER_SCRIPTS) ?? []).find(run => !(mixed && source.includes(run)));
}
const visibleText = (text: string) => text.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ');
const letterMap = (from: string, to: string) => { const list = to.split(' '); return [...from].map((c, i): [string, string] => [c, list[i] === '-' ? '' : list[i]!]); };
/** Letter for letter, for the alphabets a name can be spelled over from. */
const LETTERS = new Map([
  ...letterMap('אבגדהוזחטיכךלמםנןסעפףצץקרשת', 'ا ب غ د ه و ز ح ت ي ك ك ل م م ن ن س ع ف ف تس تس ك ر ش ت'),
  ...letterMap('абвгдеёжзийклмнопрстуфхцчшщъыьэюяіїєґ', 'ا ب ف غ د ي يو ج ز ي ي ك ل م ن و ب ر س ت و ف خ تس تش ش ش - ي - ي يو يا ي ي ي غ'),
  ...letterMap('αβγδεζηθικλμνξοπρσςτυφχψω', 'ا ف غ د ي ز ي ث ي ك ل م ن كس و ب ر س س ت ي ف خ بس و'),
]);
/** Three or more words of another alphabet, and more of them than Arabic ones. */
function foreignSentence(text: string): boolean {
  const words = visibleText(text).match(/[\p{L}\p{M}'׳״]{2,}/gu) ?? [];
  const foreign = words.filter(word => /[^\p{Script=Arabic}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(word)).length;
  return foreign >= 3 && foreign > words.filter(word => /\p{Script=Arabic}/u.test(word)).length;
}
/**
 * The last word on letters of another alphabet: the model is asked again first (provider.ts), and what still has them is
 * respelled in Arabic letters (דרגונסטון → درغونستون), or loses them where no letter map exists. Hebrew hints left Hebrew
 * letters in 37 of 114 files (2026-12-20/21), against 1 of 167 without them.
 */
export function arabicLettersOnly(source: string, text: string): string {
  if (!strayLetters(source, text)) return tidyMarks(source, text);
  // A whole sentence in another alphabet is not a name to respell: letter for letter it came out as "سفيدرمن نمتسا بديرا"
  // (Hebrew hints, prod 2026-12-24). The source line stays, and the shared catalog counts it as untranslated.
  if (foreignSentence(text)) return source;
  const mixed = /[\p{Script=Latin}\p{Script=Arabic}]/u.test(visibleText(source));
  const out = text.replace(/(<[^<>]*>|\{[^{}]*\})|((?:(?=[\p{L}\p{M}])[^\p{Script=Arabic}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]|\u30fc|(?<=\p{Script=Hebrew})['׳](?=\p{Script=Hebrew}|(?![\p{L}])))+)/gu, (all: string, tag: string | undefined, run: string, at: number, whole: string) => {
    if (tag || (mixed && source.includes(run))) return all;
    const plain = run.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/ג['׳]/g, 'ج').replace(/צ['׳]|ץ['׳]/g, 'تش').replace(/ז['׳]/g, 'ج').replace(/וו/g, 'ו').replace(/יי/g, 'י').replace(/['׳]/g, '');
    // a closing ה spells the "a" of a name (נורה → نورا), unless the word goes on in Arabic letters
    const ends = !/^[\p{L}\p{M}]/u.test(whole.slice(at + run.length));
    return [...plain].map((c, i, list) => ends && c === 'ה' && i === list.length - 1 && i > 0 ? 'ا' : /\p{Script=Arabic}/u.test(c) ? c : LETTERS.get(c) ?? '').join('');
  }).replace(/[ \t]{2,}/g, ' ').replace(/ +(?=\n|$)/g, '');
  // nothing readable left: the line stays as it was rather than vanish
  return /[\p{L}\p{N}]/u.test(visibleText(out)) ? tidyMarks(source, out) : text;
}
/** A vowel sign of another alphabet sitting on an Arabic letter (بּوبي) and Hebrew punctuation (جو هو־جين). */
const FOREIGN_MARK = /(?<=^|[\p{Script=Arabic}\p{Script=Common}\p{Script=Inherited}])(?:(?=\p{M})[^\p{Script=Arabic}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])+/gu;
const tidyMarks = (source: string, text: string) => text === source || /\p{Script=Hebrew}/u.test(text.replace(/[־׳״]|\p{M}/gu, '')) ? text
  : text.replace(FOREIGN_MARK, '').replace(/־/g, '-').replace(/״/g, '"').replace(/׳/g, "'");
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
/* ---- Grammar of Modern Standard Arabic. Every rule is closed or shape-checked: a false alarm costs a paid request. ---- */
const set = (words: string) => new Set(words.split(' '));
/** Without tashkeel, but with the hamza and ى kept (foldArabic drops them, and here they tell a verb from a noun). */
const unvowel = (word: string) => word.replace(/[ً-ٰٟـ]/g, '');
interface Word { raw: string; word: string; /** nothing but white space before it */ joined: boolean }
function wordsOf(plain: string): Word[] {
  let end = 0;
  return [...plain.matchAll(/[ء-غف-ي][ء-ٰٟ]*/g)].map(m => {
    const joined = /^\s+$/.test(plain.slice(end, m.index)); end = m.index + m[0].length;
    return { raw: m[0], word: unvowel(m[0]), joined };
  });
}
/** "النساء لن ينجون": the ن of the feminine plural stays, so a line about women is left alone. */
const WOMEN = /\b(?:women|girls|ladies|sisters|daughters|mothers|wives|moms|nuns)\b/i, WOMEN_AR = /(?:^|[^ء-ي])(?:[وف]?(?:هن|انتن)|\S{0,3}(?:نساء|فتيات|بنات|سيدات|اخوات|امهات))(?![ء-ي])/;
/** Two-letter stems of weak verbs (ending in a vowel, or beginning with a dropped و): تبقين is "you stay", while تخمين, تأمين or تشرين are nouns. */
const DEFECTIVE = set('بق نس مش عط أت كف بك حك رم خش رض عن بن قض جر نه خف دع رج خل نج شف غن حم قع صل جد ضع قف ثق هب رث');
const HOLLOW_A = set('نام خاف غار هاب حار شائ');
/** The verb of the five (تفعلين، يفعلون، يفعلان) that keeps its ن, split into stem and ending. `noun`: a noun could stand
 *  here too (أن is also أنّ), so the stem must look like a verb. A ن of the root (يكون، تبين، يتعاون، تستعين) is not an ending. */
function fiveVerb(word: string, noun: boolean): { stem: string; ending: string; suffix: string } | undefined {
  const m = /^([يت])([ء-ي]+?)(ون|ين|ان)(ني|هما|هم|هن|ها|ه|كما|كم|ك)?$/.exec(word);
  if (!m) return undefined;
  const [, prefix, body, ending, suffix = ''] = m as unknown as [string, string, string, string, string?];
  if (ending === 'ين' && prefix === 'ي') return undefined;
  if (/^(?:ت|ست)?.$/.test(body) && !(body === 'ر' && ending !== 'ان')) return undefined; // يخون، يتبين، يستعين; but يرون is "they see"
  if (/ا$/.test(body) || (ending !== 'ان' && /ي$/.test(body)) || (ending === 'ان' && body.length < 3)) return undefined; // يعاون، تونسيين، يهان
  if (noun) {
    if (/^(?:ا|ي(?!أس)|وأم|هودي|لفز|مثال|ذكار|ركم|رجما|لميذ)/.test(body) || /^..ي.$/.test(body)) return undefined; // تاجرين، تيتان، تقريرين
    if (prefix === 'ت' && ending !== 'ان' && body.length === 2 && !DEFECTIVE.has(body)) return undefined;
    if (/^.ا.$/.test(body) && !HOLLOW_A.has(body)) return undefined; // تمارين
    if (/^..ا.$/.test(body) && !/^(?:.[تطد]|ن)/.test(body)) return undefined; // تمثالين; but تحتاجين
    if (prefix === 'ت' && /ت$/.test(body) && !/^(?:أت|صمت|ثبت|سكت|لتفت|كبت)$/.test(body)) return undefined; // تذكرتين
  }
  return { stem: prefix + body, ending, suffix };
}
/** A name written like such a verb (Tyson تايسون, Trenton ترينتون) after أنّ. */
const NAME_LIKE_VERB = /\b(?!Then\b|Than\b|Children\b|Again\b)(?:T|Y|Ch|J)[a-z]*(?:n|ns|ne|nes)\b/;
/** لم is also لِمَ "why", which leaves the verb as it is: only a line that cannot be asking why is checked. */
const ASKS_WHY = /\b(?:why|what|how come)\b/i, NEGATIVE = /n['’]t\b|\b(?:not|never|no|nobody|nothing|none|neither|nor|without|cannot)\b/i;

/** Hollow verbs whose long vowel goes after لم. Only those without a common form II twin: لم يغيّر، لم يصوّر، لم يفوّت،
 *  لم يعيّن، لم يقيّم are right and look the same without the shadda. */
const HOLLOW = set('قول كون عود موت فوز زور قود دوم توب صوم سود ثور ذوق جوز بوح لوم قوم صون خون روق لوذ دوس جول حوم فوق ' +
  'عيش بيع صير غيب زيد عيد ريد جيب صيب ضيف ثير دير فيد طيع بيت ميل شير خيف هين دين حيط ' +
  'نام خاف شاء كاد زال نال غار هاب قال نهار نقاد نحاز نساب حتاج ختار رتاح شتاق زداد عتاد غتال جتاز متاز صطاد رتاب حتال رتاد قتاد');
const FINAL_WAW = set('نج دع شك رج بد خل سم عل غز عف مح تل صح ند حب جث غد نم دن صب هف');
const FINAL_ALEF = set('ر نس لق تلق خش رض رع نه سع تخط تحد تمن تول تبن');
const OBJECT = '(ني|نا|هما|هم|هن|ها|ه|كما|كم|ك)?';
const HOLLOW_RE = new RegExp(`^([يتنأ])([ء-ي]+?)${OBJECT}$`);
/** The shortened form of a verb left long after لم (ينهار → ينهر, يبقى → يبق), or undefined when it is right or unsure. */
function shortened(raw: string, word: string, next: string, source: string): string | undefined {
  const hollow = /ّ/.test(raw) ? null : [...hollowSplits(word)].find(([, body, suffix]) => (HOLLOW.has(body) || /^ست.ي.$/.test(body)) && !(suffix && /^(?:عود|قوم|كون)$/.test(body)));
  if (hollow) {
    const [prefix, body, suffix] = hollow;
    // the form II twins that do occur: لم يكوّن صداقات, لم أزوّر التوقيع, لم أعوّد نفسي, لم يخوّنه
    if (body === 'كون' && (/\b(?:form|ma[dk]e|buil[dt]|creat)/i.test(source) || /^(?:صداق|رأي|فكرة|ثروة|فريق|عائل|أسرة|علاق|انطباع)/.test(next))) return undefined;
    if (body === 'زور' && /\b(?:forg|fak|falsif|counterfeit|rig)/i.test(source)) return undefined;
    if (body === 'عود' && /^نفس/.test(next) || body === 'خون' && /traitor/i.test(source)) return undefined;
    return prefix + body.replace(/[اوي](.)$/, '$1') + suffix;
  }
  let m = /^([يتنأ][ء-ي]+)ى$/.exec(word); if (m) return m[1];
  m = /^([يتنأ])([ء-ي]+)و$/.exec(word); if (m && FINAL_WAW.has(m[2]!)) return m[1]! + m[2];
  // not after ت: تعطي may be a woman's تعطي, which is right; nor ـني (يخبرني) and يحيي → يحي
  m = /^([يأن])([ء-ي]{2,})ي$/.exec(word); if (m && !/[نح]$/.test(m[2]!) && !/^(?:نفسي|أهلي|أختي)$/.test(word)) return m[1]! + m[2];
  m = /^([يأن])([ء-ي]{2,})ي(هما|هم|ها|ه|كم|ك)$/.exec(word); if (m && !/ا$|^(?:ت|ست).$/.test(m[2]!)) return m[1]! + m[2] + m[3];
  // a listed verb only: لم يقتلاه "the two did not kill him" is right
  m = /^([يتنأ])([ء-ي]+)ا(ني|هما|هم|ها|ه|كم|ك)$/.exec(word); if (m && FINAL_ALEF.has(m[2]!)) return m[1]! + m[2] + m[3];
  return undefined;
}
function* hollowSplits(word: string): Generator<[string, string, string]> {
  if (!/^[يتنأ]/.test(word)) return;
  yield [word[0]!, word.slice(1), ''];
  const m = HOLLOW_RE.exec(word); if (m?.[3]) yield [m[1]!, m[2]!, m[3]];
}

/** أن تستخفين → أن تستخفي, لم ينهار → لم ينهر: the verb after a particle that shortens it. */
function moodProblems(source: string, plain: string, words: Word[]): string[] {
  const wrong: string[] = [];
  const women = WOMEN.test(source) || WOMEN_AR.test(foldArabic(plain)), question = /[؟?]/.test(plain) || /\?/.test(source);
  const maybeWhy = ASKS_WHY.test(source) || (question && !NEGATIVE.test(source));
  for (let i = 0; i < words.length - 1; i++) {
    const particle = words[i]!.word.replace(/^[وف](?=(?:أن|لن|لم|كي|لكي|لئلا|كيلا|لكيلا)$)/, '');
    if (!/^(?:أن|لن|لم|ألم|أولم|كي|لكي|لئلا|كيلا|لكيلا)$/.test(particle) || /ّ/.test(words[i]!.raw)) continue;
    const jussive = /لم$/.test(particle);
    if (particle === 'لم' && (maybeWhy || /لِ|مَ/.test(words[i]!.raw))) continue;
    if (/^أ(?:و)?لم$/.test(particle) && !question) continue; // ألم is also "pain"
    const at = /كي$/.test(particle) && words[i + 1]!.word === 'لا' && words[i + 1]!.joined ? i + 2 : i + 1, verb = words[at];
    if (!verb?.joined) continue;
    const five = women || (particle === 'أن' && NAME_LIKE_VERB.test(source)) ? undefined : fiveVerb(verb.word, particle === 'أن');
    const right = five ? five.stem + (five.ending === 'ون' ? (five.suffix ? 'و' : 'وا') : five.ending === 'ين' ? 'ي' : 'ا') + five.suffix
      : jussive ? shortened(verb.raw, verb.word, words[at + 1]?.word ?? '', source) : undefined;
    if (right) wrong.push(`"${particle} ${verb.word}" must be "${particle} ${right}"`);
  }
  return wrong.length ? [`verb not shortened after its particle: ${wrong.join(', ')}`] : [];
}

/** Commands that do not exist: انجيا for انجوا (the root ends in و), اذهبان / اذهبون / اذهبين with the ن of the present tense. */
const BAD_COMMANDS = new Map([['انجيا', 'انجوا'], ['ارجيا', 'ارجوا'], ['اشكيا', 'اشكوا'], ['اتليا', 'اتلوا'], ['اغزيا', 'اغزوا']]);
const COMMAND_NUN = /^(اذهب|اركض|اهرب|اجلس|اسمع|انظر|اخرج|ادخل|انتظر|اصمت)(ان|ون|ين)$/;
function commandProblems(words: Word[]): string[] {
  for (const [i, { word }] of words.entries()) {
    const right = BAD_COMMANDS.get(word), m = COMMAND_NUN.exec(word);
    if (right && !/^نفس|^أنفس/.test(words[i + 1]?.word ?? '')) return [`"${word}" is not a valid command form: for two people write ${right}`];
    if (m) return [`"${word}" is not a valid command form: write ${m[1]}${m[2] === 'ان' ? 'ا' : m[2] === 'ون' ? 'وا' : 'ي'}`];
  }
  return [];
}

/** عيناك زرقاء: a pair of body parts as the subject takes a dual adjective. Only the subject form (عيناك, not عينيك): after
 *  a preposition the adjective may belong to another noun (البقعة على يديك حمراء). */
const BODY_PAIR = /^[وف]?(?:ال)?(?:عين|أذن|يد|قدم|ساق|شفت|ذراع|كتف|ركبت|خد|رجل)ا(?:ن|ي|ك|كما|كم|ه|ها|هما|هم)$/;
const PAIR_ADJECTIVES = new Map(Object.entries({ حمراء: 'حمراوان', زرقاء: 'زرقاوان', خضراء: 'خضراوان', سوداء: 'سوداوان', بيضاء: 'بيضاوان', أحمر: 'حمراوان', أزرق: 'زرقاوان', أخضر: 'خضراوان',
  جميلة: 'جميلتان', كبيرة: 'كبيرتان', صغيرة: 'صغيرتان', باردة: 'باردتان', دافئة: 'دافئتان', متعبة: 'متعبتان', مفتوحة: 'مفتوحتان', مغلقة: 'مغلقتان', قذرة: 'قذرتان', متسخة: 'متسختان', نظيفة: 'نظيفتان', مكسورة: 'مكسورتان', متورمة: 'متورمتان' }));
function pairProblems(words: Word[]): string[] {
  for (let i = 1; i < words.length; i++) {
    const right = PAIR_ADJECTIVES.get(words[i]!.word);
    // "كل ما لمسته يداك باردة": the adjective belongs to what the hands touched
    if (right && words[i]!.joined && BODY_PAIR.test(words[i - 1]!.word) && !(i > 1 && /.ت(?:ه|ها|هم)$/.test(words[i - 2]!.word))) return [`"${words[i - 1]!.word} ${words[i]!.word}": a pair of body parts takes a dual adjective (${right}, or ${right.replace(/ان$/, 'ين')} after كان)`];
  }
  return [];
}

/** "You" for two people and for three or more, as whole words from a closed list (حاكما, محاكم and كما "as" are not pronouns). */
const PRONOUN_STEMS = 'ل|ب|من|إلي|علي|عن|مع|في|بين|كل|جميع|أنفس|نفس|بعض|رأي|عند|لدي|أرا|أحب|إن|أن|لأن|لعل|ورا|أمام|خلف|بعودت|أشكر|أخبر|أخبرت';
const YOU_TWO = new RegExp(`^[وف]?(?:أنتما|(?:${PRONOUN_STEMS}|كلا|كلي|نفسي)كما)$`), YOU_MANY = new RegExp(`^[وف]?(?:أنتم|(?:${PRONOUN_STEMS})كم)$`);
/** Commands to several people that cannot be a past tense ("اختفوا" may be "they hid"). */
const COMMAND_MANY = /^[وف]?(?:ا[^اتنطويى][^ات][^اتوىي]وا|انظروا|انزلوا|انهضوا|اتركوا|افتحوا|تعالوا|عودوا|كونوا|خذوا|قولوا|قفوا)$/;
/** A word that addresses three or more people. */
function youMany(words: Word[]): string | undefined {
  return words.find(({ word }, i) => {
    const before = words[i - 1]?.word ?? '';
    if (YOU_MANY.test(word)) return !(/عليكم$/.test(word) && /سلام$/.test(before)); // السلام عليكم is said to anyone
    return COMMAND_MANY.test(word) || (/^ت/.test(word) && /ون$/.test(word) && !!fiveVerb(word, true)) || (/^[وف]?لا$/.test(before) && /^ت[ء-ي]{2,}وا$/.test(word));
  })?.word;
}
/** Someone besides the two is spoken to or about, so a plural may be right. */
const MORE_THAN_TWO = /\b(?:all|every(?:one|body)|others?|rest|people|folks|men|boys|girls|kids|children|gentlemen|ladies|team|three|four|five|six|seven|eight|nine|ten)\b/i;
const others = (source: string) => MORE_THAN_TWO.test(source.replace(/\b(?:all (?:right|day|night|the time|this|that)|(?:at|after|first of) all|each other|the other (?:day|night))\b/gi, ' '));
const isExchange = (text: string) => text.split('\n').filter(line => /^\s*(?:<[^<>]*>)*\s*[-–]/.test(line)).length >= 2;
/** What in the source proves exactly two people are addressed: "you two", or two listed names called ("Eren, Mikasa, run!"). */
function twoAddressed(source: string, characters: string | undefined): string | undefined {
  const phrase = SOURCE_DUAL.exec(source)?.[0]; if (phrase) return phrase;
  const names = new Set((characters ?? '').split(/,\s*/).flatMap(part => part.replace(/\s*\([^()]*\)\s*$/, '').split(/[\s.]+/)).filter(word => /^\p{Lu}[\p{L}'-]{2,}$/u.test(word) && !TITLE_WORDS.has(word.toLowerCase())));
  if (names.size < 2) return undefined;
  const plain = source.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  // at the start, each name set off, and no third name, "and" or other subject after them
  const m = /^(?:(?:Hey|Oh|Come on|Quick|Run),?\s+)?(\p{Lu}[\p{L}'-]+)(?:\s*[,!]\s*(?:and\s+)?|\s+and\s+)(\p{Lu}[\p{L}'-]+)\s*(?:[!,]\s*(.*)|$)/u.exec(plain);
  if (!m || m[1] === m[2] || !names.has(m[1]!) || !names.has(m[2]!)) return undefined;
  const after = /^[\p{L}'’]+/u.exec(m[3] ?? '')?.[0] ?? '';
  return /^(?:and|or|I|we|he|she|they)$/i.test(after) || names.has(after) ? undefined : `${m[1]} and ${m[2]}`;
}
function dualProblems(source: string, words: Word[], characters: string | undefined): string[] {
  if (isExchange(source) || others(source)) return [];
  const many = youMany(words); if (!many) return [];
  const two = twoAddressed(source, characters);
  if (two) return [`${SOURCE_DUAL.test(source) ? `the source says "${two}"` : `exactly two people are addressed (${two})`}, but "${many}" is the plural: use the dual (أنتما، لكما، اذهبا، تفعلان)`];
  const pair = words.find(w => YOU_TWO.test(w.word))?.word;
  return pair ? [`"${many}" (plural) and "${pair}" (dual) address the same people in one line: use one number, the dual for two people`] : [];
}

/** "الح Garrison", "سكايler": an Arabic word broken off into Latin letters. A prefix before a brand or acronym (بـFBI، الـDVD) is fine. */
const GLUED = /([ء-ي]+)([A-Za-z]{2,})/g, PREFIXES = /^[وف]?(?:[بكل]|ال|لل|[بك]ال)?$/;
/** ال + one letter is never a word; الي، الا، الم، الو، الف are sloppy spellings of real ones. */
const BROKEN = /(?<![ء-ي])[وفب]?ال[بتثجحخدذرزسشصضطظعغقكنهةءئؤ]\s+[A-Za-z]{2,}/;
/** Capitalised English that is never a name or brand, when it is the only Latin word of the line. */
const PLAIN_ENGLISH = /^(?:The|And|But|What|Why|When|Where|Who|How|Yes|Yeah|Please|Thanks|Sorry|Hello|Sir|Captain|Doctor|Commander|Soldier|Mom|Dad|Mother|Father|Brother|Sister|This|That|These|Those|They|She|You|Your|Because|Maybe|Never|Always|Nothing|Something|Everything|Everyone|Someone)$/;
function latinProblems(source: string, plain: string, characters: string | undefined): string[] {
  const text = unvowel(plain.replace(/(?:https?:|www\.)\S+|\S+@\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|tv|io|cc|me)\b/gi, ' '));
  const broken = BROKEN.exec(text)?.[0] ?? [...text.matchAll(GLUED)].find(m => !PREFIXES.test(m[1]!))?.[0];
  if (broken) return [`"${broken.trim()}" is an Arabic word broken off into Latin letters: write the whole word in Arabic`];
  const latin = [...text.matchAll(/(?<![A-Za-z0-9])[A-Z][a-z][A-Za-z'’-]*/g)].map(m => m[0]).filter(word => new RegExp(`(?<![A-Za-z])${escapeRe(word)}(?![A-Za-z])`).test(source));
  const listed = new Set((characters ?? '').split(/,\s*/).flatMap(part => part.replace(/\s*\([^()]*\)\s*$/, '').split(/[\s.]+/)));
  const name = latin.find(word => word.length > 2 && listed.has(word));
  if (name) return [`the character's name "${name}" left in Latin letters: write it in Arabic letters`];
  return latin.length === 1 && (text.match(/[A-Za-z]+/g) ?? []).length === 1 && PLAIN_ENGLISH.test(latin[0]!) ? [`English word "${latin[0]}" left in the Arabic: translate it`] : [];
}

/** Short English reasons for the repair pass; empty when the line looks right. */
const strayProblem = (run: string) => `letters of another alphabet ("${run}") inside the Arabic: write the whole word in Arabic letters`;
export function arabicProblems(source: string, arabic: string, options: ProblemOptions = {}): string[] {
  const out: string[] = [], plain = arabic.replace(/<[^<>]*>|\{[^{}]*\}/g, ' '), folded = foldArabic(plain);
  // a line with no Arabic at all is the untranslated pass's business (or a line kept in its source text on purpose)
  const stray = strayLetters(source, arabic);
  if (!/[\u0621-\u064a]/.test(plain)) return stray ? [strayProblem(stray)] : [];
  if (!options.dialect) {
    const words = folded.split(/[^ء-ي]+/).filter(Boolean).map(w => w.replace(/^(?:و|ف)(?=..)/, ''));
    const found = [...new Set(words.filter(w => DIALECT_WORDS.has(w)))];
    const phrases = DIALECT_PHRASES.filter(p => folded.includes(p));
    if (found.length || phrases.length) out.push(`colloquial dialect word (${[...found, ...phrases].join('، ')}): write Simplified Modern Standard Arabic`);
    if (SOURCE_DUAL.test(source) && !ARABIC_DUAL.test(folded)) out.push(`the source says "${SOURCE_DUAL.exec(source)![0]}": address two people with the dual (أنتما، تعاليا، لكما)`);
    const list = wordsOf(plain);
    out.push(...moodProblems(source, plain, list), ...commandProblems(list), ...pairProblems(list));
    if (!out.some(p => p.startsWith('the source says'))) out.push(...dualProblems(source, list, options.characters));
  }
  for (const [re, reason] of TRANSLATIONESE) if (re.test(folded)) out.push('translationese: ' + reason);
  if (/(?:^|\s)[2٢]\s+[ء-ي]/.test(plain)) out.push('"2 + noun": write the dual as one word (يومان، رجلان)');
  // a stray English word in an Arabic line (at least 60% Arabic letters, or one or two English words); more English is the untranslated pass's case
  const arabicLetters = (plain.match(/[\u0621-\u064a]/g) ?? []).length, latinLetters = (plain.match(/[A-Za-z]/g) ?? []).length;
  const latinWords = (plain.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length;
  const latin = arabicLetters >= (arabicLetters + latinLetters) * 0.6 || (latinWords <= 2 && arabicLetters >= 3) ? LATIN_LEFTOVER.exec(plain.replace(/https?:\S+/g, '')) : null;
  // only a word copied from the source counts: anything else may be a name the model wrote in lower case
  if (latin && new RegExp(`(?<![A-Za-z])${latin[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`, 'i').test(source)) out.push(`English word "${latin[0]}" left in the Arabic: translate it`);
  else out.push(...latinProblems(source, plain, options.characters));
  if (stray) out.push(strayProblem(stray));
  const acronyms = [...new Set([...plain.matchAll(LATIN_ACRONYM)].map(m => m[0]).filter(word => word !== 'OK' && new RegExp(`(?<![A-Za-z0-9])${word}(?![A-Za-z0-9])`).test(source)))];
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
