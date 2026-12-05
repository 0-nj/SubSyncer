import {siteAssets,siteHeader,siteFooter,warmAssets} from './site-shell.js';
import {FORMAT_TOOLS,SUBTITLE_VARIABLES,renderAioTemplate,type FormatData} from './label/aio-format.js';

/**
 * The formatter guide at /formatter (English and Arabic, FAQ look, tables) and /formatter.txt (the same reference as
 * plain text, written to be pasted into an AI chat). Every example is rendered by the real formatter against SAMPLE,
 * so the page cannot drift from the code (test/formatter-guide.test.ts also checks each variable and tool is listed).
 */
type Row=[string,string,string,string?];   // syntax, English, Arabic, example result

/** The row used by every example: an Arabic SubDL subtitle, timing confirmed, 66% filename match. */
export const SAMPLE:FormatData={rank:'1',total:5,language:'Arabic',languageCode:'ar',languageEmoji:'🇸🇦',title:'The Batman',
 filename:'The.Batman.2022.1080p.WEB-DL',source:'SubDL',provider:'SubDL',quality:'WEB-DL 1080p',resolution:'1080p',sync:'🟢 in sync',synced:true,
 percent:96,percentText:'96% timing match',filenameMatch:66,ai:false,hearingImpaired:false,hashMatch:false,audioSync:false};

export const VARIABLES:Array<[string,string,string,string]>=[
 // name, type, English, Arabic
 ['rank','text','Position in the list, zero-padded to the list size ("1", "01"). Eastern Arabic digits on Arabic installs.','الترتيب في القائمة ("1" أو "01")، بالأرقام العربية المشرقية في التثبيتات العربية.'],
 ['total','number','How many results are in the list.','عدد النتائج في القائمة.'],
 ['language','text','Subtitle language name in your result description language ("Arabic").','اسم لغة الترجمة بلغة وصف النتائج ("العربية").'],
 ['languageCode','text','Language code ("ar", "en", "pt-br").','رمز اللغة ("ar" أو "en" أو "pt-br").'],
 ['languageEmoji','text','Flag of the language ("🇸🇦"); 🌐 when there is none.','علم اللغة ("🇸🇦")، و🌐 إن لم يوجد.'],
 ['title','text','Movie or show title.','اسم الفيلم أو المسلسل.'],
 ['filename','text','Subtitle file or release name, shortened.','اسم ملف الترجمة أو الإصدار، مختصرًا.'],
 ['source','text','Provider the subtitle came from ("SubDL", "OpenSubtitles", "Gemini").','المصدر الذي جاءت منه الترجمة ("SubDL" أو "OpenSubtitles" أو "Gemini").'],
 ['provider','text','Same as source.','مثل source.'],
 ['quality','text','Release type and resolution from the subtitle name ("WEB-DL 1080p").','نوع الإصدار ودقته من اسم الترجمة ("WEB-DL 1080p").'],
 ['resolution','text','Resolution only ("1080p").','الدقة فقط ("1080p").'],
 ['sync','text','Timing label with its colour: 🟢 in sync, sync fixed, drift fixed, timing match; 🟡 timing unconfirmed, partial match; 🔴 timing mismatch.','علامة التوقيت بلونها: 🟢 متزامنة، أو صُحِّح التوقيت…؛ 🟡 توقيت غير مؤكد؛ 🔴 توقيت غير مطابق.'],
 ['synced','yes/no','Timing is confirmed for your video (the green labels).','التوقيت مؤكد على الفيديو (العلامات الخضراء).'],
 ['percent','number','Measured timing match, 0–100. Empty until SubSyncer has checked the timing.','نسبة تطابق التوقيت المقاسة من 0 إلى 100. فارغة حتى يفحص SubSyncer التوقيت.'],
 ['percentText','text','The percentage SubSyncer shows by default: "96% timing match", or "66% filename match" when timing is not measured.','النسبة التي يعرضها SubSyncer افتراضيًا: «96% تطابق التوقيت»، أو «66% تطابق اسم الملف» إن لم يُقَس التوقيت.'],
 ['filenameMatch','number','How close the subtitle release name is to your video file name, 0–100. Present on every row with a release name, even when timing is measured. Empty when your app sends no file name.','مدى تشابه اسم إصدار الترجمة مع اسم ملف الفيديو، من 0 إلى 100. موجودة في كل نتيجة لها اسم إصدار حتى لو قيس التوقيت. فارغة إن لم يرسل التطبيق اسم الملف.'],
 ['ai','yes/no','Machine translation (SubSyncer AI, shared AI, Wyzie AI or a provider\'s own AI).','ترجمة آلية (ذكاء SubSyncer أو المشتركة أو Wyzie أو ذكاء المصدر).'],
 ['hearingImpaired','yes/no','Subtitle for the hearing impaired (SDH).','ترجمة لضعاف السمع (SDH).'],
 ['hashMatch','yes/no','Made for your exact video file (file hash match).','مصنوعة لملف الفيديو نفسه (تطابق بصمة الملف).'],
 ['audioSync','yes/no','Timing was confirmed by listening to the video\'s audio.','أُكِّد التوقيت بالاستماع إلى صوت الفيديو.'],
];

