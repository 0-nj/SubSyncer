/** Every subtitle language, most spoken first (total L1+L2 speakers in millions: Ethnologue 2026 for the 38 largest,
 *  estimates below that, used only for the order). Each row: speakers, then aliases — ISO 639-1 (canonical), the
 *  ISO 639-2 code Stremio receives, other codes, English names and the spellings providers use (SubSource names,
 *  SubDL BR_PT, Wyzie pb/zt, OpenSubtitles pt-pt/zh-cn/zh-tw/ea). */
const table:Array<[number,...string[]]> = [
 [1493,'en','eng','english'],
 [1183,'zh','zho','chi','chinese','zh-cn','chs','zh-hans','chinese_simplified','chinese (simplified)','chinese bg code','zhs'],
 [611,'hi','hin','hindi'],
 [561,'es','spa','spanish','español','spanish_latin_america','spanish (latin america)','es-419','es-es','ea','sp'],
 [335,'ar','ara','arabic','العربية'],
 [334,'fr','fra','fre','french','français','french (canada)','french (france)','fr-ca'],
 [274,'bn','ben','bengali'],
 [269,'pt','por','portuguese','português','pt-pt'],
 [255,'id','ind','indonesian'],
 [246,'ur','urd','urdu'],
 [214,'pt-br','pob','pb','ptbr','pt_br','brazilian','portuguese (brazil)','brazilian portuguese','br_pt','brazillian portuguese','brazilian_portuguese','portuguese-brazilian'],
 [210,'ru','rus','russian'],
 [133,'de','deu','ger','german','deutsch'],
 [126,'ja','jpn','japanese'],
 [99,'mr','mar','marathi'],
 [97,'vi','vie','vietnamese'],
 [96,'te','tel','telugu'],
 [95,'sw','swa','swahili'],
 [94,'ha','hau','hausa'],
 [94,'tr','tur','turkish'],
 [90,'pa','pan','punjabi','panjabi'],
 [87,'tl','tgl','fil','tagalog','filipino'],
 [86,'ta','tam','tamil'],
 [82,'fa','fas','per','persian','farsi','farsi_persian','farsi/persian'],
 [82,'ko','kor','korean'],
 [78,'am','amh','amharic'],
 [77,'ms','msa','may','malay'],
 [71,'th','tha','thai'],
 [69,'jv','jav','javanese'],
 [66,'it','ita','italian'],
 [62,'gu','guj','gujarati'],
 [59,'kn','kan','kannada'],
 [53,'yo','yor','yoruba'],
 [50,'ps','pus','pashto'],
 [45,'om','orm','oromo'],
 [43,'my','mya','bur','burmese'],
 [40,'ff','ful','fula'],
 [40,'ln','lin','lingala'],
 [40,'pl','pol','polish'],
 [40,'zh-tw','zht','cht','chinese (traditional)','traditional chinese','zh-hant','zh-hk','zt','chinese_traditional','big 5 code'],
 [39,'uk','ukr','ukrainian'],
 [38,'ml','mal','malayalam'],
 [38,'or','ori','oriya','odia'],
 [34,'uz','uzb','uzbek'],
 [33,'sd','snd','sindhi'],
 [32,'ne','nep','nepali'],
 [32,'su','sun','sundanese'],
 [31,'ig','ibo','igbo'],
 [30,'ku','kur','kurdish','ckb','kmr','kurdish (sorani)'],
 [30,'lo','lao'],
 [28,'zu','zul','zulu'],
 [25,'mg','mlg','malagasy'],
 [25,'nl','nld','dut','dutch','flemish'],
 [24,'az','aze','azerbaijani'],
 [24,'ro','ron','rum','romanian'],
 [22,'so','som','somali'],
 [22,'wo','wol','wolof'],
 [19,'xh','xho','xhosa'],
 [18,'af','afr','afrikaans'],
 [18,'km','khm','khmer'],
 [17,'si','sin','sinhala','sinhalese'],
 [17,'sn','sna','shona'],
 [16,'kk','kaz','kazakh'],
 [16,'za','zha','zhuang'],
 [15,'as','asm','assamese'],
 [15,'ny','nya','chichewa','nyanja','chewa'],
 [15,'rw','kin','kinyarwanda'],
 [14,'bm','bam','bambara'],
 [14,'st','sot','southern sotho'],
 [14,'tn','tsn','tswana'],
 [13.5,'cs','ces','cze','czech'],
 [13.5,'el','ell','gre','greek'],
 [13,'ht','hat','haitian','haitian creole'],
 [13,'hu','hun','hungarian'],
 [13,'sv','swe','swedish'],
 [12,'rn','run','kirundi'],
 [12,'sr','srp','serbian','serbian (latin)','serbian (cyrillic)'],
 [11,'ak','aka','akan'],
 [11,'lg','lug','ganda'],
 [11,'ug','uig','uyghur'],
 [10,'ca','cat','catalan','valencian'],
 [10,'ti','tir','tigrinya'],
 [9,'he','heb','iw','hebrew'],
 [9,'qu','que','quechua'],
 [9,'tg','tgk','tajik'],
 [9,'tw','twi'],
 [8,'be','bel','belarusian'],
 [8,'bg','bul','bulgarian'],
 [8,'ki','kik','kikuyu'],
 [7.5,'sq','sqi','alb','albanian'],
 [7,'ee','ewe'],
 [7,'kg','kon','kongo'],
 [7,'ks','kas','kashmiri'],
 [7,'sk','slk','slo','slovak'],
 [7,'tk','tuk','turkmen'],
 [6.5,'gn','grn','guaraní'],
 [6,'bo','tib','bod','tibetan'],
 [6,'da','dan','danish'],
 [6,'hr','hrv','croatian'],
 [6,'lu','lub','luba-katanga'],
 [6,'mn','mon','mongolian'],
 [5.8,'fi','fin','finnish'],
 [5.6,'ky','kir','kyrgyz','kirghiz'],
 [5.3,'hy','hye','arm','armenian'],
 [5.3,'no','nor','nb','nob','norwegian','nno','nn','norwegian bokmål','norwegian nynorsk'],
 [5,'sg','sag','sango'],
 [5,'tt','tat','tatar'],
 [4,'ka','kat','geo','georgian'],
 [4,'kr','kau','kanuri'],
 [4,'ts','tso','tsonga'],
 [3,'bs','bos','bosnian'],
 [3,'gl','glg','galician','gaelician'],
 [3,'lt','lit','lithuanian'],
 [2.5,'sl','slv','slovenian'],
 [2.5,'ss','ssw','swati'],
 [2,'ay','aym','aymara'],
 [2,'eo','epo','esperanto','espranto'],
 [2,'ii','iii','nuosu','sichuan yi'],
 [2,'mk','mkd','mac','macedonian'],
 [2,'nd','nde','northern ndebele'],
 [1.8,'ga','gle','irish'],
 [1.75,'lv','lav','latvian'],
 [1.7,'ce','che','chechen'],
 [1.5,'yi','yid','yiddish'],
 [1.3,'li','lim','limburgish'],
 [1.3,'ve','ven','venda'],
 [1.2,'ba','bak','bashkir'],
 [1.2,'et','est','estonian'],
 [1.1,'nr','nbl','southern ndebele'],
 [1,'cv','chv','chuvash'],
 [1,'kj','kua','kwanyama'],
 [1,'sc','srd','sardinian'],
 [0.9,'cy','cym','wel','welsh'],
 [0.9,'eu','eus','baq','basque'],
 [0.8,'av','ava','avaric'],
 [0.7,'ng','ndo','ndonga'],
 [0.65,'fj','fij','fijian'],
 [0.6,'dz','dzo','dzongkha'],
 [0.6,'lb','ltz','luxembourgish'],
 [0.6,'os','oss','ossetian'],
 [0.6,'wa','wln','walloon'],
 [0.5,'fy','fry','western frisian'],
 [0.5,'mt','mlt','maltese'],
 [0.5,'sm','smo','samoan'],
 [0.35,'is','isl','ice','icelandic'],
 [0.34,'dv','div','divehi'],
 [0.25,'hz','her','herero'],
 [0.2,'bi','bis','bislama'],
 [0.2,'br','bre','breton'],
 [0.2,'kv','kom','komi'],
 [0.2,'oc','oci','occitan'],
 [0.2,'to','ton','tonga'],
 [0.19,'mi','mao','mri','maori'],
 [0.17,'nv','nav','navajo'],
 [0.15,'co','cos','corsican'],
 [0.13,'gd','gla','scottish gaelic'],
 [0.1,'cr','cre','cree'],
 [0.1,'ho','hmo','hiri motu'],
 [0.07,'fo','fao','faroese'],
 [0.07,'ty','tah','tahitian'],
 [0.06,'ch','cha','chamorro'],
 [0.06,'kl','kal','kalaallisut'],
 [0.06,'mh','mah','marshallese'],
 [0.06,'rm','roh','romansh'],
 [0.05,'oj','oji','ojibwe'],
 [0.04,'iu','iku','inuktitut'],
 [0.03,'an','arg','aragonese'],
 [0.03,'se','sme','northern sami'],
 [0.02,'sa','san','sanskrit'],
 [0.006,'na','nau','nauru'],
 [0.005,'kw','cor','cornish'],
 [0.003,'ik','ipk','inupiaq'],
 [0.002,'gv','glv','manx'],
 [0,'aa','aar','afar'],
 [0,'ab','abk','abkhaz'],
 [0,'ae','ave','avestan'],
 [0,'cu','chu','old church slavonic'],
 [0,'ia','ina','interlingua'],
 [0,'ie','ile','interlingue'],
 [0,'io','ido'],
 [0,'la','lat','latin'],
 [0,'pi','pli','pali'],
 [0,'vo','vol','volapük'],
];
const groups=table.map(([,...aliases])=>aliases);
/** Language codes setup offers, most spoken first. */
export const SUBTITLE_LANGUAGE_CODES:readonly string[]=groups.map(g=>g[0]!);
/** A language setup offers (any alias), as its canonical code; undefined for anything else. */
export function supportedLanguage(raw:unknown):string|undefined{if(typeof raw!=='string'||raw.length>40)return undefined;return byAlias.get(raw.trim().toLowerCase())?.[0];}
const byAlias=new Map(groups.flatMap(g=>g.map(alias=>[alias,g] as const)));
/** Every alias of a language, for matching provider codes in any form. */
export function languageAliases(raw:string):string[]{const key=raw.trim().toLowerCase();return [...(byAlias.get(key)??[key])];}
export function canonicalLanguage(raw: string): string {
 const key=raw.trim().toLowerCase(); return byAlias.get(key)?.[0] ?? key;
}
export function providerLanguages(langs:string[]): string[] { return [...new Set(langs.map(canonicalLanguage))]; }
export function displayLanguage(raw:string, locale='en'):string {
 const code=canonicalLanguage(raw);
 try { return new Intl.DisplayNames([locale],{type:'language'}).of(code) ?? raw; } catch { return raw; }
}
export function languageFullName(raw:string):string {return displayLanguage(raw,'en').toLowerCase();}

