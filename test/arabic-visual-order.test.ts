import {describe,expect,it} from 'vitest';
import {formatArabic} from '../src/shift/arabic.js';
const strip=(s:string)=>s.replace(/‏/g,'');
describe('visual-order Arabic dialogue',()=>{
 const file='1\n00:01:00,000 --> 00:01:03,000\nكلاريس إم)، طاب صباحك) -\n(طاب صباحك سيد (كروفورد -\n\n2\n00:01:04,000 --> 00:01:06,000\n.هل أنت مستعدة -\n?لماذا -\n';
 it('keeps display-order dialogue and brackets without reversing letters',()=>{
  const out=strip(formatArabic(file,{punctuation:true}));
  // Stremio lays lines out left to right, so display order is what these files already use.
  expect(out).toContain('كلاريس إم)، طاب صباحك) -\n(طاب صباحك سيد (كروفورد -\n');
  expect(out).toContain('.هل أنت مستعدة -\nلماذا؟ -\n');
  expect(out).toContain('00:01:00,000 --> 00:01:03,000');
 });
 it('keeps styling tags in place and leaves the file unchanged when punctuation fixing is off',()=>{
  expect(strip(formatArabic('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}كلاريس إم)، طاب صباحك) -\n<i>(طاب صباحك سيد (كروفورد -</i>\n',{punctuation:true})))
   .toContain('{\\an8}كلاريس إم)، طاب صباحك) -\n<i>(طاب صباحك سيد (كروفورد -</i>');
  expect(formatArabic(file,{})).toBe(file);
 });
 it('repairs mismatched brackets on dash-less lines in such files and writes the rest in display order',()=>{
  const out=strip(formatArabic(file+'\n3\n00:01:07,000 --> 00:01:08,000\n!(ستاريلنغ)\n(ولاية (فيرجينيا\nمكتب التحقيقات الفيدرالي.\n',{punctuation:true}));
  expect(out).toContain('!(ستاريلنغ)\n(ولاية (فيرجينيا\n.مكتب التحقيقات الفيدرالي\n');
 });
 it('keeps carriage returns after the formatted text in CRLF files',()=>{
  const out=formatArabic(file.replace(/\n/g,'\r\n')+'\r\n3\r\n00:01:07,000 --> 00:01:08,000\r\n!(ستاريلنغ)\r\n',{punctuation:true});
  expect(out.split('\n').every(line=>!line.includes('\r')||line.endsWith('\r'))).toBe(true);
  expect(strip(out)).toContain('(طاب صباحك سيد (كروفورد -\r\n');expect(strip(out)).toContain('!(ستاريلنغ)\r\n');
 });
 it('writes logical-order files in display order, keeps a lone interrupted line, and is idempotent',()=>{
  const normal='1\n00:00:01,000 --> 00:00:02,000\n- (كلاريس إم)، طاب صباحك\n- طاب صباحك سيد (كروفورد)\n\n2\n00:00:03,000 --> 00:00:04,000\nكنت سأقول -\n';
  const shown='1\n00:00:01,000 --> 00:00:02,000\nكلاريس إم)، طاب صباحك) -\n(طاب صباحك سيد (كروفورد -\n\n2\n00:00:03,000 --> 00:00:04,000\nكنت سأقول -\n';
  expect(formatArabic(normal,{punctuation:true})).toBe(shown);
  expect(formatArabic(shown,{punctuation:true})).toBe(shown);
 });
 it('treats ♪ as a neutral edge: song lines read right to left, sound tags stay whole',()=>{
  const normal='1\n00:00:01,000 --> 00:00:02,000\n♪ أحبك.\n[هدير رعد]\n\n2\n00:00:03,000 --> 00:00:04,000\n- ♪ أحبك\n- لا\n';
  const out=strip(formatArabic(normal,{punctuation:true}));
  expect(out).toContain('\n.أحبك ♪\n[هدير رعد]\n');
  expect(out).toContain('\nأحبك ♪ -\nلا -\n');
  expect(strip(formatArabic(out,{punctuation:true}))).toContain('\nأحبك ♪ -\nلا -\n');
 });
});
