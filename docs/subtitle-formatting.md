# Subtitle formatting and timing ranking (1.7.17)

Arabic punctuation repair is always enabled and no longer appears as an optional setting. Older saved configurations inherit it. A reversed terminal comma such as `،الفائز بجائزة رائد العام لهذا الموسم` becomes `الفائز بجائزة رائد العام لهذا الموسم،`. RTL marks at both dialogue edges keep punctuation attached to the Arabic text. Paired brackets retain their logical order. ASS metadata, styling, cue numbering and timecodes remain intact. Installs that disable verification still receive text formatting through the download route.

Setup now has an optional custom result format with a live illustrative preview. Leave it blank to retain the default descriptions. Supported fields are `{rank}`, `{language}`, `{title}`, `{filename}`, `{source}`, `{quality}`, `{sync}`, and `{percent}`. Example:

```
{rank}. {filename} · {sync} · {percent}
```

For confirmed timing, `{percent}` shows measured cue timing agreement against a trusted video reference after correction. When timing is unconfirmed, ambiguous, a different cut, or cannot be safely corrected, it instead shows a percentage labeled `filename match` (`تطابق اسم الملف`). This display-only similarity compares the subtitle release name with the playing video filename using shared word counts (Dice overlap), ignoring case, punctuation, directory paths, media/subtitle extensions and common trailing subtitle language tags. Missing or extra release details lower the percentage. A 100% filename match does not establish sync, permit repairs or change ranking. With no usable filename on either side, the percentage remains unknown and empty percentage sections are omitted. Existing saved formats with a timing-match prefix are adjusted to name the filename fallback correctly. Setup previews show both types of percentage.

The Settings gear and landing Configure arrow use solid paths. The landing footer divider spans the viewport while footer text keeps its content alignment.

Validation: full TypeScript checks and all 605 tests pass; browser checks at desktop and phone sizes in English and Arabic cover format validation and preview, removed punctuation toggle, solid icons, footer geometry and horizontal overflow. Regression fixtures cover the screenshot's reversed comma, ASS formatting, ambiguous timing, ranking, fingerprint isolation and later-candidate discovery. The user's specific ranking example has not been replayed because its title and video filename were not supplied.

## Presets, previews and FAQ (1.7.18)

Setup offers six built-in formats: Default descriptions, Compact, Filename and timing, Title/quality/timing, Timing first, and Source/quality/timing, plus Custom. Selecting a preset updates the saved result format. Custom fields remain editable, with validation and draft restoration. The live preview uses the same formatter as addon results, respects the selected result-description language, and shows illustrative corrected and unconfirmed subtitles. Default preview rows match the actual default addon descriptions.

The landing Configure button now reuses Setup's gear SVG. Both the header and footer dividers span their content width: logo to header controls, and SubSyncer to the admin link. The FAQ has 22 questions in both languages, including timing ranking and percentages, formatter presets and fields, applying saved settings, mandatory punctuation, cleanup, video-reference requirements and troubleshooting, Gemini key failover, lazy/cached AI generation, episode uploads, subtitle requests, Activity and daily allowances.

Validation: 605 tests and TypeScript checks pass. Browser checks at 1440px and 390px in English and Arabic verify every preset, custom validation and reload restoration, both preview states, matching gear paths, divider bounds, all 22 FAQ entries, and absence of horizontal overflow or browser errors.

## Arabic formats and durable downloads (1.7.19)

Three Arabic presets join the six existing formats: language/timing, title/quality/timing, and timing first. Choosing one selects Arabic result descriptions. The preview uses an Arabic example title, Arabic quality names and localized timing/percent fields. Arabic title formats request Arabic title metadata when available; original filenames remain unchanged. The FAQ now has 23 entries per language, including expired-link recovery.

The reported Cloudflare error was reproduced: its original provider `/file` ticket was missing (404), and `/shift` converted this into 502. Provider tickets previously existed only in memory, so a server restart invalidated their URLs. Successful downloads now persist an encrypted token-to-cache-key mapping beside the subtitle cache on the data volume. Cached source text and mappings can be reused after restart without another provider download. Retention is bounded: source cache is limited to 256 MB/4,096 entries with a seven-day lifetime; ticket mappings expire after seven days and are pruned to 20,000 entries. Credentials and signed source URLs are not stored in ticket mappings.

For its own provider file tickets, `/shift` now calls the provider cache directly and uses the same cleanup/timestamp transformer as remote downloads. Missing or expired local tickets return HTTP 410 with instructions to refresh the player subtitle list; provider HTTP 429 remains a quota response. Links that lost their in-memory ticket before this release cannot be reconstructed and require a refreshed subtitle selection.

Validation: 609 tests and TypeScript checks pass. New regressions check reuse of the original ticket URL after restart without network calls, credential/file isolation, seven-day expiry, shifted playback after restart, clear expired-link responses and Arabic format rendering. Browser checks cover all Arabic presets, automatic result-language selection, Arabic preview fields, reload restoration, untouched filenames, desktop/phone layouts in both interface languages, and grey mode.

Live verification: the supplied obsolete shift URL now returns HTTP 410 with the same explicit refresh instruction from the backend, tunnel gateway and public Cloudflare URL. Both deployed 1.7.19 services are healthy; the mounted subtitle cache and encrypted ticket store are writable.

## Format choices follow Setup language (1.7.20)

English Setup shows the English format presets; Arabic Setup shows their Arabic equivalents. Default and Custom remain available in both languages. Arabic filename and source presets complete the matching choices. Switching Setup language maps a selected preset to its equivalent, updates result-description language for that preset, and invalidates prior validation if settings changed. Custom text is preserved. The enhanced dropdown includes option visibility in its refresh signature so changing language refreshes an already-used menu immediately.

Validation: TypeScript checks and 16 focused regression tests pass. Browser checks at desktop and phone widths verify only the matching language choices are visible, equivalent selection/preview switching, custom text preservation and reload restoration, and no horizontal overflow or browser errors.

## 1.7.22

Unknown timing percentages display `?%`. Website Sync compares uploaded or selected subtitles with embedded video cue timings; it does not transcribe audio. Real indexed cue durations now feed the existing interval alignment checks in both website and addon sync. Near-complete, consistent duration matches can resolve competing onset hypotheses; inferred durations remain onset-only, and conflicting cuts are still rejected. The SubtitleCat Crow Girl S01E01 regression covers 680 cues matching the embedded track with an approximately -5.44-second correction. Shared reference and corrected-output cache keys were advanced to refresh older results. The website no longer displays manual adjustment or two-point drift controls.
