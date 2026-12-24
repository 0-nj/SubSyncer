/**
 * "OpenAI-compatible" AI provider: the install gives a link (base URL ending in /v1 or similar), a key and a model, and
 * SubSyncer speaks the common chat/completions format to it (OpenAI, DeepSeek, Groq, Mistral, xAI, Together, OpenRouter,
 * Gemini's OpenAI endpoint, …). Every request goes through publicFetch: the link must resolve to a public address, the
 * connection is pinned to the checked address and redirects are refused, so a link cannot reach this server's network.
 */
import { isFetchableUrl } from './net.js';
import { remoteFetch } from './public-fetch.js';
import { homeServer } from './runtime-settings.js';

/**
 * Home servers only (admin Self-host tab "Home server" / HOME_SERVER=true): the link may be the owner's own AI on the
 * local network (Ollama, LM Studio: http://192.168.1.5:11434/v1), and the key is optional. On a public server those
 * addresses are this server's own network, so they stay blocked there and a key is required.
 */
export const localAIAllowed = (): boolean => homeServer();
/** How requests to the link are sent: DNS-pinned public fetch, or plain fetch to the home network on a home server. */
export const compatibleFetch = (): typeof fetch => localAIAllowed() ? fetch : remoteFetch;

export const COMPATIBLE_PROVIDER = 'compatible';
export const COMPATIBLE_NAME = 'OpenAI-compatible';

/** The base URL as saved: https, public host, no credentials/query/hash, no trailing slash or pasted endpoint path. */
export function normalizeCompatibleBaseUrl(raw: unknown, allowLocal = localAIAllowed()): string {
  if (typeof raw !== 'string') throw Error('Enter the AI service link');
  let value = raw.trim();
  if (!value) throw Error('Enter the AI service link');
  if (value.length > 300 || /[\s\x00-\x1f\x7f]/.test(value)) throw Error('Enter a valid AI service link');
  let u: URL;
  try { u = new URL(value); } catch { throw Error('Enter a valid AI service link'); }
  if (u.protocol !== 'https:' && !(allowLocal && u.protocol === 'http:')) throw Error(allowLocal ? 'The AI service link must start with http:// or https://' : 'The AI service link must start with https://');
  if (u.search || u.hash || u.username || u.password) throw Error('Enter the AI service link without ?query, #hash or a login');
  // People paste the full endpoint: keep the base the endpoints hang off.
  const path = u.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|completions|models|responses)$/i, '');
  value = u.origin + path;
  // Cloud metadata addresses are never an AI service, not even at home.
  if (/^(?:169\.254\.|\[fe80:)/i.test(u.hostname)) throw Error('This AI service link is not allowed (private or local address)');
  if (!allowLocal && !isFetchableUrl(value)) throw Error('This AI service link is not allowed (private or local address). Local AI works only when SubSyncer runs at home.');
  return value;
}

/** Safe to show and to put in logs: the host only. */
export const compatibleHost = (baseUrl: string | undefined): string => { try { return new URL(baseUrl ?? '').host; } catch { return ''; } };

/** OpenAI's own reasoning models (GPT-5 and GPT-6 families, o-series) refuse temperature and max_tokens. */
export function openAIReasoningModel(baseUrl: string | undefined, model: string): boolean {
  return /(^|\.)openai\.com$/i.test(compatibleHost(baseUrl).replace(/:\d+$/, '')) && /^(?:gpt-[56]|o\d)/i.test(model);
}

export type CompatibleFix = 'response_format' | 'temperature' | 'max_completion_tokens' | 'thinking';
/** Which request field a 400/422 answer refused, so the request can be sent once more without it. */
export function compatibleParamFix(body: string): CompatibleFix | undefined {
  let message = body;
  try { const error = JSON.parse(body)?.error; message = typeof error === 'string' ? error : String(error?.message ?? '') + ' ' + String(error?.param ?? ''); } catch {}
  if (/max_tokens/i.test(message) && /max_completion_tokens|unsupported|not supported/i.test(message)) return 'max_completion_tokens';
  if (/temperature/i.test(message)) return 'temperature';
  if (/response_format|json_object|json mode|json_schema/i.test(message)) return 'response_format';
  if (/reasoning|thinking/i.test(message)) return 'thinking';
  return undefined;
}

export interface CompatibleModel { id: string; name: string; free: boolean }
/** GET {base}/models: OpenAI shape ({data:[{id}]}) and the common {models:[…]} variant. */
export async function listCompatibleModels(baseUrl: string, apiKey: string, fetcher: typeof fetch = compatibleFetch()): Promise<CompatibleModel[]> {
  const response = await fetcher(baseUrl + '/models', { headers: { Accept: 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) }, signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Object.assign(Error('Model list unavailable'), { status: response.status }); }
  const text = await response.text();
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw Error('Model list too large');
  const raw = JSON.parse(text);
  const list: unknown[] = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.models) ? raw.models : Array.isArray(raw) ? raw : [];
  const models = new Map<string, CompatibleModel>();
  for (const m of list) {
    const id = typeof m === 'string' ? m : typeof (m as any)?.id === 'string' ? (m as any).id : typeof (m as any)?.name === 'string' ? (m as any).name : '';
    const clean = id.replace(/^models\//, '');
    if (!clean || clean.length > 160 || !/^[\w./:-]+$/.test(clean)) continue;
    const name = typeof (m as any)?.display_name === 'string' ? (m as any).display_name : typeof (m as any)?.displayName === 'string' ? (m as any).displayName : clean;
    models.set(clean, { id: clean, name: String(name).slice(0, 200), free: false });
    if (models.size >= 2000) break;
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
}
