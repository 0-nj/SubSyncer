import { describe, expect, it } from 'vitest';
import { arabicProblems } from '../src/ai/arabic-qa.js';

const found = (arabic: string, source = 'He said it.', options = {}) => arabicProblems(source, arabic, options).join(' | ');
const CAST = 'Eren Yeager (m), Mikasa Ackerman (f), Armin Arlert (m)';

describe('Arabic grammar checks', () => {
  it('names the shortened verb after أن / لن / كي / لم', () => {
    for (const [wrong, right] of [
      ['يضايقني أن تستخفين بي', 'تستخفي'], ['لم يذهبون إلى المدرسة', 'يذهبوا'], ['لن تفعلين ذلك', 'تفعلي'], ['يجب أن تكونون مستعدين', 'تكونوا'],
      ['أريدهما أن يذهبان الآن', 'يذهبا'], ['جئت لكي تعرفين الحقيقة', 'تعرفي'], ['اختبئي كي لا يرونك', 'يروك'], ['لن يقتلونني', 'يقتلوني'],
      ['يمكنك أن تبقين هنا', 'تبقي'], ['أريد أن تأتين معي', 'تأتي'], ['ولن يؤمنون بك', 'يؤمنوا'], ['عليكِ أن تختارين', 'تختاري'], ['قبل أن تنامين', 'تنامي'],
    ] as const) expect(found(wrong), wrong).toContain(right + '"');
  });
  it('leaves verbs with a ن of their own, nouns after أنّ and the feminine plural alone', () => {
    for (const right of [
      'أريد أن يكون هنا', 'لن تخون أصدقاءها', 'لم يحزن أحد', 'يجب أن تستعين بمحام', 'أريد أن أبين لك', 'يجب أن تبين السبب', 'لن يتعاون معنا', 'لن يتهاون في الأمر',
      'لكي يعين الفقراء', 'لن تهين أحدا', 'أعتقد أن تمارين اليوم صعبة', 'أظن أن تأمين السيارة انتهى', 'أعرف أن تسعين منهم ماتوا', 'يبدو أن تقريرين وصلا', 'قال إن تذكرتين تكفيان وأن تذكرتين لا تكفيان',
      'سمعت أن تلفزيون الجيران تعطل', 'أعلم أن يونان هنا', 'أعلم أنّ تاجرين وصلا', 'يجب أن يذهبوا', 'لن تفعلي ذلك', 'أن تخبريني', 'لن يقتلوك', 'لن يقتلونا', 'أريد أن ترينا الطريق', 'النساء لن ينجون', 'أريد أن يطمئن', 'لن يبرهن على ذلك',
      'أعرف أنك تستخفين بي', 'أن تعطيني فرصة', 'لن تعاين المكان', 'لا تعرفين شيئا', 'حتى تعرفين قيمتي', 'ألا تعرفين؟', 'يجب أن يتكون من جزأين', 'أعتقد أن توأمين ولدا', 'أريد أن تتزين', 'لن يدين القاضي المتهم', 'أظن أن تمارينك مفيدة', 'يجب أن يلون الرسم', 'لن يبينوا السبب', 'لن تستكين', 'أن يهان', 'قبل أن تحين الساعة', 'أعتقد أن تحسين الوضع ممكن', 'أعتقد أن يومين يكفيان',
    ]) expect(found(right), right).toBe('');
    expect(found('أعتقد أن تايسون قتله وأن ترينتون بعيدة', 'I think Tyson killed him and Trenton is far.')).toBe('');
  });
  it('names the short form after لم', () => {
    for (const [wrong, right] of [
      ['السور لم ينهار منذ مئة عام', 'ينهر'], ['لم يعود أحد', 'يعد'], ['لم يكون هناك', 'يكن'], ['لم يبقى شيء', 'يبق'], ['لم ينجو أحد', 'ينج'], ['لم يستطيع النوم', 'يستطع'], ['لم أرى شيئا', 'أر'],
      ['لم يعطيه فرصة', 'يعطه'], ['لم أنساك', 'أنسك'], ['لم يزورني أحد', 'يزرني'], ['لم يأتي بعد', 'يأت'], ['ولم أنام', 'أنم'], ['لم تعيش طويلا', 'تعش'], ['لم يحتاجك', 'يحتجك'], ['لم يبدو سعيدا', 'يبد'],
    ] as const) expect(found(wrong), wrong).toContain(right + '"');
    expect(found('ألم يعود بعد؟', "Hasn't he come back yet?")).toContain('يعد"');
  });
  it('leaves long vowels that belong there', () => {
    for (const right of [
      'لم يحاول أحد', 'لم يتناول طعامه', 'لم يتعاون معنا', 'لم يغير رأيه', 'لم يصور شيئا', 'لم يعين مديرا', 'لم أفوت أي حلقة', 'لم يبال بنا', 'لم يناد أحدا', 'لم يعودوا', 'لم تعودي', 'لم يعودا', 'لم يكونوا هنا', 'لم يستطيعوا',
      'لم يخبرني', 'لم تخبريني', 'لم تعطي شيئا', 'لم يقتلاه', 'لم ينسياه', 'لم يسافر', 'لم أتخيل ذلك', 'لم يقيد أحد', 'لم يعاقب', 'لم يحي الحفل', 'لم يحاولا', 'لم يتجاوز الحد', 'لم ينهاروا', 'لم يعّود نفسه', 'لم أعود نفسي على هذا', 'لم يعطنا', 'لم يزوّد أحدا', 'لم يطور نفسه', 'لم يستجوب أحدا', 'لم يكونا هنا', 'لم يخونا أحدا', 'لم تكوني هنا', 'لم تهيني أحدا', 'لم يحاولوا', 'لم تزيني البيت', 'لم يتبينا الأمر', 'لم يستعينا بأحد', 'لم يساعدني', 'لم يداوه', 'لم يخترنا', 'لم ير أحدا',
    ]) expect(found(right), right).toBe('');
    expect(found('لم يكون صداقات جديدة', 'He never made new friends.')).toBe('');
    expect(found('لم أزور التوقيع', "I didn't forge the signature.")).toBe('');
  });
  it('does not take لِمَ "why" for لم', () => {
    expect(found('لم تبكين؟', 'Why are you crying?')).toBe('');
    expect(found('لم يعود إلى هنا؟', 'What is he coming back for?')).toBe('');
    expect(found('لم تبكين؟', 'Crying?')).toBe('');
    expect(found('لِمَ تبكين')).toBe('');
    expect(found('فلم تفعلين هذا', 'So why are you doing this')).toBe('');
    expect(found('ألم تشعرين به كل يوم', 'A pain you feel every day')).toBe('');
  });
  it('flags commands that do not exist', () => {
    expect(found('انجيا!', 'Survive!')).toContain('انجوا');
    expect(found('اذهبان من هنا')).toContain('اذهبا');
    expect(found('اهربون!')).toContain('اهربوا');
    for (const right of ['انجوا!', 'ابقيا على قيد الحياة', 'أنجيا نفسيكما', 'ادعيا أنهما مريضان', 'اذهبا', 'نجحا في الامتحان', 'اجلسي', 'تعاليا', 'ابقين هنا', 'أجمعين']) expect(found(right), right).toBe('');
  });
  it('wants a dual adjective for a pair of body parts', () => {
    expect(found('كانت أذناك حمراء')).toContain('حمراوين');
    expect(found('له عينان زرقاء')).toContain('زرقاوان');
    expect(found('يداك باردة')).toContain('باردتان');
    for (const right of ['عيناك زرقاوان', 'كانت أذناك حمراوين', 'البقعة على يديك حمراء', 'عينك زرقاء', 'كل زهرة لمستها يداك جميلة', 'يداك على سيارة حمراء', 'العالم في عينيك جميل', 'عيناك، جميلة أنت']) expect(found(right), right).toBe('');
  });
  it('flags broken words and names in Latin letters, not brands', () => {
    expect(found('توقفوا عن تسمية أنفسكم «فيلق الح Garrison»', 'Stop calling yourself "Garrison Corps"')).toContain('الح Garrison');
    expect(found('أنا جاد يا سكايler', "I'm serious, Skyler.")).toContain('سكايler');
    expect(found('اهرب يا Eren', 'Run, Eren', { characters: CAST })).toContain('"Eren"');
    expect(found('Captain، انتظر', 'Captain, wait')).toContain('"Captain"');
    for (const [right, source] of [
      ['أنا OK', "I'm OK"], ['اشتريت iPhone جديدا', 'I bought a new iPhone'], ['ابحث في Google', 'Look it up on Google'], ['زوروا www.example.com الآن', 'Visit www.example.com now'], ['مشغل الـDVD معطل', 'The player is broken'], ['وصلتني رسالة على الـWhatsApp', 'I got a WhatsApp message'],
      ['{\\an8}<i>مرحبا</i>', 'Hello'], ['فرقة The Beatles', 'The Beatles'], ['ألم Google', 'Google'], ['قميص Nike وسروال Levi’s', 'A Nike shirt and Levi’s trousers'], ['ال<i>Netflix</i>', 'Netflix'],
    ] as const) expect(found(right, source), right).toBe('');
  });
  it('wants the dual when the source proves two people', () => {
    for (const [wrong, source, cast] of [
      ['أنتم الاثنان، اسمعا', 'You two, listen', undefined], ['شكرا لكم', 'Thank you both.', undefined], ['اهربوا يا إرين وميكاسا', 'Eren, Mikasa, run!', CAST], ['إرين وميكاسا، اهربوا', 'Eren and Mikasa, run!', CAST],
      ['إرين، ميكاسا، لا تتحركوا', 'Eren! Mikasa! Don’t move!', CAST], ['عندما تقعون في مشكلة، ساعدا بعضكما', "When you're in trouble, help each other out.", undefined],
    ] as const) expect(found(wrong, source, { characters: cast }), wrong).toMatch(/dual/);
    for (const [right, source, cast] of [
      ['اهربا يا إرين وميكاسا', 'Eren, Mikasa, run!', CAST], ['اهربوا جميعا', 'Eren, Mikasa, Armin, run!', CAST], ['اهربوا', 'Eren, Mikasa, everyone, run!', CAST], ['إرين وميكاسا هربا، لكم ذلك', 'Eren and Mikasa escaped, you see', CAST],
      ['أنتما تعرفان أنكم جميعا في خطر', 'You two know that you are all in danger', undefined], ['كما تعلمون', 'As you know', undefined], ['أنتم جبناء وكاذبون', "You're both a coward and a liar", undefined], ['كم مرة قلت لكما؟', 'How many times did I tell you two?', undefined], ['السلام عليكم أنتما', 'Peace be upon you two', undefined],
      ['كان حاكما وأنتم تعرفون', 'He was a ruler and you know it', undefined], ['- أنتما!\n- أنتم!', '- You two!\n- You!', undefined], ['اختفوا أمامكما', 'They vanished in front of you two', undefined], ['إرين، ميكاسا هنا معكم', 'Eren, Mikasa is here with you', CAST],
    ] as const) expect(found(right, source, { characters: cast }), right).toBe('');
  });
  it('applies the grammar rules to Modern Standard Arabic only', () => {
    for (const line of ['لم يعود', 'أن تستخفين بي', 'انجيا', 'عيناك زرقاء', 'أنتم الاثنان']) expect(found(line, 'You two', { dialect: true }), line).toBe('');
    expect(found('فيلق الح Garrison', 'Garrison', { dialect: true })).toContain('Garrison');
  });
});
