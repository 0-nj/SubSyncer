/** Automatic subtitle processing shared by setup and personal installs. */
export const SUBTITLE_DEFAULTS = Object.freeze({
  verify: true,
  autoShift: true,
  // SDH is kept unless the install filters hearing-impaired subtitles (owner 2026-12-02).
  removeHearingImpaired: false,
  removeCredits: true,
  relabel: true,
  dropMismatches: true,
  fixOverlaps: false,
});
