<p align="center">
  <img src="assets/branding/subsyncer-icon-256.png" alt="" width="104" height="104">
</p>

<h1 align="center">SubSyncer</h1>

<p align="center"><b>ترجمات تناسب الفيديو الذي تشغّله.</b></p>

<p align="center"><a href="README.md">English</a> · <a href="README.ar.md">العربية</a></p>

<p align="center">
  <img src="docs/images/setup.jpg" alt="صفحة الإعداد: اربط مصادر الترجمة" width="49%">
  <img src="docs/images/browse.jpg" alt="صفحة التصفح: ابحث عن عنوان واختر نسخة الترجمة المناسبة للفيديو" width="49%">
</p>

<div dir="rtl">

إضافة ترجمات لتطبيقات Stremio وNuvio وغيرها من التطبيقات التي تستخدم إضافات Stremio. تبحث في مصادر ترجمة كثيرة، وترتّب النتائج حسب الملف الذي تشغّله، وتتحقق من توقيتها وتصلحه. الترجمة بالذكاء الاصطناعي بمفتاحك الخاص اختيارية. الإعداد والنتائج متوفرة بالعربية والإنجليزية.

## المزايا

- ترجمات من Community Subtitles وSubtitle Cat وOpenSubtitles بلا مفتاح، ومعها اختياريًا SubDL وSubSource وOpenSubtitles وWyzie وإضافات ترجمة Stremio أخرى.
- ترتيب حسب اسم الإصدار وبصمة الملف وحجمه، مع فحص التوقيت على الفيديو الذي تشغّله.
- إصلاح التأخير ومعدّل الإطارات، وحذف الحقوق والإعلانات، وتنظيف ترجمات ضعاف السمع، وتحويل ASS إلى SRT.
- توقيت من داخل الفيديو عبر TorBox وPremiumize وUsenet المدمج في AIOStreams، وأي خدمة ديبريد أو Usenet خلف وكيل AIOStreams الخاص بك.
- المزامنة بالصوت (اختيارية): الفيديوهات التي لا تحتوي على ترجمة مدمجة تُوقَّت على مواضع بدء الأصوات.
- ترجمة بـ Gemini وOpenRouter بمفتاحك الخاص، وترجمة مزدوجة لتعلّم اللغات.
- لوحة إدارة خاصة.

## التشغيل عبر Docker

تحتاج Docker مع إضافة Compose.

</div>

```sh
mkdir subsyncer && cd subsyncer
curl -fsSLO https://raw.githubusercontent.com/0-nj/SubSyncer/stable/docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/0-nj/SubSyncer/stable/.env.example -o .env
# Edit .env: set PUBLIC_URL, ADMIN_USERNAME and ADMIN_PASSWORD at least.
docker compose up -d
```

<div dir="rtl">

عدّل ملف ‎`.env`‎ وضع فيه على الأقل ‎`PUBLIC_URL`‎ و‎`ADMIN_USERNAME`‎ و‎`ADMIN_PASSWORD`‎. ثم افتح ‎`PUBLIC_URL/configure`‎، وأدخل مفاتيحك واضغط **Create install link**، ثم ثبّت الرابط في Stremio أو Nuvio.

تطبيقات Stremio تحتاج HTTPS لأي عنوان غير ‎`127.0.0.1`‎. ضع أمامه وكيلًا عكسيًا مثل Caddy أو Traefik أو nginx، أو استخدم نفقًا، واجعل ‎`PUBLIC_URL`‎ ذلك العنوان الذي يبدأ بـ https.

للتحديث:

</div>

```sh
docker compose pull && docker compose up -d
```

<div dir="rtl">

تُحفظ إعداداتك وذاكرتك المؤقتة في وحدة التخزين ‎`subsyncer-data`‎.

الصورة هي ‎`ghcr.io/0-nj/subsyncer`‎ لمعماريتي ‎`linux/amd64`‎ و‎`linux/arm64`‎:

