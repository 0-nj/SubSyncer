/**
 * What a hint line (oracle.ts) settles about gender, read by rule rather than by the model (2026-12-09). GPT-6 Luna Pro
 * read past masculine Hebrew hints for a whole scene (Breaking Bad 1x01, lines 204–216); a plain check of the hint's
 * own words catches that for free. Only forms that cannot mean anything else count, so a hint usually settles nothing:
 * - Hebrew: אתה is "you" to a man; את before a present-tense verb ending ת (את יודעת) is "you" to a woman (את before
 *   a word starting ה is the object marker, not "you");
 * - Polish past tense: -łeś / -łaś (you, a man / a woman), -łem / -łam (I), and -łbyś / -łabyś, -łbym / -łabym;
 * - Russian / Ukrainian: ты / ти and я next to a past-tense verb: -л / -в (a man) or -ла (a woman), "я знала";
 * - Croatian / Serbian: si / sam (jesi / jesam) next to a participle: -ao / -io / -eo / -uo / -ro (a man) or -la;
 * - Czech: jsi / jsem next to a participle: -l (a man) or -la (a woman).
 * A hint with two speakers (two lines starting with a dash) or with both genders for one side settles nothing.
 */
export type HintGender = { speaker?: 'm' | 'f'; addressee?: 'm' | 'f' };

const L = '[\\p{L}\\u05b0-\\u05c7]';
const word = (re: string) => new RegExp(`(?<!${L})(?:${re})(?!${L})`, 'giu');
// "and you", "that you": ו / ש joined to the pronoun
const HEBREW_YOU_M = word('[וש]?אתה'), HEBREW_YOU_F = word('[וש]?את\\s+(?!ה)[\\u05d0-\\u05ea]{2,}ת');
const POLISH: Array<[RegExp, keyof HintGender, 'm' | 'f']> = [
  [word('\\p{L}*[aeiouyąęó]łeś|\\p{L}+łbyś'), 'addressee', 'm'], [word('\\p{L}*[aeiouyąęó]łaś|\\p{L}+łabyś'), 'addressee', 'f'],
  [word('\\p{L}*[aeiouyąęó]łem|\\p{L}+łbym'), 'speaker', 'm'], [word('\\p{L}*[aeiouyąęó]łam|\\p{L}+łabym'), 'speaker', 'f'],
];
// a few short words may stand between the pronoun and the verb ("я уже знала", "ты ведь знал")
const SLAV_GAP = '(?:\\s+(?:не|ні|уже|вже|ведь|же|тоже|теж|так|всё|все|бы|б|сама|сам))?';
const EAST_VOWEL = '[аеёиоуыэюяіїє]';
const EAST: Array<[RegExp, keyof HintGender, 'm' | 'f']> = [
  [word(`(?:ты|ти)${SLAV_GAP}\\s+\\p{L}+${EAST_VOWEL}(?:л|в)(?:ся|сь)?`), 'addressee', 'm'], [word(`(?:ты|ти)${SLAV_GAP}\\s+\\p{L}+${EAST_VOWEL}?ла(?:сь|ся)?`), 'addressee', 'f'],
  [word(`я${SLAV_GAP}\\s+\\p{L}+${EAST_VOWEL}(?:л|в)(?:ся|сь)?`), 'speaker', 'm'], [word(`я${SLAV_GAP}\\s+\\p{L}+${EAST_VOWEL}?ла(?:сь|ся)?`), 'speaker', 'f'],
];
const pair = (aux: string, participle: string) => `(?:${aux})\\s+(?:${participle})|(?:${participle})\\s+(?:${aux})`;
const SOUTH_M = '\\p{L}+(?:[aeiu]o|ro|[аеиу]о|ро)', SOUTH_F = '\\p{L}+(?:la|ла)', CZ_M = '\\p{L}+l', CZ_F = '\\p{L}+la';
const SOUTH: Array<[RegExp, keyof HintGender, 'm' | 'f']> = [
  [word(pair('si|jesi|си|јеси', SOUTH_M)), 'addressee', 'm'], [word(pair('si|jesi|си|јеси', SOUTH_F)), 'addressee', 'f'],
  [word(pair('sam|jesam|сам|јесам', SOUTH_M)), 'speaker', 'm'], [word(pair('sam|jesam|сам|јесам', SOUTH_F)), 'speaker', 'f'],
  [word(pair('jsi', CZ_M)), 'addressee', 'm'], [word(pair('jsi', CZ_F)), 'addressee', 'f'],
  [word(pair('jsem', CZ_M)), 'speaker', 'm'], [word(pair('jsem', CZ_F)), 'speaker', 'f'],
];

export function hintGender(hint: string | undefined): HintGender {
  if (!hint) return {};
  const text = hint.replace(/<[^<>]*>|\{[^{}]*\}/g, ' ');
  if (text.split('\n').filter(line => /^\s*[-–]/.test(line)).length >= 2) return {};
  const seen = { speaker: new Set<'m' | 'f'>(), addressee: new Set<'m' | 'f'>() };
  const test = (re: RegExp) => { re.lastIndex = 0; return re.test(text); };
  if (test(HEBREW_YOU_M)) seen.addressee.add('m');
  if (test(HEBREW_YOU_F)) seen.addressee.add('f');
  // Czech "si" is also "for oneself" (koupil si = he bought himself): the Croatian / Serbian si rules skip Czech text
  const czech = /[ěřůťďň]|(?<!\p{L})js(?:i|em)(?!\p{L})/iu.test(text);
  for (const [re, side, g] of [...POLISH, ...EAST, ...(czech ? SOUTH.slice(4) : SOUTH)]) if (test(re)) seen[side].add(g);
  const one = (set: Set<'m' | 'f'>) => set.size === 1 ? [...set][0] : undefined;
  const speaker = one(seen.speaker), addressee = one(seen.addressee);
  return { ...(speaker ? { speaker } : {}), ...(addressee ? { addressee } : {}) };
}

/** Short form for the show card's dialogue: "speaker f, addressee m". */
export function hintGenderTag(found: HintGender): string {
  return [found.speaker ? `speaker ${found.speaker}` : '', found.addressee ? `addressee ${found.addressee}` : ''].filter(Boolean).join(', ');
}