const SYNTAX:Row[]=[
 ['{subtitle.language}','Insert a value.','يُدرج قيمة.'],
 ['{subtitle.title::upper}','Apply modifiers, left to right.','يطبّق المعدّلات من اليسار إلى اليمين.'],
 ['{subtitle.synced::istrue["yes"||"no"]}','A condition with a true and a false branch.','شرط له فرع صحيح وفرع خاطئ.'],
 ['{subtitle.percent::>=90["A"||"B"||"C"]}','Optional third branch: used when the value is empty.','فرع ثالث اختياري: يُستخدم حين تكون القيمة فارغة.'],
 ['{subtitle.ai::istrue::or::subtitle.hearingImpaired::istrue["⚠"||""]}','Join checks with ::and::, ::or::, ::xor:: (left to right).','اجمع الشروط بـ ::and:: و::or:: و::xor:: (من اليسار إلى اليمين).'],
 ['{subtitle.percent::>=90["🟢"||{subtitle.percent::>=70["🟡"||"🔴"]}]}','Branches may hold values and other conditions, up to 5 levels.','قد تحوي الفروع قيمًا وشروطًا أخرى حتى 5 مستويات.'],
 ['{? · {subtitle.quality}?}','Optional group: shown only when every value inside has one.','مجموعة اختيارية: تظهر فقط حين تكون لكل قيمة داخلها قيمة.'],
 ['\\n','A line break (same as {tools.newLine}).','سطر جديد (مثل {tools.newLine}).'],
];
const MODIFIERS:Row[]=[
 ['::upper','UPPER CASE','أحرف كبيرة'],['::lower','lower case','أحرف صغيرة'],['::title','Title Case Each Word','أول حرف كبير في كل كلمة'],
 ['::trim','Remove spaces at both ends.','يحذف المسافات من الطرفين.'],['::trim("-_")','Remove these characters at both ends.','يحذف هذه الأحرف من الطرفين.'],
 ['::truncate(20)','Cut to 20 characters and add …','يقصّ إلى 20 حرفًا ويضيف …'],['::replace(".", " ")','Replace text.','يستبدل نصًا.'],
 ['::remove("WEB-DL", "x264")','Remove each text.','يحذف كل نص.'],['::length','Number of characters.','عدد الأحرف.'],
 ['::default("?")','Use this when the value is empty.','يُستخدم حين تكون القيمة فارغة.'],['::reverse','Reverse the text.','يعكس النص.'],
 ['::string','Treat the value as text.','يعامل القيمة كنص.'],
];
const CONDITIONS:Row[]=[
 ['::exists','Has a value.','لها قيمة.'],['::istrue / ::isfalse','yes/no values.','قيم نعم/لا.'],
 ['::>=66  ::>66  ::<=66  ::<66','Compare numbers (any number you like).','مقارنة أرقام (أي رقم تريده).'],
 ['::=SubDL','Equal (not case-sensitive).','يساوي (دون تمييز حالة الأحرف).'],['::~Batman','Contains.','يحتوي.'],
 ['::$The','Starts with.','يبدأ بـ.'],['::^DL','Ends with.','ينتهي بـ.'],['::in("SubDL", "SubSource")','Is one of these.','واحد من هذه.'],
];
const TOOLS:Row[]=[
 ['{tools.newLine}','Start a new line.','يبدأ سطرًا جديدًا.'],
 ['{tools.removeLine}','Drop the line it is on.','يحذف السطر الذي هو فيه.'],
 ['{tools.hideResult}','SubSyncer only: leave this subtitle out of the results (for example below 66% filename match). The other results are ranked without gaps. AI translation offer rows are never hidden.','خاص بـ SubSyncer: يُخرج هذه الترجمة من النتائج (مثلًا تحت 66% تطابق اسم الملف). تُرقَّم بقية النتائج دون فجوات. صفوف عرض الترجمة بالذكاء الاصطناعي لا تُخفى.'],
];
const EXAMPLES:Array<[string,string,string]>=[
 ['{subtitle.languageEmoji} {subtitle.language} · {subtitle.source}','Flag, language and provider.','العلم واللغة والمصدر.'],
 ['{subtitle.filenameMatch::>=66["🟢"||"🟡"]} {subtitle.filenameMatch}% file match','Green at 66% filename match or more.','أخضر عند 66% تطابق اسم الملف أو أكثر.'],
 ['{subtitle.filenameMatch::<66["{tools.hideResult}"||""]}{subtitle.language} · {subtitle.filename}','Hide every result below 66% filename match.','إخفاء كل نتيجة تحت 66% تطابق اسم الملف.'],
 ['{subtitle.synced::istrue["✅"||"⏳"]} {subtitle.percentText::default("not checked")}','Timing confirmed or not, with the percentage.','هل التوقيت مؤكد، مع النسبة.'],
 ['{subtitle.rank}. {subtitle.title::upper}{? · {subtitle.quality}?}{tools.newLine}{subtitle.sync}','Two lines: title and quality, then timing.','سطران: الاسم والجودة، ثم التوقيت.'],
 ['{subtitle.ai::istrue["🤖 "||""]}{subtitle.provider::in("SubDL", "SubSource")["⭐ "||""]}{subtitle.filename::truncate(20)}','Mark AI and favourite providers, short file name.','تمييز الذكاء الاصطناعي والمصادر المفضلة، واسم ملف قصير.'],
];