export function stremioLanguage(raw:string):string {
 return byAlias.get(raw.trim().toLowerCase())?.[1] ?? raw;
}

// Codes each keyed provider expects; anything not listed is its ISO 639-1 code. A language a provider does not know
// returns no rows (its rows are also checked against the wanted language), never rows in another language.
/** SubDL: upper-case ISO 639-1, Brazilian Portuguese BR_PT, one Chinese. */
export function subdlLanguage(raw:string):string{const code=canonicalLanguage(raw);return code==='pt-br'?'BR_PT':code==='zh-tw'?'ZH':code.toUpperCase();}
/** Wyzie: pb (Brazilian Portuguese), zt (Traditional Chinese). */
export function wyzieLanguage(raw:string):string{const code=canonicalLanguage(raw);return code==='pt-br'?'pb':code==='zh-tw'?'zt':code;}
/** OpenSubtitles API: pt-pt / pt-br, zh-cn / zh-tw. */
export function openSubtitlesLanguage(raw:string):string{const code=canonicalLanguage(raw);return ({pt:'pt-pt',zh:'zh-cn'} as Record<string,string>)[code]??code;}
/** Every OpenSubtitles API code a language is filed under: Latin American Spanish is `ea`, Spain's also `sp`. */
export function openSubtitlesLanguages(raw:string):string[]{const code=openSubtitlesLanguage(raw);return code==='es'?['ea','es','sp']:[code];}
/** SubSource: lower-case English names with underscores and a few names of its own. */
export function subsourceLanguage(raw:string):string{const code=canonicalLanguage(raw);
 return ({fa:'farsi_persian','pt-br':'brazilian_portuguese','zh-tw':'chinese_traditional',tl:'tagalog',pa:'punjabi',ny:'chichewa',ht:'haitian'} as Record<string,string>)[code]??languageFullName(code).replace(/\s*\(.*\)$/,'').replace(/\s+/g,'_');}

