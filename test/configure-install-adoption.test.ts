import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { configurePage } from '../src/configure.js';
import { loadConfig } from '../src/config.js';

// A token that only came from a /u/<token>/ link must never become this browser's install by itself.
const page = configurePage(loadConfig({ PUBLIC_MODE: 'true' }));
const uiJs = readFileSync(new URL('../assets/ui/ui.js', import.meta.url), 'utf8');
const cut = (a: string, b: string) => { const s = page.indexOf(a); const e = page.indexOf(b, s); if (s < 0 || e < 0) throw Error('missing ' + a); return page.slice(s, e); };
const tokenCode = cut("const draftPrefix='subsyncer:settings:v1:'", 'const snapshot=c=>');
const lineOf = (p: string) => { const s = page.indexOf(p); if (s < 0) throw Error('missing ' + p); return page.slice(s, page.indexOf('\n', s)); };
const draftCode = lineOf('function readDraft(){') + '\n' + lineOf('function remember(){');
const initLine = lineOf('if(draft){restoring=true;restoreConfig(draft.config)');
const A = 'A'.repeat(32), V = 'V'.repeat(32);

function visit(storage: Record<string, string>, pathname: string, after = '') {
  const ls = { getItem: (k: string) => (k in storage ? storage[k] : null), setItem: (k: string, v: string) => { storage[k] = String(v); }, removeItem: (k: string) => { delete storage[k]; } };
  const el = () => null;
  const ctx: any = { localStorage: ls, location: { pathname }, navigator: { language: 'en' }, matchMedia: () => ({ matches: false }), addEventListener() {}, dispatchEvent() {}, CustomEvent: class {},
    document: { documentElement: { classList: { add() {} }, dataset: {}, style: { setProperty() {} } }, getElementById: el, querySelectorAll: () => [], addEventListener() {}, querySelector: el } };
  ctx.window = ctx;
  runInNewContext(uiJs, ctx);
  const stubs = "let locale='en';const collect=()=>({}),withoutCredentials=c=>c,snapshotAIModels=()=>({}),restoreConfig=()=>{},restoreAIModels=()=>{};\n";
  runInNewContext(tokenCode + '\n' + stubs + draftCode + '\nconst draft=readDraft();\n' + initLine + '\nupdateNavigation(installToken);\nif(validToken(installToken))remember();\n' + after + '\nglobalThis.__t=installToken;globalThis.__own=ownInstall(installToken);', ctx);
  return { token: ctx.__t as string, own: ctx.__own as boolean };
}
const defaultDraftToken = (s: Record<string, string>) => s['subsyncer:settings:v1:draft'] ? JSON.parse(s['subsyncer:settings:v1:draft']).installToken : undefined;

describe('setup page install adoption', () => {
  it('a fresh browser opening someone else\'s /u/<token>/configure does not keep that install', () => {
    const s: Record<string, string> = {};
    const first = visit(s, '/u/' + A + '/configure');
    expect(first.token).toBe(A);
    expect(first.own).toBe(false);
    expect(s['subsyncer:installation']).toBeUndefined();
    expect(defaultDraftToken(s)).not.toBe(A);
    expect(visit(s, '/configure').token).toBe('');
  });
  it('a remembered install stays remembered', () => {
    const s: Record<string, string> = { 'subsyncer:installation': V };
    visit(s, '/u/' + A + '/configure');
    expect(s['subsyncer:installation']).toBe(V);
    expect(visit(s, '/configure').token).toBe(V);
  });
  it('saving (or "Use this install on this browser") makes it this browser\'s install', () => {
    const s: Record<string, string> = {};
    visit(s, '/u/' + A + '/configure', 'updateNavigation(installToken,true);remember();');
    expect(s['subsyncer:installation']).toBe(A);
    expect(defaultDraftToken(s)).toBe(A);
    expect(visit(s, '/configure')).toEqual({ token: A, own: true });
  });
  it('the page offers the explicit choice in English and Arabic', () => {
    expect(page).toContain('id="adopt-install-button"');
    expect(page).toContain('Use this install on this browser');
    expect(page).toContain("adoptInstall:'استخدم هذا التثبيت في هذا المتصفح'");
    expect(page).toContain("$('adopt-install-button').onclick=()=>{if(!validToken(installToken))return;updateNavigation(installToken,true);remember();");
  });
});
