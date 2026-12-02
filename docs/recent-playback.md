# Recent titles and cold playback timing

Personal Browse shows one Recently played shelf with movies and series together.
SubSyncer records the latest subtitle playback request for each IMDb title,
including the exact series episode, in encrypted installation-scoped history.
Only a filename basename and media identity persist; signed URLs and provider
keys are excluded. The history retains up to 30 titles and displays records
from the last 30 days. Cards open the selected season/episode automatically.

Recent TorBox account additions fill out the same shelf. These are labelled
Added to TorBox: the account list does not prove which episode was watched.
For a season pack the first available episode is used until addon playback
supplies the actual episode. Addon history wins deduplication against a pack.
Titles are sorted by the time of playback or account addition. Public Browse
has no personal history section, and the recent endpoint requires an install.

On a first subtitle request, a client may send filename and size without a
moviehash. SubSyncer now finds an exact filename/size match through the saved
TorBox or stream-addon connection, computes the real hash using bounded head
and tail reads, and obtains embedded timing before building the response.
Independent source searches run concurrently. The timing wait is bounded to
20 seconds; unavailable timing leaves verified ordinary subtitles usable and
shortens response caching for retry. Shared hash-verified references continue
to work for viewers without their own video connection. Diagnostic request
logs include timing status and whether the video hash was inferred.

Live cold check: Deadloch S01E01, no incoming moviehash, obtained a reference
with 1,161 embedded cues in about four seconds. This does not promise every
provider or video will be ready within a player's timeout. An OpenSubtitles
406 download-quota error was also observed; the operator testing bypass does
not bypass that provider's quota.

The shelf inherits the existing WIKI font, monochrome starfield, compact
poster/story layout, and bilingual controls. Desktop 1440px and mobile 375px
English/Arabic browser checks cover mixed cards, exact episode selection,
Back navigation and overflow. Manual screenshot review found no material
issues within the new shelf; unavailable design-context tooling was replaced
by reading the incumbent PRODUCT.md and DESIGN.md.
