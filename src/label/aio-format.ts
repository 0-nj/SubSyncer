/**
 * Result formatter in AIOStreams' custom-formatter syntax (aiostreams.org/reference/custom-formatter), for subtitle rows:
 *   {subtitle.language}                         a value
 *   {subtitle.filename::truncate(40)::lower}    modifiers, left to right
 *   {subtitle.percent::>=90["🟢"||"🟡"]}          a condition with a true / false branch (and an optional third: no value)
 *   {subtitle.ai::istrue::or::subtitle.hearingImpaired::istrue["⚠"||""]}   and / or / xor, left to right
 *   {? · {subtitle.quality}?}                   an optional group: shown only when every value inside has one
 *   {tools.newLine} {tools.removeLine}          a line break / drop this line
 *   {tools.hideResult}                          SubSyncer only: leave this subtitle out of the results
 * Branches may hold values and other conditions (5 levels). Old templates ({rank} {language} …) never come here.
 * Written for SubSyncer from the documented syntax; no AIOStreams code is copied.
 */
export type FormatValue = string | number | boolean | string[] | undefined;
export type FormatData = Record<string, FormatValue>;

/** Variables a template may use (documented in setup). */
export const SUBTITLE_VARIABLES = ['rank', 'total', 'language', 'languageCode', 'languageEmoji', 'title', 'filename', 'source', 'quality',
  'resolution', 'sync', 'synced', 'percent', 'percentText', 'filenameMatch', 'provider', 'ai', 'hearingImpaired', 'hashMatch', 'audioSync'] as const;

/** A template written in this syntax (anything else is the old {rank} / {language} format). */
export function isAioTemplate(format: string): boolean {
  return /\{\s*(?:subtitle|tools)\.|\{\?|::/.test(format);
}

const MAX_DEPTH = 5, MAX_OUTPUT = 2000;
const NEWLINE = '\u0000NL\u0000', REMOVE = '\u0000RM\u0000', HIDE = '\u0000HD\u0000';
/** Tools a template may use; hideResult is SubSyncer's own (AIOStreams has no such tool). */
export const FORMAT_TOOLS = ['newLine', 'removeLine', 'hideResult'] as const;

/** Index of the brace that closes the one opened at `start`: branch text keeps its own braces balanced
 *  (a value or condition inside a branch is itself wrapped in {…}). */
function closing(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

function asString(value: FormatValue): string {
  if (value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}
const present = (value: FormatValue) => value !== undefined && value !== '' && !(Array.isArray(value) && !value.length);

/** Split "a::b('x::y')::c" on :: outside quotes and brackets. */
function splitChain(expr: string): string[] {
  const out: string[] = []; let depth = 0, quote = '', from = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '[') depth++; else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && ch === ':' && expr[i + 1] === ':') { out.push(expr.slice(from, i)); from = i + 2; i++; }
  }
  out.push(expr.slice(from));
  return out.map(part => part.trim());
}
function args(raw: string): string[] {
  const out: string[] = [], re = /\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]+?))\s*(?:,|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) && m[0]) out.push((m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1'));
  return out;
}

function modify(value: FormatValue, name: string, params: string[]): FormatValue {
  if (value === undefined && name !== 'default') return undefined;
  const text = asString(value), n = Number(params[0]);
  switch (name) {
    case 'upper': return text.toUpperCase();
    case 'lower': return text.toLowerCase();
    case 'title': return text.replace(/\b\p{L}/gu, c => c.toUpperCase());
    case 'trim': return params.length ? text.replace(new RegExp(`^[${escapeClass(params[0]!)}]+|[${escapeClass(params[0]!)}]+$`, 'g'), '') : text.trim();
    case 'truncate': return Number.isInteger(n) && n > 0 && text.length > n ? text.slice(0, n).trimEnd() + '…' : text;
    case 'replace': return params.length >= 2 ? text.split(params[0]!).join(params[1]!) : text;
    case 'remove': return params.reduce((t, p) => t.split(p).join(''), text);
    case 'length': return Array.isArray(value) ? value.length : text.length;
    case 'default': return present(value) ? value : params[0] ?? '';
    case 'string': return text;
    case 'join': return Array.isArray(value) ? value.join(params[0] ?? ', ') : text;
    case 'first': return Array.isArray(value) ? value[0] : text;
    case 'last': return Array.isArray(value) ? value.at(-1) : text;
    case 'reverse': return Array.isArray(value) ? [...value].reverse() : [...text].reverse().join('');
    default: return value;
  }
}
const escapeClass = (s: string) => s.replace(/[\\\]^-]/g, '\\$&');