/** The country whose flag stands for each language (its largest or home country); none for Esperanto, Latin and the like. */
const FLAG_COUNTRY:Record<string,string>={'sa':'IN','aa':'ET','ab':'GE','en':'GB','zh':'CN','hi':'IN','es':'ES','ar':'SA','fr':'FR','bn':'BD','pt':'PT','id':'ID','ur':'PK','pt-br':'BR','ru':'RU','de':'DE','ja':'JP','mr':'IN','vi':'VN','te':'IN','sw':'TZ','ha':'NG','tr':'TR','pa':'IN','tl':'PH','ta':'IN','fa':'IR','ko':'KR','am':'ET','ms':'MY','th':'TH','jv':'ID','it':'IT','gu':'IN','kn':'IN','yo':'NG','ps':'AF','om':'ET','my':'MM','ff':'SN','ln':'CD','pl':'PL','zh-tw':'TW','uk':'UA','ml':'IN','or':'IN','uz':'UZ','sd':'PK','ne':'NP','su':'ID','ig':'NG','ku':'IQ','lo':'LA','zu':'ZA','mg':'MG','nl':'NL','az':'AZ','ro':'RO','so':'SO','wo':'SN','xh':'ZA','af':'ZA','km':'KH','si':'LK','sn':'ZW','kk':'KZ','za':'CN','as':'IN','ny':'MW','rw':'RW','bm':'ML','st':'LS','tn':'BW','cs':'CZ','el':'GR','ht':'HT','hu':'HU','sv':'SE','rn':'BI','sr':'RS','ak':'GH','lg':'UG','ug':'CN','ca':'AD','ti':'ER','he':'IL','qu':'PE','tg':'TJ','tw':'GH','be':'BY','bg':'BG','ki':'KE','sq':'AL','ee':'GH','kg':'CD','ks':'IN','sk':'SK','tk':'TM','gn':'PY','bo':'CN','da':'DK','hr':'HR','lu':'CD','mn':'MN','fi':'FI','ky':'KG','hy':'AM','no':'NO','sg':'CF','tt':'RU','ka':'GE','kr':'NG','ts':'ZA','bs':'BA','gl':'ES','lt':'LT','sl':'SI','ss':'SZ','ay':'BO','ii':'CN','mk':'MK','nd':'ZW','ga':'IE','lv':'LV','ce':'RU','yi':'IL','li':'NL','ve':'ZA','ba':'RU','et':'EE','nr':'ZA','cv':'RU','kj':'NA','sc':'IT','cy':'GB','eu':'ES','av':'RU','ng':'NA','fj':'FJ','dz':'BT','lb':'LU','os':'GE','wa':'BE','fy':'NL','mt':'MT','sm':'WS','is':'IS','dv':'MV','hz':'NA','bi':'VU','br':'FR','kv':'RU','oc':'FR','to':'TO','mi':'NZ','nv':'US','co':'FR','gd':'GB','cr':'CA','ho':'PG','fo':'FO','ty':'PF','ch':'GU','kl':'GL','mh':'MH','rm':'CH','oj':'CA','iu':'CA','an':'ES','se':'NO','na':'NR','kw':'GB','ik':'US','gv':'IM'};
/** A flag emoji for the install's language (🇸🇦 for Arabic); 🌐 when the language has no country. */
export function languageFlag(raw:string):string{
 const country=FLAG_COUNTRY[canonicalLanguage(raw)];
 return country?[...country].map(c=>String.fromCodePoint(0x1f1e6+c.charCodeAt(0)-65)).join(''):'🌐';
}
