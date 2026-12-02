# Translation prompt v4

Current version: `subsyncer-dialogue-only-json-v4` (`AI_PROMPT_VERSION` in `src/ai/provider.ts`). v4 translates dialogue only: a cue that holds nothing but SDH/accessibility notes comes back with empty text and the explicit marker `"skip":"sdh"`, and real dialogue must never be skipped. A batch that leaves out a cue without that marker is rejected, and only the missing cues are asked for again. The rest of v3 below still applies.

## v3

Use a professional film/TV subtitle translation prompt with natural, concise phrasing, tone and idiom preservation, and nearby dialogue to resolve Arabic gender, implied subjects and agreement without invented identities. Preserve existing formatting and normal line breaks, leave target-language dialogue unchanged, and do not add SDH labels or sound descriptions.

The response remains a JSON object with one nonempty translation per cue ID. The prompt and Gemini response schema no longer request generated glossary entries. Existing supplied glossary context remains reference-only; this release does not introduce a shared glossary or change SDH preprocessing.

AI_PROMPT_VERSION changes to subsyncer-context-json-v3, separating new generation cache keys and checkpoints from earlier prompt results. Existing downloadable artifacts remain available. Batch sizes, models, temperatures and quotas are unchanged.

Gemini and OpenRouter request/response tests verify the prompt, translation-only schema, escaped line breaks, exact timing and cue completeness without making paid API calls.
