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
import { hintGender, hintGenderTag } from './hint-gender.js';

export type CardPerson = { name: string; arabic?: string; gender: 'm' | 'f' | '?'; sure: 'high' | 'medium' | 'low'; evidence?: string; role?: string };
/** speakers: cue id → [speaker, addressee] as 1-based indexes into characters; 0 someone else, -1 a group, -2 not settled;
 *  a third number is the second of exactly two people addressed (Arabic then takes the dual). */
export type ShowCard = { characters: CardPerson[]; relationships: string[]; notes: string[]; speakers?: Map<number, [number, number, number?]> };

export const SHOW_CARD_TIMEOUT_MS = 60_000;
// a short answer: roles of a few words, little evidence, speakers only for settled lines (2026-12-09: 6k-token cards took 40 s)
const CARD_TOKENS = 4096;
const MAX_DIALOGUE_CHARACTERS = 60_000, MAX_PEOPLE = 30, CARD_TEXT = 1500;
const CACHE_MS = 24 * 3600_000; // a failure only 10 minutes
const cache = new Map<string, { card: ShowCard | null; at: number }>();

const PROMPT = `You prepare a show card for a translator who will turn this episode's subtitles into Arabic a few hundred lines at a time. Read the dialogue first: the lines of the episode that name or describe people, one per cue ("id: text"; ids are not consecutive), sometimes with [hint: speaker f, addressee m], what the verb forms of a Hebrew or Slavic subtitle of the same moment show, and [voice: low/high], the pitch of the voice heard: low is almost always a man, high a woman or a child.
List the people who speak or are spoken about, at most ${MAX_PEOPLE}, most important first. For each give:
- "name": as written in the dialogue (full name if it appears);
- "arabic": the usual Arabic spelling of that name;
- "gender": "m", "f" or "?";
- "sure": "high" when the lines settle it (he/she, his/her, Mr./Mrs./Miss, sir/ma'am, husband/wife, a hint verb form), "medium" when only the name suggests it (a clearly gendered first name such as Kamilla or John, a surname form such as Akhmedova or Ivanova: -ova/-eva/-ina are women), "low" otherwise;
- "evidence": one cue id and at most four words that show it;
- "role": who they are to the others in at most five words (fiancée of Mikhail, police detective, mother of Tom).
The cast list in the input, when present, is right about gender; copy it, never contradict it.
Also give "relationships" (at most 6 short lines: "Mikhail and Kamilla are engaged") and "notes" (at most 4 short lines that help with gender and address: who talks to whom in long scenes, a group of only women, a character who is addressed formally).
Then "speakers": who speaks each line and to whom, as one string "id:S>A;id:S>A;…", where S and A are the 1-based numbers of people in your characters list, 0 for someone not in the list, g for a group and ? for a side the dialogue does not settle. When exactly two people are addressed together, A is both numbers joined by + ("41:4>1+2": Arabic has its own form for two). Give a line only when the dialogue itself settles who speaks or who is addressed: the line calls someone by name or title, the speaker is named or labelled, the line answers a question put to a named person, or a hint marks the gender. Never fill in a line from turn-taking alone or from who is likely in the scene: a wrong entry does more harm than a missing one (2026-12-09: guessed turns made a woman speak as a man). Leave out narration, signs, songs and every line you cannot settle.
Keep the whole answer short. Never guess beyond the dialogue. Return only JSON: {"characters":[…],"relationships":[…],"notes":[…],"speakers":"…"}.`;

/** Words that show a person: pronouns, titles, family and address words (English sources; see personLine). */
const PEOPLE = /\b(?:he|she|him|her|his|hers|himself|herself|mr|mrs|miss|ms|sir|ma'am|madam|lady|gentleman|man|woman|boy|girl|guy|gal|husband|wife|son|daughter|brother|sister|mother|father|mom|mum|dad|uncle|aunt|grandma|grandpa|baby|fianc[ée]e?|boyfriend|girlfriend|bro|dude|buddy|honey|sweetheart|darling|king|queen|prince|princess|lord|officer|detective|doctor|dr)\b/i;
/** A capitalised word that does not start a sentence: usually a name ("Walter, Junior...", "see you, Hank"). */
const NAME = /(?<![.!?…]\s*|^\s*(?:[-–]\s*)?|\n\s*(?:[-–]\s*)?)\b\p{Lu}\p{Ll}{2,}/u;
/** A line the card needs: it names or describes a person; any line of a source whose script these patterns do not read. */
function personLine(text: string): boolean { return PEOPLE.test(text) || NAME.test(text); }

/**
 * Dialogue for the card: "id: text" for the lines that tell about people (a name, a pronoun, a title, a hint verb form
 * or a voice), not the whole episode (2026-12-09: 30k input tokens a card, 140 of 675 lines kept in Breaking Bad).
 * Hints come as what they settle ("[hint: addressee f]"), not as text. Evenly thinned when still very long.
 */
export function cardDialogue(cues: AICue[], hints?: Map<number, string>, voices?: Map<number, 'low' | 'high'>): string {
  const latin = cues.filter(cue => /[A-Za-z]/.test(cue.text)).length >= cues.length / 2;
  const lines: string[] = [];
  for (const cue of cues) {
    const found = hintGenderTag(hintGender(hints?.get(cue.id))), voice = voices?.get(cue.id);
    if (latin && !found && !voice && !personLine(cue.text)) continue;
    lines.push(`${cue.id}: ${cue.text.replace(/\s*\n\s*/g, ' / ')}${found ? ` [hint: ${found}]` : ''}${voice ? ` [voice: ${voice}]` : ''}`);
  }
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
  const speakers = new Map<number, [number, number, number?]>();
  const who = (value: string) => value === 'g' || value === 'G' ? -1 : value === '?' ? -2 : Number(value);
  if (typeof data.speakers === 'string') for (const m of data.speakers.slice(0, 40_000).matchAll(/(\d{1,5})\s*:\s*(\d{1,2}|g|\?)\s*>\s*(\d{1,2}|g|\?)(?:\s*\+\s*(\d{1,2}))?(?!\s*\+)/gi)) {
    const id = Number(m[1]), s = who(m[2]!), a = who(m[3]!);
    const b = m[4] === undefined ? undefined : Number(m[4]);
    if (b !== undefined && (a < 1 || b < 1 || b > characters.length || b === a || b === s)) continue;
    if (s <= characters.length && a <= characters.length && !(s === a && s > 0)) speakers.set(id, b === undefined ? [s, a] : [s, a, b]);
  }
  return { characters, relationships: list(data.relationships, 10), notes: list(data.notes, 8), ...(speakers.size ? { speakers } : {}) };
}

/** The speaker map as each cue's "who": "Martha (f) → Aaron (m)"; a person of unknown gender has no letter. */
export function cardSpeakers(card: ShowCard, ids: Set<number>): Map<number, string> {
  const out = new Map<number, string>();
  const name = (n: number) => n === -2 ? 'unknown' : n === -1 ? 'a group' : n === 0 ? 'someone else' : (p => `${p.name}${p.gender !== '?' && p.sure !== 'low' ? ` (${p.gender})` : ''}`)(card.characters[n - 1]!);
  for (const [id, [s, a, b]] of card.speakers ?? []) if (ids.has(id) && (s > 0 || a > 0)) out.set(id, b ? `${name(s)} → two people: ${name(a)} and ${name(b)}` : `${name(s)} → ${name(a)}`);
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
  if (!dialogue) return undefined; // no line tells about anyone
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
