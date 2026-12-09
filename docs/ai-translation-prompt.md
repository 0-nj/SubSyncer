# Translation prompt v8

Current version: `subsyncer-dialogue-only-json-v8-show-card`. Changes after the 2026-12-09 English-vs-Spanish re-run on the same episode, where most remaining errors were gender:

- **Pass 0, the show card** (`src/ai/show-card.ts`). Before an Arabic job translates, the user's own model reads the whole episode once (lines as `id: text`, with hint lines) and returns each person's gender with how sure (`high` when the lines settle it, `medium` from the name alone) and the evidence, their role, relationships and notes. Every batch gets it as `context.show` (at most 1500 characters); people the TMDB cast list lacks join `context.characters` only when `high`, and their Arabic spellings join the name list unless an earlier episode already fixed one. The cast list wins over the card. One request, 30 s at most, kept 24 h per subtitle and model; any failure means no card. A `low` guess is shown as unknown.
- **Gender from names.** The prompt no longer says that anyone outside the cast list has unknown gender: pronouns, titles, how others address someone, a clearly gendered first name (Kamilla) or a surname form (Akhmedova; -ova/-eva/-ina are women) settle it; unknown only when none does.
- **Hint languages** (`src/ai/oracle.ts`): Hebrew, then Polish, Russian, Ukrainian, Croatian, Serbian, Czech. Hebrew marks gender in almost every "you" and in the present tense; the Slavic languages in the past tense. Spanish and Portuguese (adjectives only, and pro-drop) are no longer asked for. Up to five files (two per language) are fetched; the first that lines up with the source and gives hints for at least a tenth of the personal lines is used; none that does, no hints. `ai_oracle_hints` logs the language used and the ones tried.

## v8 additions (2026-12-09, second round)

- **Speaker map.** The show card also returns `speakers` ("id:S>A;…", numbers into its people list); each cue then carries `who` ("Martha (f) → Aaron (m)"). The prompt treats it as a careful guess that the line's words, a hint or a voice outrank. The card may use up to 4096 output tokens and 60 s.
- **Voice** (self-hosted, `VOICE_GENDER=true`): `src/video-sync/voice-pitch.ts` decodes the whole audio to 8 kHz and finds the pitch every 20 ms; `src/ai/voice.ts` lines the subtitle up (±60 s, 25/23.976 fps) and calls single-speaker lines `low` (<150 Hz) or `high` (>180 Hz). The cue carries `voice`; the quality pass flags a high voice speaking as a man and a low one as a woman.
- **Conversation flips.** A line said within 1.5 s of the one before should keep its "g" (same speaker) or reverse it (the reply). Since 2026-12-09 these are only counted in the log (`ai_conversation_flips`): their repairs fixed none of five in Breaking Bad 1x01.
- **Two hint files.** Lines the first aligned hint file misses are filled from the next aligned file.
- **Card is background only**: the prompt forbids adding card words to a line (Haiku added descriptions after the card came in). **Titles**: "Miss/Mrs/Mr Name" must have آنسة/السيدة/السيد in the Arabic.

# Translation prompt v7

Version `subsyncer-dialogue-only-json-v7-src-gender` (`AI_PROMPT_VERSION` in `src/ai/provider.ts`). These changes follow a 2026-12-08 comparison of five models on one 660-line episode.

