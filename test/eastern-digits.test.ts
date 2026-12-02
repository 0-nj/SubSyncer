import {expect,it} from 'vitest';
import {easternDigits,formatArabic} from '../src/shift/arabic.js';
// Cases after NinjaSubs' numeral tests (github.com/donsaud/NinjaSubs, MIT).
it('keeps numbers that belong to Latin text',()=>{
 expect(easternDigits('الفصل 2 من AK-47 و Boeing 747 وصلت 3 مرات')).toBe('الفصل ٢ من AK-47 و Boeing 747 وصلت ٣ مرات');
 expect(easternDigits('ملف MP4 على Windows 11 في S01E01 و S01_E01 و RTX-4090 و Error 404')).toBe('ملف MP4 على Windows 11 في S01E01 و S01_E01 و RTX-4090 و Error 404');
 expect(easternDigits('لدي 3 أولاد منذ سنة 2024 وقضيت 10 أيام')).toBe('لدي ٣ أولاد منذ سنة ٢٠٢٤ وقضيت ١٠ أيام');
 expect(easternDigits('خصم 95% والسعر 50 دولار الساعة 5:30')).toBe('خصم ٩٥% والسعر ٥٠ دولار الساعة ٥:٣٠');
});
it('formatArabic numerals keep Latin codes and timings',()=>{
 const out=formatArabic('1\n00:01:23,456 --> 00:01:25,000\nشاهد الحلقة 2 على Windows 11\n',{numerals:true});
 expect(out).toBe('1\n00:01:23,456 --> 00:01:25,000\nشاهد الحلقة ٢ على Windows 11\n');
 expect(formatArabic(out,{numerals:true})).toBe(out);
});
