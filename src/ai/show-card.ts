/**
 * Pass 0, the show card (2026-12-09): before an Arabic job translates, the user's own model reads the whole episode
 * once and lists who is who: each person's gender with how sure and the evidence, relationships, and notes. Batches
 * see 175 lines at a time and so miss that "Kamilla" is the fiancée named fifty lines earlier; the card gives every
 * batch that knowledge. The TMDB cast list wins over it, and only "high" genders join the cast list the quality pass
 * checks against. One request, best effort: no card on any failure, and the job goes on without it.
 */
import { createHash } from 'node:crypto';
import { geminiModelChain } from '../ai-models.js';
import { compatibleFetch } from '../ai-compatible.js';
import { geminiThinkingConfig, markReasoningRequired, needsReasoning, openRouterRequiredReasoning, outputText } from './provider.js';
import type { AIConfig } from './types.js';
import type { AICue } from './subtitles.js';

export type CardPerson = { name: string; arabic?: string; gender: 'm' | 'f' | '?'; sure: 'high' | 'medium' | 'low'; evidence?: string; role?: string };
/** speakers: cue id → [speaker, addressee] as 1-based indexes into characters; 0 someone else, -1 a group, -2 not settled. */
export type ShowCard = { characters: CardPerson[]; relationships: string[]; notes: string[]; speakers?: Map<number, [number, number]> };

export const SHOW_CARD_TIMEOUT_MS = 60_000;
const CARD_TOKENS = 8192;
const MAX_DIALOGUE_CHARACTERS = 60_000, MAX_PEOPLE = 30, CARD_TEXT = 1500;
const CACHE_MS = 24 * 3600_000; // a failure only 10 minutes
const cache = new Map<string, { card: ShowCard | null; at: number }>();

const PROMPT = `You prepare a show card for a translator who will turn this episode's subtitles into Arabic a few hundred lines at a time. Read the whole dialogue first (one line per cue: "id: text", sometimes with [hint: …], the same moment in a Hebrew or Slavic subtitle whose verbs show gender, and [voice: low/high], the pitch of the voice heard: low is almost always a man, high a woman or a child).
List the people who speak or are spoken about, at most ${MAX_PEOPLE}, most important first. For each give:
- "name": as written in the dialogue (full name if it appears);
- "arabic": the usual Arabic spelling of that name;
- "gender": "m", "f" or "?";
- "sure": "high" when the lines settle it (he/she, his/her, Mr./Mrs./Miss, sir/ma'am, husband/wife, a hint verb form), "medium" when only the name suggests it (a clearly gendered first name such as Kamilla or John, a surname form such as Akhmedova or Ivanova: -ova/-eva/-ina are women), "low" otherwise;
- "evidence": cue ids and the words that show it, short;
- "role": who they are to the others (fiancée of Mikhail, police detective, mother of Tom), short.
The cast list in the input, when present, is right about gender; copy it, never contradict it.
Also give "relationships" (at most 10 short lines: "Mikhail and Kamilla are engaged") and "notes" (at most 8 short lines that help with gender and address: who talks to whom in long scenes, a group of only women, a character who is addressed formally).
Then "speakers": who speaks each line and to whom, as one string "id:S>A;id:S>A;…", where S and A are the 1-based numbers of people in your characters list, 0 for someone not in the list, g for a group and ? for a side the dialogue does not settle. Give a line only when the dialogue itself settles who speaks or who is addressed: the line calls someone by name or title, the speaker is named or labelled, the line answers a question put to a named person, or a hint marks the gender. Never fill in a line from turn-taking alone or from who is likely in the scene: a wrong entry does more harm than a missing one (2026-12-09: guessed turns made a woman speak as a man). Leave out narration, signs, songs and every line you cannot settle.
Never guess beyond the dialogue. Return only JSON: {"characters":[…],"relationships":[…],"notes":[…],"speakers":"…"}.`;

/** Dialogue for the card: every cue as "id: text", evenly thinned when the episode is very long. */
export function cardDialogue(cues: AICue[], hints?: Map<number, string>, voices?: Map<number, 'low' | 'high'>): string {
  const lines = cues.map(cue => `${cue.id}: ${cue.text.replace(/\s*\n\s*/g, ' / ')}${hints?.has(cue.id) ? ` [hint: ${hints.get(cue.id)!.slice(0, 120)}]` : ''}${voices?.has(cue.id) ? ` [voice: ${voices.get(cue.id)}]` : ''}`);
  let total = lines.reduce((sum, line) => sum + line.length + 1, 0);
  if (total <= MAX_DIALOGUE_CHARACTERS) return lines.join('\n');
  const keep = Math.max(1, Math.floor(lines.length * MAX_DIALOGUE_CHARACTERS / total));
  const out: string[] = [];
  for (let i = 0; i < keep; i++) out.push(lines[Math.floor(i * lines.length / keep)]!);
  return out.join('\n');
}

