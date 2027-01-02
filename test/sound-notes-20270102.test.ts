import { expect, it } from 'vitest';
import { dropSoundNotes } from '../src/ai/provider.js';

it('removes translated sound notes and bracketed speakers beside speech', () => {
  expect(dropSoundNotes('- [laughs]\n- Hello.', '- [يضحك]\n- مرحبا.')).toBe('مرحبا.');
  expect(dropSoundNotes('[Dexter] Hello.', '[ديكستر] مرحبا.')).toBe('مرحبا.');
  expect(dropSoundNotes('[Man 2]: Stop!', '[رجل ٢]: توقف!')).toBe('توقف!');
  expect(dropSoundNotes('(SIGHS) Fine.\nGo.', '(يتنهد) حسنا.\nاذهب.')).toBe('حسنا.\nاذهب.');
  expect(dropSoundNotes('- <i>[Door opens]</i>\n- Who is it?\n- Me.', '- <i>[يفتح الباب]</i>\n- من؟\n- أنا.')).toBe('- من؟\n- أنا.');
});

it('keeps signs, whispered lines and anything the source does not mark as a note', () => {
  for (const [source, text] of [
    ['[Two Years Later]\nHello.', '[بعد عامين]\nمرحبا.'],
    ['[Tokyo, 2174]\nHello.', '[طوكيو، ٢١٧٤]\nمرحبا.'],
    ['(he must not know)\nHello.', '(يجب ألا يعرف)\nمرحبا.'],
    ['[laughs]\n(he must not know)', '[يضحك]\n(يجب ألا يعرف)'],
    ['Hello.', 'مرحبا (يا جون).'],
    ['[laughs]', '[يضحك]'],
    ['[laughs] Hello.', '[يضحك]'],
  ] as const) expect(dropSoundNotes(source, text)).toBe(text);
});