- **`src` on every row.** Each row repeats the first word of its cue's source text. A row whose `src` is not in its own cue but starts a cue up to three lines away is treated as another line's text under the wrong ID. Only those rows are asked for again, and the batch is split if they keep coming back wrong. A missing or translated `src` is not held against a row. Log event: `ai_misplaced_cues`.
- **Lines one place off with `src` right.** A model can copy each `src` correctly next to its ID while its text slides by one; GLM 5.3 Flash did this for about 110 lines of a Spanish source on 2026-12-09. After each batch, `shiftedRanges` in `src/ai/alignment.ts` compares translation lengths with source lengths over windows of 10 cues. A stretch that fits the neighbouring cue far better than its own is translated again on its own, and the new lines are kept only if they fit better. On ten real 600-line files it flagged only that stretch. Log event: `ai_shifted_lines`.
- **`g` on gendered Arabic rows.** The format is speaker `>` addressee, each `m`, `f`, `p` (two or more) or `?`. The Arabic quality pass (`genderProblems` in `src/ai/arabic-qa.ts`) checks `g` against the cast list when a listed name is called in the line ("Martha, …" or "…, Martha?") or labels the speaker ("MARTHA:"). It also checks `g` against the marked "you" endings ـكَ/ـتَ (man) and ـكِ/ـتِ (woman). A flagged line is translated again with the problem named, and the new answer is kept only if it has fewer problems.
- **Prompt rules.** Titles and forms of address are gender clues (Mr./Ms., sir, ma'am…). Once the lines show a person's gender, it stays the same through the batch. Acronyms are written in Arabic (CIA = المخابرات الأمريكية, MI6 = إم آي 6).
- **Quality pass.** It also flags letters of another alphabet inside an Arabic line (غريتا أبشتراイター) and acronyms copied in Latin letters.
- **Sound descriptions.** A cue that is only `[brackets]`, UPPER-CASE `(parentheses)`, ♪, or `MUSIC:`/`SFX:` lines is dropped from the file even when the model translated it (`soundOnlyCue`). Lower-case parentheses may be dialogue, so the model's `skip` decides those.

## v4

v4 translates dialogue only: a cue that holds nothing but SDH/accessibility notes comes back with empty text and the explicit marker `"skip":"sdh"`, and real dialogue must never be skipped. A batch that leaves out a cue without that marker is rejected, and only the missing cues are asked for again. The rest of v3 below still applies.

## v3

Use a professional film/TV subtitle translation prompt with natural, concise phrasing, tone and idiom preservation, and nearby dialogue to resolve Arabic gender, implied subjects and agreement without invented identities. Preserve existing formatting and normal line breaks, leave target-language dialogue unchanged, and do not add SDH labels or sound descriptions.

The response remains a JSON object with one nonempty translation per cue ID. The prompt and Gemini response schema no longer request generated glossary entries. Existing supplied glossary context remains reference-only; this release does not introduce a shared glossary or change SDH preprocessing.

AI_PROMPT_VERSION changes to subsyncer-context-json-v3, separating new generation cache keys and checkpoints from earlier prompt results. Existing downloadable artifacts remain available. Batch sizes, models, temperatures and quotas are unchanged.

Gemini and OpenRouter request/response tests verify the prompt, translation-only schema, escaped line breaks, exact timing and cue completeness without making paid API calls.

## Cost cuts (2026-12-09)

- **Slim card.** The card reads only the lines that tell about people: a name (a capitalised word inside a sentence), a pronoun, title or family word, a hint verb form or a voice. Hints reach it as what they settle (`[hint: addressee f]`), not as text. Sources in a script these patterns do not read are sent whole. Short answer asked for (evidence one id and four words, roles of five words, 6 relationships, 4 notes).
- **Card in parallel.** Batch 0 starts with the card request and does without it; the later batches wait for it. A job of one batch makes no card.
- **Short repair context.** Every repair sends five lines either side of each cue it asks for as `sourceContext`, not the whole batch.
- **Hint check by rule** (`src/ai/hint-gender.ts`). Forms that cannot mean anything else: Hebrew אתה (you, a man) and את + a word ending ת (you, a woman; not before ה); Polish -łeś/-łaś, -łem/-łam; Russian/Ukrainian ты/ти/я next to -л/-в or -ла; Croatian/Serbian si/sam next to -ao/-io/-eo/-uo/-ro or -la (not in Czech text, where si is "for oneself"); Czech jsi/jsem next to -l or -la. A hint that contradicts the model's "g", or its "you" ending when it gave no "g", sends the line to the quality repair.

## Show card is an install choice (2026-12-09)

The card is made only when the install turned on **Read the whole episode first** in the AI section of setup (`aiShowCard`, Arabic installs only, off by default). It is more accurate (mostly gender and "you" forms) but a job takes longer and costs about a third more on the install's own AI account. The server's built-in AI key never makes a card. Hints, the hint check and the other quality passes run either way.
