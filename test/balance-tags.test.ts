import {expect,it} from 'vitest';
import {balanceTags,cleanupCues} from '../src/shift/cleanup.js';
it('closes, drops and keeps tags per cue',()=>{
 expect(balanceTags('<i>- Hello! <custom>world</custom>')).toBe('<i>- Hello! world</i>');
 expect(balanceTags('<i>one\ntwo</i>')).toBe('<i>one\ntwo</i>');
 expect(balanceTags('text</i> more')).toBe('text more');
 expect(balanceTags('<i><b>x</i> y</b>')).toBe('<i><b>x</b></i> y');
 expect(balanceTags('<c.yellow>Hi</c> <v Bob>there</v>')).toBe('Hi there');
 expect(balanceTags('a<00:00:01.500>b<br>c')).toBe('ab\nc');
 expect(balanceTags('I <3 you, a < b')).toBe('I <3 you, a < b');
 expect(balanceTags('<I class="x">loud</I>')).toBe('<i>loud</i>');
 expect(balanceTags('<i></i>')).toBe('');
});
it('runs with the common-errors fix on SRT and VTT',()=>{
 const vtt='WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Bob><i>Hello\n\n00:00:03.000 --> 00:00:04.000\n<c.red></c>\n';
 const out=cleanupCues(vtt,{removeHearingImpaired:false,fixUppercase:false,fixOcr:true}).content;
 expect(out).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<i>Hello</i>\n');
 const srt='1\n00:00:01,000 --> 00:00:02,000\n<i>Hello\n';
 expect(cleanupCues(srt,{removeHearingImpaired:false,fixUppercase:false,fixOcr:false}).content).toBe(srt);
});