| الوسم | ما هو |
|---|---|
| ‎`stable`‎ (وأيضًا ‎`latest`‎) | النسخة المختبرة من فرع ‎`stable`‎. استخدم هذه. |
| ‎`beta`‎ | تغييرات جديدة ما زالت قيد التجربة، من فرع ‎`beta`‎. قد تتعطل. |
| ‎`1.2.3`‎ و‎`1.2`‎ و‎`1`‎ | نسخ ثابتة، من وسوم الإصدارات. |

للتبديل، غيّر الوسم في ‎`docker-compose.yml`‎ (مثلًا ‎`ghcr.io/0-nj/subsyncer:beta`‎) ثم شغّل ‎`docker compose pull && docker compose up -d`‎. راجع [docs/docker-image.md](docs/docker-image.md).

## لوحة الإدارة

افتح ‎`PUBLIC_URL/admin/login`‎، أو استخدم الأيقونة أسفل أي صفحة، وسجّل الدخول بـ ‎`ADMIN_USERNAME`‎ و‎`ADMIN_PASSWORD`‎ من ملف ‎`.env`‎. كلمة المرور 12 حرفًا أو أكثر. تعرض اللوحة التثبيتات والمهام والذاكرة المؤقتة والبلاغات، وفي تبويب **Settings** الحدود اليومية، وفي تبويب **Self-host** خانة لكل خدمة ديبريد وUsenet تُقرأ عبر وكيل AIOStreams، والمزامنة بالصوت.

## الديبريد وUsenet عبر وكيل AIOStreams

خدمات الديبريد مثل Real-Debrid وAllDebrid تسمح باستخدام الحساب من عنوان IP واحد في كل مرة. ولمزامنة الترجمة مع الفيديو نفسه، يجب أن يقرأ SubSyncer أجزاء من الملف الذي تشغّله. لا يفتح SubSyncer ملف ديبريد من عنوانه أبدًا؛ يقرأ فقط عبر وكيل AIOStreams الخاص بك، الذي ينزّل الملف لمشغّلك ولـSubSyncer معًا، فترى الخدمة عنوان IP واحدًا هو عنوان AIOStreams.

1. في AIOStreams فعّل الوكيل (المدمج) للخدمات التي تستخدمها.
2. في صفحة الإعداد، الصق رابط manifest الخاص بـ AIOStreams تحت **Sync to your video**. يجب أن يكون AIOStreams متاحًا على عنوان عام يبدأ بـ ‎`https://`‎.

عندما تشغّل ملفًا، يسأل SubSyncer خدمة AIOStreams لديك عن مصادر العنوان من جديد. يختار الصف المخزّن مسبقًا الذي له اسم الملف وحجمه نفسيهما، من أي خدمة ديبريد أو Usenet تعرضها AIOStreams، ويقرأ أجزاء صغيرة منه فقط عبر رابط الوكيل لذلك الصف: البداية والنهاية وفهرس مسار الترجمة. لا تُفتح الصفوف غير الممرّرة عبر الوكيل ولا الصفوف غير المخزّنة أبدًا، ولا يُفتح إلا صف واحد لكل ملف. ويمكن ترك أي خدمة من تبويب **Self-host** في لوحة الإدارة.

**خادم منزلي.** إذا كان SubSyncer يعمل في المنزل، على اتصال الإنترنت نفسه الذي يشاهد منه المستخدمون، ففعّل **Home server** في تبويب **Self-host** في لوحة الإدارة (أو ضع ‎`HOME_SERVER=true`‎). تسأل صفحة الإعداد حينها *أين يُستضاف SubSyncer؟* لـ Real-Debrid وAllDebrid: **VPS** يبقي طريقة الوكيل أعلاه، و**المنزل** يأخذ مفتاح API الخاص بالمشاهد ويقرأ الملف الذي فتحته إضافة الديبريد للتو (تنزيلات Real-Debrid، وروابط AllDebrid الجاهزة). يبقى الحساب على عنوان IP واحد لأن الخادم يشارك اتصال المشاهد. لا تفعّله أبدًا على VPS.

