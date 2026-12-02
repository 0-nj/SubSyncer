/**
 * Checks and fixes for AI Arabic, after the ideas in AMS Localization's arabic_post_qa / gender_number_checks
 * (github.com/9jfcc/ams-localization, MIT); written here.
 *  - persianLetters: ک → ك, ی → ي/ى (the model sometimes types Persian letters)
 *  - balanceLines:   lines over 42 characters split into two, bottom line the longer, never after a preposition
 *  - arabicProblems: what a second pass should fix (dialect words in Fusha, translationese, lost dual, "2 أيام",
 *                    English left in the line, a term translated word for word)
 */
import { foldArabic, forbiddenUsed, termUsed, type Term } from './terms/genre-terms.js';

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

export interface ProblemOptions { dialect?: boolean; terms?: Term[] }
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
  for (const term of options.terms ?? []) {
    if (!termUsed(term, source)) continue;
    const bad = forbiddenUsed(term, plain);
    if (bad.length) out.push(`"${term.term}" means ${term.means ?? ''}${term.ar?.length ? ' (' + term.ar.slice(0, 2).join(' / ') + ')' : ''}, not ${bad.join('، ')}`);
  }
  return out;
}