/** A comparison modifier, or undefined when `name` is an ordinary modifier. */
function compare(value: FormatValue, token: string): boolean | undefined {
  const text = asString(value), num = Number(text);
  if (token === 'exists') return present(value);
  if (token === 'istrue') return value === true || text === 'true';
  if (token === 'isfalse') return value === false || text === 'false';
  const inCall = /^in\((.*)\)$/s.exec(token);
  if (inCall) return args(inCall[1]!).some(a => a.toLowerCase() === text.toLowerCase());
  const m = /^(>=|<=|>|<|=|~|\$|\^)(.*)$/s.exec(token);
  if (!m) return undefined;
  const [, op, raw] = m, target = raw!.replace(/^["']|["']$/g, ''), bothNumbers = text !== '' && Number.isFinite(num) && target !== '' && Number.isFinite(Number(target));
  if (!present(value)) return false;
  switch (op) {
    case '>=': return bothNumbers ? num >= Number(target) : text >= target;
    case '<=': return bothNumbers ? num <= Number(target) : text <= target;
    case '>': return bothNumbers ? num > Number(target) : text > target;
    case '<': return bothNumbers ? num < Number(target) : text < target;
    case '=': return bothNumbers ? num === Number(target) : text.toLowerCase() === target.toLowerCase();
    case '~': return text.toLowerCase().includes(target.toLowerCase());
    case '$': return text.toLowerCase().startsWith(target.toLowerCase());
    case '^': return text.toLowerCase().endsWith(target.toLowerCase());
  }
  return undefined;
}

/** A value reference: section.property, or a quoted literal. */
function lookup(ref: string, data: FormatData): { known: boolean; value: FormatValue } {
  const literal = /^(["'])(.*)\1$/s.exec(ref);
  if (literal) return { known: true, value: literal[2] };
  const m = /^(subtitle|tools)\.(\w+)$/i.exec(ref.replace(/\s+/g, ''));
  if (!m) return { known: false, value: undefined };
  if (m[1]!.toLowerCase() === 'tools') return { known: true, value: m[2] === 'newLine' ? NEWLINE : m[2] === 'removeLine' ? REMOVE : m[2] === 'hideResult' ? HIDE : undefined };
  const key = Object.keys(data).find(k => k.toLowerCase() === m[2]!.toLowerCase());
  return { known: !!key, value: key ? data[key] : undefined };
}

/** Evaluate one {...} expression (without the braces). */
function expression(body: string, data: FormatData, depth: number): string {
  // conditional branches: chain["true"||"false"||"absent"]
  let chain = body, branches: string[] | undefined;
  const open = findBranchOpen(body);
  if (open >= 0 && body.trimEnd().endsWith(']')) { chain = body.slice(0, open); branches = splitBranches(body.slice(open + 1, body.trimEnd().length - 1)); }
  const parts = splitChain(chain);
  // operands joined by ::and:: / ::or:: / ::xor::, each "ref::mod::mod::cond"
  const operands: string[][] = [[]], ops: string[] = [];
  for (const part of parts) {
    if (/^(?:and|or|xor)$/i.test(part) && operands.at(-1)!.length) { ops.push(part.toLowerCase()); operands.push([]); }
    else operands.at(-1)!.push(part);
  }
  let result: boolean | undefined, value: FormatValue, absent = false, known = true;
  operands.forEach((operand, index) => {
    const ref = lookup(operand[0] ?? '', data);
    if (!ref.known) known = false;
    let v = ref.value, verdict: boolean | undefined;
    for (const token of operand.slice(1)) {
      const call = /^(\w+)\((.*)\)$/s.exec(token);
      const checked = compare(v, token);
      if (checked !== undefined) { verdict = checked; continue; }
      v = modify(v, call ? call[1]! : token, call ? args(call[2]!) : []);
    }
    if (index === 0) { value = v; absent = !present(v); }
    const truth = verdict ?? (typeof v === 'boolean' ? v : present(v) && v !== 'false');
    result = index === 0 ? truth : ops[index - 1] === 'and' ? result! && truth : ops[index - 1] === 'or' ? result! || truth : result! !== truth;
  });
  if (!known) return '{' + body + '}';
  if (!branches) return asString(value);
  const pick = branches.length >= 3 && absent && operands.length === 1 ? branches[2]! : result ? branches[0]! : branches[1] ?? '';
  return depth >= MAX_DEPTH ? pick : render(pick, data, depth + 1);
}
/** The '[' that starts the branches: after the chain, before the first quote. */
function findBranchOpen(body: string): number {
  let quote = '', depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) { if (ch === '\\') { i++; continue; } if (ch === quote) quote = ''; continue; }
    if (ch === "'" ) { quote = ch; continue; }
    if (ch === '(') depth++; else if (ch === ')') depth--;
    else if (ch === '[' && depth === 0 && /^\s*"/.test(body.slice(i + 1))) return i;
  }
  return -1;
}
/** "a"||"b"||"c" → [a, b, c]; quotes inside nested {…} are left alone. */
function splitBranches(raw: string): string[] {
  const out: string[] = []; let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /[\s|]/.test(raw[i]!)) i++;
    if (raw[i] !== '"') break;
    let j = i + 1, text = '', depth = 0;
    for (; j < raw.length; j++) {
      const ch = raw[j]!;
      if (ch === '\\' && raw[j + 1] === '"') { text += '"'; j++; continue; }
      if (ch === '{') depth++; else if (ch === '}') depth--;
      if (ch === '"' && depth <= 0) break;
      text += ch;
    }
    out.push(text); i = j + 1;
  }
  return out;
}

/** Render text containing {…} expressions and {? … ?} groups. */
function render(template: string, data: FormatData, depth = 0): string {
  let out = '', i = 0;
  while (i < template.length) {
    const ch = template[i]!;
    if (ch === '\\' && template[i + 1] === 'n') { out += NEWLINE; i += 2; continue; }
    if (ch !== '{') { out += ch; i++; continue; }
    if (template[i + 1] === '?') {
      const end = groupEnd(template, i);
      if (end < 0) { out += template.slice(i); break; }
      const inner = template.slice(i + 2, end);
      out += groupFilled(inner, data) ? render(inner, data, depth + 1) : '';
      i = end + 2; continue;
    }
    const end = closing(template, i);
    if (end < 0) { out += template.slice(i); break; }
    out += depth > MAX_DEPTH * 2 ? template.slice(i, end + 1) : expression(template.slice(i + 1, end), data, depth);
    i = end + 1;
    if (out.length > MAX_OUTPUT) break;
  }
  return out;
}
function groupEnd(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length - 1; i++) {
    if (s[i] === '{' && s[i + 1] === '?') { depth++; i++; continue; }
    if (s[i] === '?' && s[i + 1] === '}' && --depth === 0) return i;
  }
  return -1;
}
/** Every plain value inside the group has one (conditions and tools do not count). */
function groupFilled(inner: string, data: FormatData): boolean {
  for (const m of inner.matchAll(/\{\s*(subtitle\.\w+)((?:::[^{}[\]]*)?)\}/gi)) {
    if (m[2] && /::(?:exists|istrue|isfalse|in\(|[<>=~$^])/.test(m[2])) continue;
    if (!present(lookup(m[1]!, data).value)) return false;
  }
  return true;
}

/** The label for one row: lines with {tools.removeLine} and empty lines are dropped. */
export function renderAioTemplate(template: string, data: FormatData): string {
  const lines = render(template, data).split(HIDE).join('').split(NEWLINE).join('\n').split('\n');
  return lines.filter(line => !line.includes(REMOVE) && line.trim()).map(line => line.replace(/\u0000/g, '').trimEnd()).join('\n').slice(0, MAX_OUTPUT);
}

/** True when the template reaches {tools.hideResult} for this row (in any branch it takes). */
export function aioTemplateHides(template: string, data: FormatData): boolean {
  return template.includes('hideResult') && render(template, data).includes(HIDE);
}

/** A template setup accepts: our syntax, ≤ 1000 characters, only known sections, braces that close. */
export function validAioTemplate(template: string): boolean {
  if (template.length > 1000 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(template)) return false;
  let depth = 0;
  for (const ch of template) { if (ch === '{') depth++; else if (ch === '}' && --depth < 0) return false; }
  if (depth !== 0) return false;
  for (const m of template.matchAll(/\{\s*([a-z]+)\.(\w+)/gi)) {
    const section = m[1]!.toLowerCase();
    if (section === 'tools' ? !(FORMAT_TOOLS as readonly string[]).includes(m[2]!) : section !== 'subtitle' || !(SUBTITLE_VARIABLES as readonly string[]).some(v => v.toLowerCase() === m[2]!.toLowerCase())) return false;
  }
  return true;
}

/** Old-style fields a simple format may use ({rank} {language} …). */
export const SIMPLE_FIELDS = ['rank', 'language', 'title', 'filename', 'source', 'quality', 'sync', 'percent'] as const;
export type FormatProblem = { code: 'empty' | 'tooLong' | 'lineBreak' | 'extraClose' | 'unclosed' | 'unknownVariable' | 'unknownTool' | 'unknownSection' | 'unknownField' | 'noField'; detail?: string };
/** What is wrong with a custom result format, or undefined when setup can save it. Self-contained (lists passed in):
 *  the setup page embeds this same function, so the page and the server give the same answer. */
export function formatProblem(format: string, variables: readonly string[], tools: readonly string[], fields: readonly string[]): FormatProblem | undefined {
  const f = format.trim();
  if (!f) return { code: 'empty' };
  const aio = /\{\s*(?:subtitle|tools)\.|\{\?|::/.test(f), max = aio ? 1000 : 300;
  if (f.length > max) return { code: 'tooLong', detail: String(max) };
  if (aio ? /[\u0000-\u0008\u000b-\u001f\u007f]/.test(f) : /[\u0000-\u001f\u007f]/.test(f)) return { code: 'lineBreak' };
  let depth = 0;
  for (const ch of f) { if (ch === '{') depth++; else if (ch === '}' && --depth < 0) return { code: 'extraClose' }; }
  if (depth !== 0) return { code: 'unclosed' };
  if (aio) {
    for (const m of f.matchAll(/\{\s*([a-z]+)\.(\w*)/gi)) {
      const section = m[1]!.toLowerCase(), name = m[2]!;
      if (section === 'tools') { if (!tools.includes(name)) return { code: 'unknownTool', detail: name }; }
      else if (section !== 'subtitle') return { code: 'unknownSection', detail: m[1]! };
      else if (!variables.some(v => v.toLowerCase() === name.toLowerCase())) return { code: 'unknownVariable', detail: name };
    }
    return undefined;
  }
  for (const m of f.matchAll(/\{([^{}]*)\}/g)) if (!fields.includes(m[1]!)) return { code: 'unknownField', detail: m[1]! };
  if (!fields.some(k => f.includes('{' + k + '}'))) return { code: 'noField' };
  return undefined;
}
/** The setup messages for each problem; %s is the problem's detail. */
export const FORMAT_PROBLEM_TEXT: Record<'en' | 'ar', Record<FormatProblem['code'], string>> = {
  en: {
    empty: 'The custom format is empty. Write a format, or pick another Result format.',
    tooLong: 'The format is too long: at most %s characters.',
    lineBreak: 'Remove the line break or special character. For a new line use {tools.newLine}.',
    extraClose: 'There is a } without a matching {.',
    unclosed: 'A { is not closed: add the missing }.',
    unknownVariable: 'Unknown variable "subtitle.%s". Check its spelling in the formatter guide.',
    unknownTool: 'Unknown tool "tools.%s". Tools: newLine, removeLine, hideResult.',
    unknownSection: 'Unknown "%s.". Values start with subtitle. or tools.',
    unknownField: 'Unknown field "{%s}". Use a field from the formatter guide, e.g. {subtitle.filename}.',
    noField: 'Add at least one field, e.g. {subtitle.filename}. Plain text alone shows the same line for every subtitle.',
  },
  ar: {
    empty: 'التنسيق المخصص فارغ. اكتب تنسيقًا أو اختر تنسيق نتائج آخر.',
    tooLong: 'التنسيق طويل جدًا: %s حرف كحد أقصى.',
    lineBreak: 'احذف فاصل السطر أو الرمز الخاص. لسطر جديد استخدم {tools.newLine}.',
    extraClose: 'يوجد } بلا { مقابلة.',
    unclosed: 'يوجد { غير مغلق: أضف } الناقص.',
    unknownVariable: 'متغير غير معروف "subtitle.%s". تحقق من كتابته في دليل المنسّق.',
    unknownTool: 'أداة غير معروفة "tools.%s". الأدوات: newLine و removeLine و hideResult.',
    unknownSection: '"%s." غير معروف. تبدأ القيم بـ subtitle. أو tools.',
    unknownField: 'حقل غير معروف "{%s}". استخدم حقلًا من دليل المنسّق، مثل {subtitle.filename}.',
    noField: 'أضف حقلًا واحدًا على الأقل، مثل {subtitle.filename}. النص وحده يُظهر السطر نفسه لكل ترجمة.',
  },
};
/** The English message for a format setup cannot save (server-side check), or undefined. */
export function formatProblemMessage(format: string): string | undefined {
  const p = formatProblem(format, SUBTITLE_VARIABLES, FORMAT_TOOLS, SIMPLE_FIELDS);
  return p && FORMAT_PROBLEM_TEXT.en[p.code].replace('%s', p.detail ?? '');
}
