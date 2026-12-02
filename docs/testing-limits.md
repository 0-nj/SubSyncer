# Temporary testing limit bypass

Set `TEST_LIMIT_BYPASS_INSTALL_HASHES` to comma-separated SHA-256 hashes of
operator-approved private installation tokens. It defaults to an empty list.
The token itself is never committed or stored in this setting.

Approved installs bypass app AI/sync daily quotas, the local paid-subtitle
100-download cap (including its previously recorded local cooldown), and app
queue admission checks. Client queue estimates still show the existing quota
messages but do not block starting approved test jobs. Usage reservations,
activity history and retention, counters, quota text, and default enforcement
code remain in place. Provider-side quotas, file validation, timeouts and worker
capacity continue to apply.

Remove the hash from the environment and recreate the app container to restore
normal enforcement. Usage gathered during testing persists; counters are not
reset. Other installs remain subject to their normal app quotas.