const text = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
/** The model's answer, checked field by field; undefined when it is not a card. */
export function parseShowCard(raw: string): ShowCard | undefined {
  let data: any;
  try { data = JSON.parse(raw.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')); } catch { return undefined; }
  if (!data || !Array.isArray(data.characters)) return undefined;
  const characters: CardPerson[] = [];
  for (const row of data.characters.slice(0, MAX_PEOPLE)) {
    const name = text(row?.name, 60);
    if (!name || !/\p{L}/u.test(name)) continue;
    const gender = row?.gender === 'm' || row?.gender === 'f' ? row.gender : '?';
    const sure = row?.sure === 'high' || row?.sure === 'medium' ? row.sure : 'low';
    const arabic = text(row?.arabic, 60);
    characters.push({ name, gender, sure, ...(arabic && /[؀-ۿ]/.test(arabic) ? { arabic } : {}), ...(text(row?.evidence, 120) ? { evidence: text(row.evidence, 120) } : {}), ...(text(row?.role, 80) ? { role: text(row.role, 80) } : {}) });
  }
  const list = (value: unknown, n: number) => Array.isArray(value) ? value.map(v => text(v, 160)).filter(Boolean).slice(0, n) : [];
  const speakers = new Map<number, [number, number]>();
  const who = (value: string) => value === 'g' || value === 'G' ? -1 : value === '?' ? -2 : Number(value);
  if (typeof data.speakers === 'string') for (const m of data.speakers.slice(0, 40_000).matchAll(/(\d{1,5})\s*:\s*(\d{1,2}|g|\?)\s*>\s*(\d{1,2}|g|\?)/gi)) {
    const id = Number(m[1]), s = who(m[2]!), a = who(m[3]!);
    if (s <= characters.length && a <= characters.length && !(s === a && s > 0)) speakers.set(id, [s, a]);
  }
  return { characters, relationships: list(data.relationships, 10), notes: list(data.notes, 8), ...(speakers.size ? { speakers } : {}) };
}

/** The speaker map as each cue's "who": "Martha (f) → Aaron (m)"; a person of unknown gender has no letter. */
export function cardSpeakers(card: ShowCard, ids: Set<number>): Map<number, string> {
  const out = new Map<number, string>();
  const name = (n: number) => n === -2 ? 'unknown' : n === -1 ? 'a group' : n === 0 ? 'someone else' : (p => `${p.name}${p.gender !== '?' && p.sure !== 'low' ? ` (${p.gender})` : ''}`)(card.characters[n - 1]!);
  for (const [id, [s, a]] of card.speakers ?? []) if (ids.has(id) && (s > 0 || a > 0)) out.set(id, `${name(s)} → ${name(a)}`);
  return out;
}

/** The card as the translation prompt's context.show: one line per person, then relationships and notes. */
export function cardText(card: ShowCard): string {
  // a "low" guess is no evidence: shown as unknown rather than passed on as a gender
  const people = card.characters.map(p => { const known = p.gender !== '?' && p.sure !== 'low'; return `${p.name}${p.arabic ? ` (${p.arabic})` : ''}: ${known ? `${p.gender === 'f' ? 'woman' : 'man'}, ${p.sure}` : 'gender unknown'}${p.role ? `; ${p.role}` : ''}`; });
  const all = [...people, ...card.relationships, ...card.notes];
  const out: string[] = [];
  let length = 0;
  for (const line of all) { if (length + line.length + 1 > CARD_TEXT) break; out.push(line); length += line.length + 1; }
  return out.join('\n');
}

const keyWord = (name: string) => name.toLowerCase().split(/\s+/)[0]!;
/** TMDB cast first; card people whose gender the lines settle ("high") added when the cast list does not name them. */
export function mergeCharacters(cast: string | undefined, card: ShowCard): string | undefined {
  const parts = cast ? cast.split(', ').filter(Boolean) : [];
  const known = new Set(parts.map(p => p.replace(/\s*\([mf]\)$/, '')).flatMap(n => [n.toLowerCase(), keyWord(n)]));
  for (const p of card.characters) {
    if (p.gender === '?' || p.sure !== 'high' || known.has(p.name.toLowerCase()) || known.has(keyWord(p.name))) continue;
    const entry = `${p.name} (${p.gender})`;
    if ([...parts, entry].join(', ').length > 800) break;
    parts.push(entry); known.add(p.name.toLowerCase()); known.add(keyWord(p.name));
  }
  return parts.length ? parts.join(', ') : undefined;
}

/** Card spellings word by word ("Kamilla Akhmedova" → كاميلا أحمدوفا) for names earlier episodes have not fixed. */
export function mergeNames(names: Record<string, string> | undefined, card: ShowCard): Record<string, string> {
  const out = { ...(names ?? {}) };
  for (const p of card.characters) {
    if (!p.arabic) continue;
    const latin = p.name.split(/\s+/), arabic = p.arabic.split(/\s+/);
    if (latin.length !== arabic.length) continue;
    latin.forEach((word, i) => { if (/^\p{Lu}[\p{L}']{2,}$/u.test(word) && /^[؀-ۿ]+$/.test(arabic[i]!) && !(word in out)) out[word] = arabic[i]!; });
  }
  return out;
}

/** One request with the user's model and key; undefined on any failure or timeout. Kept 24 h per subtitle and model. */
export async function showCard(cues: AICue[], config: AIConfig, input: { title?: string; characters?: string; hints?: Map<number, string>; voices?: Map<number, 'low' | 'high'> }, options: { fetch?: typeof fetch; deadlineAt?: number } = {}): Promise<ShowCard | undefined> {
  const dialogue = cardDialogue(cues, input.hints, input.voices);
  const key = createHash('sha256').update(JSON.stringify([config.provider, config.baseUrl ?? '', config.model, input.title ?? '', input.characters ?? '', dialogue])).digest('hex');
  const now = Date.now(), kept = cache.get(key);
  if (kept && now - kept.at < (kept.card ? CACHE_MS : 10 * 60_000)) return kept.card ?? undefined;
  const user = JSON.stringify({ title: input.title, cast: input.characters, dialogue });
  const gemini = config.provider === 'gemini', compatible = config.provider === 'compatible';
  const model = gemini ? geminiModelChain(config.model)[0]! : config.model;
  const url = gemini ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent` : compatible ? config.baseUrl + '/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
  const headers: Record<string, string> = gemini ? { 'Content-Type': 'application/json', 'x-goog-api-key': (config.apiKeys ?? [config.apiKey])[0] ?? config.apiKey } : { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}), ...(compatible ? {} : { 'X-Title': 'SubSyncer' }) };
  const thinking = geminiThinkingConfig(model);
  const chat = { model, temperature: 0.1, max_tokens: CARD_TOKENS, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: user }] };
  // A model that refuses to switch reasoning off (as the translation learns, provider.ts) is asked with it on.
  const bodyFor = (reasoning: boolean) => gemini ? { systemInstruction: { parts: [{ text: PROMPT }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0.1, maxOutputTokens: CARD_TOKENS, responseMimeType: 'application/json', ...(thinking && !reasoning ? { thinkingConfig: thinking } : {}) } }
    : compatible ? chat : reasoning ? openRouterRequiredReasoning(chat) : { ...chat, reasoning: { enabled: false } };
  let reasoning = !compatible && needsReasoning(config.provider, model);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(SHOW_CARD_TIMEOUT_MS, (options.deadlineAt ?? Infinity) - now)));
  const started = Date.now();
  let card: ShowCard | undefined;
  // one more try for an answer that is not a card (GPT-6 Luna Pro, once in four episodes, 2026-12-09) or a busy
  // provider, while at least half of the time is left; refused keys and bad requests are not asked again
  for (let attempt = 0; attempt < 2 && !card; attempt++) try {
    const fetcher = options.fetch ?? (compatible ? compatibleFetch() : fetch);
    let response = await fetcher(url, { method: 'POST', headers, body: JSON.stringify(bodyFor(reasoning)), signal: controller.signal, redirect: 'error' });
    if (response.status === 400 && !compatible && !reasoning) {
      const error = await response.text().catch(() => '');
      if (!/reasoning|thinking/i.test(error)) throw Object.assign(Error('status 400'), { final: true });
      reasoning = true; markReasoningRequired(config.provider, model);
      response = await fetcher(url, { method: 'POST', headers, body: JSON.stringify(bodyFor(true)), signal: controller.signal, redirect: 'error' });
    }
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw Object.assign(Error(`status ${response.status}`), { final: response.status < 500 && response.status !== 429 }); }
    const raw = await response.text();
    if (raw.length > 400_000) throw Error('too large');
    card = parseShowCard(outputText(JSON.parse(raw), config.provider));
    if (!card) throw Error('not a card');
  } catch (error) {
    const again = attempt === 0 && !(error as { final?: boolean }).final && !controller.signal.aborted && Date.now() - started < SHOW_CARD_TIMEOUT_MS / 2;
    console.log(JSON.stringify({ event: 'ai_show_card_failed', provider: config.provider, model, ms: Date.now() - started, retry: again, error: error instanceof Error ? error.message.slice(0, 120) : 'error' }));
    if (!again) break;
  }
  clearTimeout(timer);
  cache.set(key, { card: card ?? null, at: now });
  while (cache.size > 300) cache.delete(cache.keys().next().value!);
  if (card) console.log(JSON.stringify({ event: 'ai_show_card', provider: config.provider, model, ms: Date.now() - started, people: card.characters.length, speakers: card.speakers?.size ?? 0, sure: card.characters.filter(p => p.sure === 'high' && p.gender !== '?').length }));
  return card;
}
