# Private admin dashboard

The bottom-right profile link opens /admin/login. Admin login is separate from
installation tokens and the normal site login. The dashboard is absent from
public navigation and manifests. All admin data and action endpoints require
an authenticated admin session; mutations also require a session CSRF token
and a same-origin request. Cookies are HttpOnly, SameSite=Strict and Secure
on HTTPS, expire after eight hours, and logout revokes the persisted session.
Login attempts are rate-limited.

Provision auth.json in the private admin state directory with username,
passwordHash (16-byte hex salt plus colon plus a 64-byte scrypt hash), and a
random 32-byte hex sessionSecret. The directory defaults beside CONFIG_DIR.
Neither plaintext passwords nor production auth files belong in Git.

Overview counts registered installations, recent activity, all cached AI and
synced subtitle versions, open reports, current jobs and cache storage. Users
have deterministic display UUIDs; private installation links are not exposed.
Admin can enable/disable an installation without deleting its credentials.
Reports can be resolved, dismissed or reopened. Translation jobs can be retried
or cancelled. Cached AI subtitles and shared/website sync results can be removed.
Deleting a shared sync also removes matching website result copies while
preserving attempt history. Cache mutations invalidate discovery revisions.

Admin responses explicitly select metadata fields. Provider credentials,
source subtitle text, signed stream/source URLs, authentication secrets and
private install tokens are excluded. Known saved credentials and URLs are also
redacted from reports, activity text and diagnostic fields. Telemetry records
safe request results and provider failure codes, with a bounded persistent log.

Settings persist atomically and apply to quota enforcement without redeploying:
AI daily limit, sync daily limit, local provider download cap, queue size,
activity entry count, provider-search deadline and verification timeout.
Approved testing exemptions can be switched off. Provider quotas remain
independent. The regular website's counters and sync/queue hints use these limits.

Blue Film was identified by IMDb tt34915693 (TMDB 1398655). Its one completed AI
artifact was removed from the live cache; there were no matching shared-sync
artifacts. Deletion does not remove a TorBox torrent or forbid a later new
translation of the same movie.

Validation covers authentication, CSRF, logout revocation, persisted changed
quotas, installation disabling/re-enabling and response redaction, plus desktop
and mobile interactions for login, report resolution and settings. Manual UI
review preserves the incumbent monochrome WIKI-font design; no design-system
changes were made.

Dashboard labels distinguish cached unique synced subtitle versions from completed sync attempts (including repeats). No action is available for completed jobs; these rows show “- None”. The login form is centered and the header has no Admin label. Recent addon history records valid subtitle requests even without video hash, filename or size, so it works without a TorBox account. An addon subtitle request does not prove the title was watched.
