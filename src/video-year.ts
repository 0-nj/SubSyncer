import { phrase } from './label/label.js';
/**
 * The year in a movie's video filename, when it contradicts the title's release year.
 * No year in the name, or any year within one of the title's (cinema vs streaming vs local release), is no conflict.
 * Years that are part of the title (1917, Blade Runner 2049) are ignored the same way or by being in the future.
 */
export function filenameYearConflict(filename:string|undefined,titleYear:string|number|undefined,title?:string):number|undefined {
 const year=Number(String(titleYear??'').slice(0,4));
 if(!filename||!Number.isInteger(year)||year<1900)return;
 const latest=new Date().getUTCFullYear()+1;
 // Numbers in the title itself (Wonder Woman 1984, 1917, 2001: A Space Odyssey) are not release years.
 const inTitle=new Set([...(title??'').matchAll(/(?<![0-9])(\d{4})(?![0-9])/g)].map(m=>Number(m[1])));
 const name=filename.replace(/\.[a-z0-9]{2,4}$/i,'');
 const matches=[...name.matchAll(/(?<![0-9])((?:19|20)\d{2})(?![0-9]|p\b|x\d)/gi)].filter(m=>{const y=Number(m[1]);return y>=1900&&y<=latest&&!inTitle.has(y);});
 const found=matches.map(m=>Number(m[1]));
 if(!found.length||found.some(y=>Math.abs(y-year)<=1))return;
 // The file named exactly as the title: a festival or home-country year can sit years before the listed one
 // (Ramayana: The Legend of Prince Rama, Japan 1993, listed 1997: 28 false warnings, 2026-12-08). Remakes are decades apart.
 const plain=(s:string)=>s.normalize('NFKD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/&/g,'and').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 const before=matches[0]?.index!==undefined?plain(name.slice(0,matches[0].index)):'';
 if(title&&before&&before===plain(title)&&found.some(y=>Math.abs(y-year)<=5))return;
 return found.at(-1);
}

/** Short note appended to every row when the playing file looks like a different film. */
export const yearNote=(fileYear:number,locale:string)=>locale==='ar'?`⚠ ملف الفيديو من سنة ${fileYear}`:`⚠ ${phrase('video file says',locale)} ${fileYear}`;
