import { readFileSync } from 'node:fs';

let icon: string | undefined;
/** Keep the existing public SVG URLs working for Stremio and saved installs. */
export function logoMarkSvg(): string {
  icon ??= readFileSync(new URL('../assets/branding/subsyncer-icon.png', import.meta.url)).toString('base64');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1254 1254" role="img" aria-label="SubSyncer"><title>SubSyncer</title><image width="1254" height="1254" href="data:image/png;base64,${icon}"/></svg>`;
}
