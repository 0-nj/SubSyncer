/** Sources included in every personal install, including previously saved installs. */
export const INCLUDED_OPENSUBTITLES = 'https://opensubtitles-v3.strem.io';
export function withIncludedAddons(bases: string[]): string[] {
 return [...new Set([INCLUDED_OPENSUBTITLES, ...bases.map(s => s.trim().replace(/\/manifest\.json$/, '').replace(/\/+$/, ''))])];
}
