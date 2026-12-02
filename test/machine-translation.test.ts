import {it,expect} from 'vitest';
import {looksMachineTranslated,machineTranslationHits} from '../src/verify/machine-translation.js';

const srt=(lines:string[])=>lines.map((text,i)=>`${i+1}\n00:00:${String(10+i).padStart(2,'0')},000 --> 00:00:${String(10+i).padStart(2,'0')},900\n${text}\n`).join('\n');

it('flags word-for-word English idioms that providers ship as ordinary subtitles',()=>{
 // Lines of the shape found in a machine-translated Dexter upload (display-order punctuation included).
 const body=srt(['.من سخيف جيمي هوفا','!القرف! أوه','.اه أوه -','!ط ط','.القرف المقدس','.أنا لا أعطي القرف']);
 expect(machineTranslationHits(body).length).toBeGreaterThanOrEqual(5);
 expect(looksMachineTranslated(body)).toBe(true);
});

it('leaves human Arabic alone, including "silly" and a stray interjection',()=>{
 const body=srt(['لا، الأمر سخيف','إنها كلمة سخيفة بلا معنى','أترين كم كنت سخيفة حينها؟','هذا كلام سخيف.','كانت سخيف له','تباً!','يا للقرف','اه أوه','همم']);
 expect(looksMachineTranslated(body)).toBe(false);
});

it('needs whole words: "انت" inside "كانت" is not "you"',()=>{
 expect(machineTranslationHits(srt(['كانت سخيف له']))).toEqual([]);
});

it('ignores timecodes, markup and Latin-only lines',()=>{
 const body=srt(['<i>القرف المقدس</i>','{\\an8}ط ط ط','Holy shit','Uh-huh']);
 expect(machineTranslationHits(body)).toEqual(['القرف المقدس','ط ط ط']);
});
