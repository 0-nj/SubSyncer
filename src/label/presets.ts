/** SubSyncer's own result formats (the setup preset list). Any other saved format is the user's own. */
export const resultFormatPresets=[
 {id:'compact',locale:'en',en:'Compact: language and timing',ar:'مختصر: اللغة والتوقيت',format:'{rank}. {language} · {sync} · {percent}'},
 {id:'arabic-compact',en:'Arabic: language and timing',ar:'اللغة والتوقيت',locale:'ar',format:'{rank}. العربية · {sync} · {percent}'},
 {id:'source',locale:'en',en:'Source, quality and timing',ar:'المصدر والجودة والتوقيت',format:'{rank}. {source} · {quality} · {sync} · {percent}'},
 {id:'arabic-source',en:'Arabic: source, quality and timing',ar:'المصدر والجودة والتوقيت',locale:'ar',format:'{rank}. {source} · {quality} · {sync} · {percent}'},
 {id:'filename',locale:'en',en:'Filename and timing',ar:'اسم الملف والتوقيت',format:'{rank}. {filename} · {sync} · {percent}'},
 {id:'title',locale:'en',en:'Title, quality and timing',ar:'العنوان والجودة والتوقيت',format:'{rank}. {title} · {quality} · {sync} · {percent}'},
 {id:'arabic-title',en:'Arabic: title, quality and timing',ar:'العنوان والجودة والتوقيت',locale:'ar',format:'{rank}. {title} · {quality} · {sync} · {percent}'},
 {id:'arabic-filename',en:'Arabic: filename and timing',ar:'اسم الملف والتوقيت',locale:'ar',format:'{rank}. {filename} · {sync} · {percent}'},
 {id:'default',en:'Full description',ar:'الوصف الكامل',format:''},
];
const PRESET_FORMATS=new Set(resultFormatPresets.map(p=>p.format));
/** True for a template the user wrote: it is shown exactly as written, with nothing added by SubSyncer. */
export function isCustomFormat(format?:string):boolean{return !!format&&format!=='full'&&!PRESET_FORMATS.has(format);}