const esc=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const guideExamples=()=>EXAMPLES.map(([template,en,ar])=>({template,en,ar,result:renderAioTemplate(template,SAMPLE)}));
const shown=(v:string)=>v===''?'(hidden)':v;

/** The plain-text reference for an AI chat. */
export function formatterGuideText():string{
 const table=(rows:Row[])=>rows.map(([s,en])=>`- \`${s}\`: ${en}`).join('\n');
 return [
  '# SubSyncer result formatter',
  'Write one template; SubSyncer fills it for every subtitle result in Stremio. The syntax follows the AIOStreams custom formatter, but the section is `subtitle.` (not `stream.`) and only the variables and tools below exist. Unknown variables make setup refuse the template. Maximum 1,000 characters.',
  '',
  '## Syntax', table(SYNTAX),
  '', '## Variables ({subtitle.NAME})',
  ...VARIABLES.map(([n,t,en])=>`- \`subtitle.${n}\` (${t}): ${en}`),
  '', '## Modifiers', table(MODIFIERS),
  '', '## Conditions (inside a chain, before ["true"||"false"])', table(CONDITIONS),
  '', '## Tools', table(TOOLS),
  '', '## Example values used below', ...Object.entries(SAMPLE).map(([k,v])=>`- subtitle.${k} = ${JSON.stringify(v)}`),
  '', '## Examples', ...guideExamples().flatMap(e=>[`- ${e.en}`,`  Template: ${e.template}`,`  Result: ${shown(e.result).replace(/\n/g,'\n          ')}`]),
  '', '## Notes',
  '- Write branch text in double quotes: ["yes"||"no"]. Inside a branch, values are written with braces: ["{subtitle.language}"||""].',
  '- Lines that end up empty are dropped.',
  '- A template that never uses subtitle.ai, subtitle.source or subtitle.provider still gets a 🤖 mark on machine translations.',
  '- Not available from AIOStreams: the stream., service., addon. and config. sections, and modifiers not listed here (an unknown modifier leaves the value unchanged).',
  '',
 ].join('\n');
}

