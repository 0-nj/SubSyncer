/**
 * Arabic dialects the AI can translate into. Absent / 'msa' = Modern Standard Arabic (Fusha), the default.
 * Every Arab League member plus Chad (Arabic official). Codes are the country's ISO 3166 code.
 */
export interface ArabicDialect {
  code: string;
  /** Setup label, English and Arabic. */
  en: string;
  ar: string;
  flag: string;
  /** How the prompt names it: the dialect and the reference variety a translator would aim for. */
  prompt: string;
  /** The country, for "as a viewer from …". */
  country: string;
}
export const ARABIC_DIALECTS: readonly ArabicDialect[] = [
  { code: 'sa', en: 'Saudi', ar: 'السعودية', flag: '🇸🇦', country: 'Saudi Arabia', prompt: 'Saudi colloquial Arabic (the widely understood "white" Saudi dialect of Riyadh and Jeddah)' },
  { code: 'kw', en: 'Kuwaiti', ar: 'الكويت', flag: '🇰🇼', country: 'Kuwait', prompt: 'Kuwaiti colloquial Arabic' },
  { code: 'ae', en: 'Emirati', ar: 'الإمارات', flag: '🇦🇪', country: 'the United Arab Emirates', prompt: 'Emirati colloquial Arabic' },
  { code: 'qa', en: 'Qatari', ar: 'قطر', flag: '🇶🇦', country: 'Qatar', prompt: 'Qatari colloquial Arabic' },
  { code: 'bh', en: 'Bahraini', ar: 'البحرين', flag: '🇧🇭', country: 'Bahrain', prompt: 'Bahraini colloquial Arabic' },
  { code: 'om', en: 'Omani', ar: 'عُمان', flag: '🇴🇲', country: 'Oman', prompt: 'Omani colloquial Arabic (as spoken in Muscat)' },
  { code: 'ye', en: 'Yemeni', ar: 'اليمن', flag: '🇾🇪', country: 'Yemen', prompt: 'Yemeni colloquial Arabic (Sanaani)' },
  { code: 'iq', en: 'Iraqi', ar: 'العراق', flag: '🇮🇶', country: 'Iraq', prompt: 'Iraqi colloquial Arabic (Baghdadi)' },
  { code: 'sy', en: 'Syrian', ar: 'سوريا', flag: '🇸🇾', country: 'Syria', prompt: 'Syrian colloquial Arabic (Damascene, as in Syrian TV dubbing and drama)' },
  { code: 'lb', en: 'Lebanese', ar: 'لبنان', flag: '🇱🇧', country: 'Lebanon', prompt: 'Lebanese colloquial Arabic (Beiruti)' },
  { code: 'jo', en: 'Jordanian', ar: 'الأردن', flag: '🇯🇴', country: 'Jordan', prompt: 'Jordanian colloquial Arabic (urban Ammani)' },
  { code: 'ps', en: 'Palestinian', ar: 'فلسطين', flag: '🇵🇸', country: 'Palestine', prompt: 'Palestinian colloquial Arabic' },
  { code: 'eg', en: 'Egyptian', ar: 'مصر', flag: '🇪🇬', country: 'Egypt', prompt: 'Egyptian colloquial Arabic (Cairene, as in Egyptian films)' },
  { code: 'sd', en: 'Sudanese', ar: 'السودان', flag: '🇸🇩', country: 'Sudan', prompt: 'Sudanese colloquial Arabic (Khartoum)' },
  { code: 'ly', en: 'Libyan', ar: 'ليبيا', flag: '🇱🇾', country: 'Libya', prompt: 'Libyan colloquial Arabic (Tripoli)' },
  { code: 'tn', en: 'Tunisian', ar: 'تونس', flag: '🇹🇳', country: 'Tunisia', prompt: 'Tunisian colloquial Arabic (Tounsi)' },
  { code: 'dz', en: 'Algerian', ar: 'الجزائر', flag: '🇩🇿', country: 'Algeria', prompt: 'Algerian colloquial Arabic (Darja of Algiers)' },
  { code: 'ma', en: 'Moroccan', ar: 'المغرب', flag: '🇲🇦', country: 'Morocco', prompt: 'Moroccan colloquial Arabic (Darija)' },
  { code: 'mr', en: 'Mauritanian', ar: 'موريتانيا', flag: '🇲🇷', country: 'Mauritania', prompt: 'Mauritanian colloquial Arabic (Hassaniya)' },
  { code: 'td', en: 'Chadian', ar: 'تشاد', flag: '🇹🇩', country: 'Chad', prompt: 'Chadian Arabic' },
  { code: 'so', en: 'Somali', ar: 'الصومال', flag: '🇸🇴', country: 'Somalia', prompt: 'the simple colloquial Arabic used in Somalia' },
  { code: 'dj', en: 'Djiboutian', ar: 'جيبوتي', flag: '🇩🇯', country: 'Djibouti', prompt: 'the simple colloquial Arabic used in Djibouti' },
  { code: 'km', en: 'Comorian', ar: 'جزر القمر', flag: '🇰🇲', country: 'the Comoros', prompt: 'the simple colloquial Arabic used in the Comoros' },
];
const byCode = new Map(ARABIC_DIALECTS.map(d => [d.code, d]));
/** A known dialect code, or undefined for MSA / anything unknown. */
export function arabicDialect(raw: unknown): ArabicDialect | undefined {
  return typeof raw === 'string' ? byCode.get(raw.trim().toLowerCase()) : undefined;
}