تفعيل **SubSyncer streams** في صفحة الإعداد هو الطريقة الأدق: يعرف SubSyncer حينها الصف الذي اخترته بالضبط.

## المزامنة بالصوت

بعض الفيديوهات لا تحتوي على مسار ترجمة يُوقَّت عليه (كثير من إصدارات الويب وملفات MP4). عند تفعيل المزامنة بالصوت، يوقّت SubSyncer الترجمات على مواضع بدء الأصوات بدلًا من ذلك:

1. في لوحة الإدارة افتح **Self-host**، وفعّل **Time subtitles by the voices in videos with no subtitle track** واضغط **Save**، أو ضع ‎`AUDIO_SYNC=true`‎ في ‎`.env`‎. ويحدد التبويب نفسه مقدار الصوت المسموح بقراءته لكل فيديو وفي اليوم.
2. تعمل مع كل مصادر الفيديو أعلاه: TorBox وPremiumize وUsenet في AIOStreams، وأي خدمة خلف وكيل AIOStreams.

تقرأ ستة مقاطع صوتية مدة كل منها 30 ثانية موزعة على الفيديو (وخمسة أخرى إذا كان فيها كلام قليل: موسيقى أو قتال أو صمت)، وتجد مواضع بدء الكلام بنموذج صغير لكشف الكلام، ثم تطابق بدايات أسطر الترجمة معها. لا يُطبَّق التعديل إلا إذا كان واضحًا: ثلاثة مقاطع على الأقل متفقة، و35% على الأقل من الأصوات يقابلها سطر، والتطابق أفضل بوضوح من أي تعديل يبعد ثانية. وتُجرَّب أيضًا الترجمات المصنوعة لمعدّل 25 أو 24 إطارًا، ويُكتشف فرق في المقدمة حتى دقيقتين باختبارات أشد. الترجمة التي لا تتطابق في أي مكان تُعرض كما هي.

الصوت مخزّن مع الصورة داخل الملف، فقراءة 30 ثانية من الصوت تكلّف قرابة 30 ثانية من الملف: غالبًا 100–500 ميغابايت إجمالًا. يحدث ذلك بعد أن تظهر قائمة الترجمات، ويجهز التوقيت بعد دقيقة أو دقيقتين، للقائمة التالية وللتنزيل. الحدود: ‎`AUDIO_SYNC_MAX_BYTES`‎ لكل فيديو (768 ميبيبايت) و‎`AUDIO_SYNC_DAILY_BYTES`‎ لكل يوم (20 جيبيبايت). تبقى نتائج الصوت للتثبيت الذي قرأها ولا تُشارك.

## البناء من المصدر

Node.js 22.13 أو أحدث (يُنصح بـ 24) وpnpm 10.32.1:

</div>

```sh
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

```sh
pnpm typecheck
pnpm test
pnpm build
```

<div dir="rtl">

لبناء الصورة بنفسك، ضع ‎`build: .`‎ في ‎`docker-compose.yml`‎ بدلًا من ‎`image:`‎ وشغّل ‎`docker compose up -d --build`‎.

## المزيد

- [كل الإعدادات](docs/settings.md)
- [توقيت الفيديو](docs/video-timing.md)
- [ترجمات الذكاء الاصطناعي](docs/ai-subtitles.md)
- [لوحة الإدارة](docs/admin-dashboard.md)

(هذه الصفحات بالإنجليزية.)

## الأمان

روابط التثبيت تحتوي على إعداداتك ومفاتيحك، فاحتفظ بها لنفسك. واحتفظ أيضًا بملف ‎`.env`‎ ووحدة التخزين لنفسك: فوحدة التخزين تحمل المفاتيح التي تشفّر الإعدادات المحفوظة.

## الترخيص

MIT. راجع [LICENSE](LICENSE) وملفات الترخيص في ‎`assets/providers`‎ و‎`assets/vad`‎ و‎`src/video-sync`‎ و‎`src/ai/terms`‎ للأجزاء المضمّنة من أطراف أخرى.

</div>