export function formatterGuidePage():string{
 const page=(lang:'en'|'ar')=>{
  const ar=lang==='ar',t=(en:string,a:string)=>ar?a:en;
  const code=(s:string)=>`<code dir="ltr">${esc(s)}</code>`;
  const rows=(list:Row[])=>`<div class="fmt-table-wrap"><table class="fmt-table"><thead><tr><th>${t('Syntax','الصيغة')}</th><th>${t('What it does','ماذا تفعل')}</th></tr></thead><tbody>${list.map(([s,en,a])=>`<tr><td>${code(s)}</td><td>${esc(ar?a:en)}</td></tr>`).join('')}</tbody></table></div>`;
  const sections:Array<[string,string,string,string]>=[
   ['syntax','Syntax','الصيغة',rows(SYNTAX)],
   ['variables','Variables','المتغيرات',`<div class="fmt-table-wrap"><table class="fmt-table"><thead><tr><th>${t('Variable','المتغير')}</th><th>${t('Type','النوع')}</th><th>${t('Meaning','المعنى')}</th><th>${t('Example','مثال')}</th></tr></thead><tbody>${VARIABLES.map(([n,type,en,a])=>`<tr><td>${code('{subtitle.'+n+'}')}</td><td class="fmt-type">${esc(ar?{text:'نص',number:'رقم','yes/no':'نعم/لا'}[type]!:type)}</td><td>${esc(ar?a:en)}</td><td>${code(String(SAMPLE[n]))}</td></tr>`).join('')}</tbody></table></div>`],
   ['modifiers','Modifiers','المعدّلات',rows(MODIFIERS)],
   ['conditions','Conditions','الشروط',rows(CONDITIONS)],
   ['tools','Tools','الأدوات',rows(TOOLS)],
   ['examples','Examples','أمثلة',`<p class="fmt-note">${t('Results use the example values in the Variables table.','النتائج مبنية على القيم في عمود «مثال» من جدول المتغيرات.')}</p><div class="fmt-table-wrap"><table class="fmt-table"><thead><tr><th>${t('Template','القالب')}</th><th>${t('Result','النتيجة')}</th></tr></thead><tbody>${guideExamples().map(e=>`<tr><td><span class="fmt-label">${esc(ar?e.ar:e.en)}</span>${code(e.template)}</td><td class="fmt-result">${e.result?`<pre dir="auto">${esc(e.result)}</pre>`:`<em>${t('hidden','مخفية')}</em>`}</td></tr>`).join('')}</tbody></table></div>`],
   ['aiostreams','Compared with AIOStreams','مقارنة بـ AIOStreams',`<ul class="fmt-list"><li>${t('Same language: values, ::modifiers, conditions, ["true"||"false"] branches, {? ?} groups and tools.','اللغة نفسها: القيم والمعدّلات والشروط والفروع ["…"||"…"] والمجموعات {? ?} والأدوات.')}</li><li>${t('The section is ','القسم هو ')}${code('subtitle.')}${t(' instead of ',' بدل ')}${code('stream.')}${t('; there is no service., addon. or config.','، ولا يوجد service. أو addon. أو config.')}</li><li>${code('{tools.hideResult}')}${t(' and the subtitle variables above are SubSyncer only.',' والمتغيرات أعلاه خاصة بـ SubSyncer.')}</li><li>${t('Modifiers not listed here are not supported; an unknown modifier leaves the value unchanged. At most 1,000 characters.','المعدّلات غير المذكورة هنا غير مدعومة، والمعدّل المجهول يترك القيمة كما هي. الحد 1000 حرف.')}</li></ul>`],
  ];
  const nav=sections.map(([id,en,a])=>`<a href="#${lang}-${id}" data-topic="${lang}-${id}"><span>${ar?a:en}</span></a>`).join('');
  const body=sections.map(([id,en,a,html])=>`<section class="faq-group" id="${lang}-${id}"><h2>${ar?a:en}</h2>${html}</section>`).join('');
  return `<div class="faq fmt" data-locale="${lang}"${ar?' hidden':''}><section class="faq-hero"><h1>${t('Result formatter.','منسّق النتائج.')}</h1><p class="faq-lede">${t('Choose exactly what each subtitle result says in your player. Same language as the AIOStreams formatter, with SubSyncer\'s own values.','اختر ما تقوله كل نتيجة ترجمة في المشغّل. اللغة نفسها التي يستخدمها منسّق AIOStreams، مع قيم SubSyncer الخاصة.')}</p><div class="fmt-actions"><button type="button" class="fmt-copy" data-copy-guide data-done="${t('Copied','نُسخ')}">${t('Copy for AI','انسخ للذكاء الاصطناعي')}</button><a class="fmt-text" href="/formatter.txt" target="_blank" rel="noopener">${t('Plain text','نص عادي')}</a><p class="fmt-hint">${t('Paste it into ChatGPT, Gemini or Claude and describe the look you want; put the template it writes in Setup → Custom result format.','الصقه في ChatGPT أو Gemini أو Claude وصِف الشكل الذي تريده، ثم ضع القالب الذي يكتبه في الإعداد ← تنسيق النتائج المخصص.')}</p></div></section><div class="faq-body"><nav class="faq-topics" aria-label="${t('Topics','المواضيع')}">${nav}</nav><div class="faq-groups">${body}</div></div></div>`;
 };
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${siteAssets}<link rel="stylesheet" href="/ui/faq.css?v=1.0.1"><link rel="stylesheet" href="/ui/formatter.css?v=1.0.0"><title>SubSyncer · Result formatter</title>${warmAssets}</head><body class="night-theme faq-page fmt-page">${siteHeader('formatter')}<main class="wrap">${page('en')}${page('ar')}</main>${siteFooter}<script defer src="/ui/formatter.js?v=1.0.0"></script></body></html>`;
}

/** Every variable and tool the formatter accepts (checked by tests against the tables above). */
export const documentedNames={variables:VARIABLES.map(v=>v[0]),tools:TOOLS.map(t=>/tools\.(\w+)/.exec(t[0])![1]!)};
export const formatterNames={variables:[...SUBTITLE_VARIABLES] as string[],tools:[...FORMAT_TOOLS] as string[]};
