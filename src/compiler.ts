/**
 * Deterministic compiler: the desk's spoken English (Rule Language §1.7) -> compiled rules.
 *
 * Pipeline per rule text:
 *   1. mask quoted strings, parentheticals, kind-lists and comparator phrases into atoms
 *   2. pull out the outcome (decision / reason / freeze / stop)
 *   3. parse the condition skeleton (both/either/all of these/any one of these/N things/not)
 *   4. resolve every leaf to a keyword of the table via concept matching
 */
import { buildRuleset } from './evaluator';
import { isKnownFact } from './features';
import { CompiledRule, CompiledRuleset, Condition, Decision, Json, JsonObject, Op, Reason } from './types';

// ------------------------------------------------------------------ atoms

interface ValAtom {
  k: 'val';
  value: Json;
}
interface CmpAtom {
  k: 'cmp';
  op: Op;
  value: Json;
  fact?: string; // preset fact (age bands)
  bare?: string; // a plain-word enum value ("RTGS", "elderly") awaiting its subject
  ago?: boolean;
  unit?: string;
}
interface TxtAtom {
  k: 'txt';
  text: string;
}
interface CondAtom {
  k: 'cond';
  cond: Condition;
}
type Atom = ValAtom | CmpAtom | TxtAtom | CondAtom;

// value atoms use \x01..\x02, every other atom uses \x03..\x04, so "is <cmp>" is never read as a value
const VAL_PH = '\\u0001\\d+\\u0002';
const ANY_PH_RE = /[\u0001\u0003](\d+)[\u0002\u0004]/g;
const VAL_ONLY_RE = /^\u0001(\d+)\u0002$/;

class Masker {
  atoms: Atom[] = [];
  add(a: Atom): string {
    this.atoms.push(a);
    const i = this.atoms.length - 1;
    return a.k === 'val' ? `\u0001${i}\u0002` : `\u0003${i}\u0004`;
  }
  get(i: number): Atom {
    return this.atoms[i];
  }
}

const UNIT = '(?:taka|minutes?|mins?|times?|days?|percent|%|hours?)';

// ------------------------------------------------------------------ enums

const ENUM_WORDS: [RegExp, string][] = [
  [/\bnpsb\b/i, 'NPSB'],
  [/\bbeftn\b/i, 'BEFTN'],
  [/\brtgs\b/i, 'RTGS'],
  [/\binternal\b/i, 'INTERNAL'],
  [/\bpoint of sale\b|\bpos\b|\bin person\b/i, 'POS'],
  [/\bonline\b/i, 'ONLINE'],
  [/\bfraud\b/i, 'FRAUD'],
  [/\blegit(?:imate)?\b/i, 'LEGIT'],
  [/\bstudents?\b/i, 'STUDENT'],
  [/\bsalaried\b/i, 'SALARIED'],
  [/\bbusiness(?:es)?\b/i, 'BUSINESS'],
  [/\belderly\b/i, 'ELDERLY'],
  [/\bexpat(?: famil(?:y|ies))?\b/i, 'EXPAT_FAMILY'],
  [/\bgeneral\b/i, 'GENERAL'],
];
const ENUM_BARE =
  '(?:npsb|beftn|rtgs|internal|point of sale|pos|online|fraud|legit|legitimate|students?|salaried|business(?:es)?|elderly|expat(?: famil(?:y|ies))?|general)';

function mapEnumWord(w: string): string | null {
  for (const [re, code] of ENUM_WORDS) if (re.test(w)) return code;
  return null;
}

const EVENT_TYPE_WORDS: [RegExp, string][] = [
  [/\bdevice change\b/i, 'DEVICE_CHANGE'],
  [/\bsim[ -]swap\b/i, 'SIM_SWAP'],
  [/\bpassword reset\b/i, 'PASSWORD_RESET'],
  [/\bbeneficiary add\b/i, 'BENEFICIARY_ADD'],
  [/\bmfs cash-?\s?out\b/i, 'MFS_CASHOUT'],
  [/\bcard (?:payment|transaction)\b/i, 'CARD_TXN'],
  [/\bbill payment\b/i, 'BILL_PAY'],
  [/\bsalary credit\b/i, 'SALARY_CREDIT'],
  [/\bincoming remittance\b/i, 'REMITTANCE_IN'],
  [/\banalyst verdict\b/i, 'ANALYST_VERDICT'],
  [/\btransfer\b/i, 'TRANSFER'],
  [/\blogin\b/i, 'LOGIN'],
];

/** The twelve published event types: the only values `event.type` may ever be compared with. */
export const EVENT_TYPE_CODES: readonly string[] = [...new Set(EVENT_TYPE_WORDS.map(([, c]) => c))];

/** True when the text names this event type in words ("transfer", "card payment") or by its keyword. */
export function eventTypeStated(code: string, text: string): boolean {
  if (text.includes(code)) return true;
  return EVENT_TYPE_WORDS.some(([re, c]) => c === code && re.test(text));
}

// ------------------------------------------------------------------ text normalisation

/** Normalize desk punctuation while preserving characters and spacing inside literal values. */
export function normalizeRuleText(s: string): string {
  return s.replace(/"[^"]*"|[“„][^”]*”|[^"“„]+|["“„]/g, (segment) => {
    if (segment.length >= 2 && segment.startsWith('"') && segment.endsWith('"')) return segment;
    if (/^[“„].*”$/s.test(segment)) return '"' + segment.slice(1, -1) + '"';
    return segment.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ');
  }).trim();
}

const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

// ------------------------------------------------------------------ masking

function valueSrc(): string {
  return `(?:the string\\s+${VAL_PH}|the number\\s+-?\\d+|${VAL_PH}|-?\\d+|true|false|null)`;
}

function parseValueToken(tok: string, m: Masker): Json {
  tok = tok.trim();
  let r = /^the string\s+/i.exec(tok);
  if (r) tok = tok.slice(r[0].length);
  r = /^the number\s+/i.exec(tok);
  if (r) tok = tok.slice(r[0].length);
  const p = VAL_ONLY_RE.exec(tok);
  if (p) {
    const a = m.get(Number(p[1]));
    return a.k === 'val' ? a.value : null;
  }
  if (/^-?\d+$/.test(tok)) return Number(tok);
  if (tok === 'true') return true;
  if (tok === 'false') return false;
  return null;
}

function parseList(src: string, m: Masker): Json[] {
  const items: Json[] = [];
  const re = new RegExp(valueSrc(), 'gi');
  let r: RegExpExecArray | null;
  while ((r = re.exec(src))) items.push(parseValueToken(r[0], m));
  return items;
}

function maskQuotes(s: string, m: Masker): string {
  return s.replace(/"([^"]*)"/g, (_x, inner: string) => m.add({ k: 'val', value: inner }));
}

/** Parenthetical remarks and kind-lists are part of a leaf's description; hide their connectives. */
function maskDescriptive(s: string, m: Masker): string {
  s = s.replace(/\([^()]*\)/g, (t) => m.add({ k: 'txt', text: t }));
  // "usual city or district" names one field (home_geo): its "or" is not a connective
  s = s.replace(/\b(city|district) or (district|city)\b/gi, '$1/$2');
  const KIND =
    '(?:transfers?|mfs cash-?\\s?outs?|cash-?\\s?outs?|card payments?|card transactions?|bill payments?|logins?|password resets?|device changes?|sim swaps?)';
  const SEPR = '(?:\\s*,\\s*(?:or |and )?|\\s+(?:or|and)\\s+)';
  const re = new RegExp(`${KIND}(?:${SEPR}${KIND})+`, 'gi');
  s = s.replace(re, (t) => m.add({ k: 'txt', text: t }));
  // "..., including this one," / "..., and this transfer counts too," belong to the leaf they interrupt
  const INCL =
    /,?\s*(?:\b(?:and|but)\s+)?(?:\b(?:including|counting|and counting|and including|plus)\s+(?:this|the current|it)(?:\s+(?:one|event|transfer|payment|transaction|cash-?out))?|\bthis\s+(?:one|event|transfer|payment|transaction)\s+(?:also\s+)?(?:counts|counted|is included|included))(?:\s+too)?\s*,?/gi;
  return s.replace(INCL, (t) => ' ' + m.add({ k: 'txt', text: ' ' + t.replace(/[,]/g, ' ') + ' ' }) + ' ');
}

function maskComparators(s: string, m: Masker): string {
  // "all of these are met:" / "any one of these is true:" are markers, not comparisons
  s = s.replace(
    /\b((?:all|any(?: one)?|each|at least one|one) of (?:these|the following)(?: \w+ things)?|(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+) things)\s+(?:(?:are|is)\s+(?:all\s+)?(?:met|true|satisfied)|(?:all\s+)?(?:hold|holds|apply|applies)(?:\s+together)?)\b/gi,
    '$1',
  );
  const V = valueSrc();
  const LISTSRC = `${V}(?:\\s*,\\s*(?:(?:or|and)\\s+)?${V}|\\s+(?:or|and)\\s+${V})*`;

  s = s.replace(
    /\b(all|any)(?: one)? of an empty list of conditions(?: (?:are|is) met)?(?:\s*,?\s*which is (?:always|never) true)?/gi,
    (_t, w: string) => m.add({ k: 'cond', cond: w.toLowerCase() === 'all' ? { all: [] } : { any: [] } }),
  );
  s = s.replace(
    /\b(is one of|is none of|contains any of)(?: these)?(?:,? ignoring case)?\s*:?\s*an empty list(?: of values)?(?:\s*,?\s*which is (?:never|always) true)?/gi,
    (_t, w: string) => {
      const l = w.toLowerCase();
      const op: Op = l.startsWith('contains') ? 'contains_any' : l.includes('none') ? 'not_in' : 'in';
      return m.add({ k: 'cmp', op, value: [] });
    },
  );
  s = s.replace(new RegExp(`\\bcontains any of these,? ignoring case\\s*:?\\s*(${LISTSRC})`, 'gi'), (_t, l: string) =>
    m.add({ k: 'cmp', op: 'contains_any', value: parseList(l, m) }),
  );
  s = s.replace(new RegExp(`\\bis none of(?: these)?\\s*:?\\s*(${LISTSRC})`, 'gi'), (_t, l: string) =>
    m.add({ k: 'cmp', op: 'not_in', value: parseList(l, m) }),
  );
  s = s.replace(new RegExp(`\\bis one of(?: these)?\\s*:?\\s*(${LISTSRC})`, 'gi'), (_t, l: string) =>
    m.add({ k: 'cmp', op: 'in', value: parseList(l, m) }),
  );
  s = s.replace(/\b(?:is|are) (?:missing|null)(?: or null)?\b/gi, () => m.add({ k: 'cmp', op: 'is_missing', value: null }));
  // age bands
  s = s.replace(/\baged\s+(\d{2})\s*(?:-|to)\s*(\d{2})\b/gi, (_t, a: string, b: string) =>
    m.add({ k: 'cmp', op: 'eq', value: `${a}-${b}`, fact: 'event.customer.age_band' }),
  );
  s = s.replace(/\baged\s+(?:60\+|60 or more|60 or older|over 60|sixty or more)/gi, () =>
    m.add({ k: 'cmp', op: 'eq', value: '60+', fact: 'event.customer.age_band' }),
  );
  // neq
  s = s.replace(
    new RegExp(`\\b(?:is not equal to|is something other than|does not equal|is different from)\\s+(${V}|${ENUM_BARE}\\b)`, 'gi'),
    (_t, v: string) => {
      const bare = new RegExp(`^${ENUM_BARE}$`, 'i').test(v.trim()) ? v.trim() : undefined;
      return m.add({ k: 'cmp', op: 'neq', value: bare ? null : parseValueToken(v, m), bare });
    },
  );
  // numeric comparators
  const NUM = '(-?\\d+)';
  const U = `(?:\\s+(${UNIT}))?`;
  const AGO = '(\\s+(?:ago|old))?';
  const numCmp = (re: string, op: Op): void => {
    s = s.replace(new RegExp(re, 'gi'), (_t, n: string, unit?: string, ago?: string) =>
      m.add({ k: 'cmp', op, value: Number(n), ago: /ago/.test(ago ?? ''), unit: unit?.toLowerCase() }),
    );
  };
  numCmp(`\\b(?:no more than|at most)\\s+${NUM}${U}${AGO}`, 'lte');
  numCmp(`\\bat least\\s+${NUM}${U}${AGO}`, 'gte');
  numCmp(`\\bmore than\\s+${NUM}${U}${AGO}`, 'gt');
  numCmp(`\\bless than\\s+${NUM}${U}${AGO}`, 'lt');
  s = s.replace(
    new RegExp(`${NUM}${U}${AGO}\\s+or\\s+(more|less|fewer|higher|lower|greater|older|younger)\\b`, 'gi'),
    (_t, n: string, unit: string | undefined, ago: string | undefined, w: string) =>
      m.add({
        k: 'cmp',
        op: /more|higher|greater|older/i.test(w) ? 'gte' : 'lte',
        value: Number(n),
        ago: /ago/.test(ago ?? ''),
        unit: unit?.toLowerCase(),
      }),
  );
  // equality
  s = s.replace(new RegExp(`\\b(?:is equal to|equals|is exactly|is|are|was|were)\\s+(${V})`, 'gi'), (_t, v: string) =>
    m.add({ k: 'cmp', op: 'eq', value: parseValueToken(v, m) }),
  );
  return s;
}

// ------------------------------------------------------------------ outcome

/** The English of a rule cannot be turned into the JSON representation (answered with 422 COMPILATION_FAILED). */
export class CompilationError extends Error {
  constructor(
    message: string,
    readonly ruleId?: string,
    /** 'malformed': the text is not a valid rule (no outcome...); 'unsupported_syntax': valid-looking wording the parser cannot read. */
    readonly kind: 'malformed' | 'unsupported_syntax' = 'malformed',
  ) {
    super(message);
    this.name = 'CompilationError';
  }
}

const unsupported = (msg: string): CompilationError => new CompilationError(msg, undefined, 'unsupported_syntax');

interface Outcome {
  decision: Decision;
  reason: Reason;
  freeze: boolean;
  stop: boolean;
  rest: string;
}

const REASON_PHRASES: [RegExp, Reason][] = [
  [/(?:\b(?:as|with|under|for)\s+)?(?:an?\s+)?account takeover\b/i, 'ACCOUNT_TAKEOVER'],
  [/(?:\b(?:as|with|under|for)\s+)?(?:an?\s+)?mule activity\b/i, 'MULE_ACTIVITY'],
  [/(?:\b(?:as|with|under|for)\s+)?(?:an?\s+)?social engineering scam\b/i, 'SOCIAL_ENGINEERING_SCAM'],
  [/(?:\b(?:as|with|under|for)\s+)?(?:an?\s+)?card testing\b/i, 'CARD_TESTING'],
  [/(?:\b(?:as|with|under|for)\s+)?(?:an?\s+)?dormant reactivation\b/i, 'DORMANT_REACTIVATION'],
  [/(?:\b(?:as|with|under|for)\s+)?(?:an?\s+)?no fraud reason\b/i, 'NONE'],
];

function extractOutcome(s: string): Outcome {
  let rest = s;
  let stop = false;
  const stopRe =
    /(?:,?\s*(?:and|but)\s+)?(?:do not|don't|do n't|never)\s+check\s+(?:any\s+)?(?:further|more|other|the remaining|the rest of the)\s*(?:rules)?/i;
  const contRe =
    /(?:,?\s*(?:and|but)\s+)?(?:keep|continue)\s+checking(?:\s+the rest(?: of the rules)?|\s+(?:further|more)(?:\s+rules)?)?/i;
  if (stopRe.test(rest)) {
    stop = true;
    rest = rest.replace(stopRe, ' ');
  } else if (contRe.test(rest)) {
    rest = rest.replace(contRe, ' ');
  } else {
    throw new CompilationError('missing stop/continue statement');
  }
  let freeze = false;
  const freezeRe =
    /(?:,?\s*(?:and|then)\s+)?\bfreeze\s+(?:the\s+account|it|the\s+customer'?s?\s+account|this\s+account)\b/i;
  if (freezeRe.test(rest)) {
    freeze = true;
    rest = rest.replace(freezeRe, ' ');
  }
  let reason: Reason | null = null;
  for (const [re, r] of REASON_PHRASES) {
    if (re.test(rest)) {
      reason = r;
      rest = rest.replace(re, ' ');
      break;
    }
  }
  if (!reason) throw new CompilationError('missing reason');
  let decision: Decision | null = null;
  const OBJ = '(?:it|this|that|them|the\\s+\\w+|this\\s+\\w+|that\\s+\\w+)';
  const FOR = '(?:\\s+for\\s+(?:the\\s+)?(?:analysts?|review|manual review))?';
  const decRe = new RegExp(`\\b(approve|hold|decline)\\s+${OBJ}${FOR}`, 'i');
  const decBare = new RegExp(`\\b(approve|hold|decline)\\b${FOR}`, 'i');
  const dm = decRe.exec(rest) ?? decBare.exec(rest);
  if (dm) {
    const w = dm[1].toLowerCase();
    decision = w === 'approve' ? 'APPROVE' : w === 'hold' ? 'HOLD' : 'DECLINE';
    rest = rest.slice(0, dm.index) + ' ' + rest.slice(dm.index + dm[0].length);
  }
  if (!decision) throw new CompilationError('no decision in rule text');
  return { decision, reason, freeze: freeze && decision === 'DECLINE', stop, rest };
}

// ------------------------------------------------------------------ structure

type Tok =
  | { t: 'LEAF'; text: string }
  | { t: 'AND' | 'OR' | 'SEP' | 'SEMI' | 'BOTH' | 'EITHER' | 'NOT' | 'ANYOF' }
  | { t: 'ALLOF'; n?: number };

const FILLER =
  /^(?:(?:if|when|whenever|then|so|also|and|but|or|only if|only when|provided that|given that|in that case|if so|once that matches|once that happens|once this matches|that matches|this matches|on top of that|in addition|as well|plus|where|that is|namely|these hold|they all hold)\b[\s,;:]*)+/i;

function stripFiller(t: string): string {
  let prev: string;
  let cur = t.trim();
  do {
    prev = cur;
    cur = cur.replace(FILLER, '').replace(/^[\s,;:.]+/, '').trim();
    cur = cur.replace(/[\s,;:.]+$/, '').trim();
    cur = cur.replace(/\b(?:and|or|but|then|so)$/i, '').trim();
  } while (cur !== prev);
  return cur;
}

function lex(s: string): Tok[] {
  s = s.replace(/\bon top of (?:both|all) of (?:those|these|them)\b/gi, ' and ');
  const re = new RegExp(
    [
      "(?<not>\\bit(?:'s| is) not the case that\\b)",
      '(?<allof>\\b(?:all of (?:these|the following)|each of (?:these|the following)|(?:(?<n>\\w+) )?things(?: (?:come together|are (?:all )?true|all hold|hold|must (?:all )?hold|are met|all apply))?)\\s*:?)',
      '(?<anyof>\\b(?:any one of (?:these|the following)(?: \\w+ things)?|at least one of (?:these|the following)(?: \\w+ things)?|any of (?:these|the following)|one of (?:these|the following))\\s*:?)',
      '(?<both>\\bboth\\b)',
      '(?<either>\\beither\\b)',
      '(?<and>\\band\\b)',
      '(?<or>\\bor\\b)',
      '(?<semi>;)',
      '(?<sep>[,:]|\\.(?=\\s|$))',
    ].join('|'),
    'gi',
  );
  const toks: Tok[] = [];
  let last = 0;
  const pushText = (txt: string): void => {
    const c = stripFiller(txt);
    if (c) toks.push({ t: 'LEAF', text: c });
  };
  let r: RegExpExecArray | null;
  while ((r = re.exec(s))) {
    pushText(s.slice(last, r.index));
    last = r.index + r[0].length;
    const g = r.groups!;
    if (g.not) toks.push({ t: 'NOT' });
    else if (g.allof) {
      const word = (g.n ?? '').toLowerCase();
      const n = WORD_NUM[word] ?? (/^\d+$/.test(word) ? Number(word) : undefined);
      const isMarker =
        /all of|each of/i.test(r[0]) || n !== undefined || /come together|are (all )?true|hold|met|apply/i.test(r[0]);
      if (isMarker) toks.push({ t: 'ALLOF', n });
      else pushText(r[0]);
    } else if (g.anyof) toks.push({ t: 'ANYOF' });
    else if (g.both) toks.push({ t: 'BOTH' });
    else if (g.either) toks.push({ t: 'EITHER' });
    else if (g.and) toks.push({ t: 'AND' });
    else if (g.or) toks.push({ t: 'OR' });
    else if (g.semi) toks.push({ t: 'SEMI' });
    else toks.push({ t: 'SEP' });
  }
  pushText(s.slice(last));
  // collapse separators
  const out: Tok[] = [];
  for (const t of toks) {
    const prev = out[out.length - 1];
    const isC = (x: Tok | undefined): boolean => !!x && (x.t === 'SEP' || x.t === 'AND' || x.t === 'OR' || x.t === 'SEMI');
    if (t.t === 'SEP') {
      if (!prev || isC(prev)) continue;
      out.push(t);
    } else if ((t.t === 'AND' || t.t === 'OR' || t.t === 'SEMI') && isC(prev)) {
      if (prev!.t !== 'SEMI') out[out.length - 1] = t;
    } else out.push(t);
  }
  const isConn = (t: Tok | undefined): boolean => !!t && (t.t === 'SEP' || t.t === 'AND' || t.t === 'OR' || t.t === 'SEMI');
  while (isConn(out[out.length - 1])) out.pop();
  while (isConn(out[0])) out.shift();
  return out;
}

class Parser {
  i = 0;
  constructor(
    private toks: Tok[],
    private leaf: (text: string) => Condition,
  ) {}

  parse(): Condition {
    if (this.toks.length === 0) throw new CompilationError('missing condition');
    const c = this.flat();
    const extra: Condition[] = [];
    while (this.i < this.toks.length) {
      const t = this.toks[this.i];
      if (t.t === 'AND' || t.t === 'SEP' || t.t === 'OR' || t.t === 'SEMI') this.i++;
      else extra.push(this.term());
    }
    return extra.length ? { all: [c, ...extra] } : c;
  }

  private peek(): Tok | undefined {
    return this.toks[this.i];
  }

  private flat(): Condition {
    const items: Condition[] = [this.term()];
    const conns: ('and' | 'or')[] = [];
    for (;;) {
      const t = this.peek();
      if (!t || (t.t !== 'AND' && t.t !== 'OR' && t.t !== 'SEP')) break;
      this.i++;
      if (this.i >= this.toks.length) break;
      conns.push(t.t === 'OR' ? 'or' : 'and');
      items.push(this.term());
    }
    if (items.length === 1) return items[0];
    if (!conns.includes('or')) return { all: items };
    if (!conns.includes('and')) return { any: items };
    const groups: Condition[][] = [[items[0]]];
    conns.forEach((c, k) => {
      if (c === 'or') groups.push([items[k + 1]]);
      else groups[groups.length - 1].push(items[k + 1]);
    });
    return { any: groups.map((g) => (g.length === 1 ? g[0] : { all: g })) };
  }

  private expectConn(): void {
    const t = this.peek();
    if (t && (t.t === 'AND' || t.t === 'OR' || t.t === 'SEP')) this.i++;
  }

  private term(): Condition {
    const t = this.toks[this.i++];
    if (!t) throw unsupported('unexpected end of condition');
    switch (t.t) {
      case 'NOT':
        return { not: this.term() };
      case 'BOTH': {
        const a = this.term();
        this.expectConn();
        return { all: [a, this.term()] };
      }
      case 'EITHER': {
        const a = this.term();
        this.expectConn();
        return { any: [a, this.term()] };
      }
      case 'ALLOF':
        return { all: this.list(t.n) };
      case 'ANYOF':
        return { any: this.list(undefined) };
      case 'LEAF':
        return this.leaf(t.text);
      default:
        throw unsupported(`unexpected token ${t.t}`);
    }
  }

  private list(n: number | undefined): Condition[] {
    // "A; B and C; D": semicolons separate whole items, each parsed as its own expression
    const hasSemi = this.toks.slice(this.i).some((t) => t.t === 'SEMI');
    if (hasSemi) {
      const items: Condition[] = [this.flat()];
      while (this.peek()?.t === 'SEMI' && (n === undefined || items.length < n)) {
        this.i++;
        if (this.i >= this.toks.length) break;
        items.push(this.flat());
      }
      return items;
    }
    const items: Condition[] = [this.term()];
    while (n === undefined || items.length < n) {
      const t = this.peek();
      if (!t || (t.t !== 'AND' && t.t !== 'OR' && t.t !== 'SEP')) break;
      this.i++;
      if (this.i >= this.toks.length) break;
      items.push(this.term());
    }
    return items;
  }
}

// ------------------------------------------------------------------ leaf resolution

const lc = (s: string): string => s.toLowerCase();

function findWindow(x: string): number | null {
  let r = /(\d+)\s*minutes?\s+(?:before|prior|leading up)/.exec(x);
  if (r) return Number(r[1]);
  r = /(?:last|past|previous|preceding|prior)\s+(\d+)\s*minutes?/.exec(x);
  if (r) return Number(r[1]);
  r = /\b(?:in|over|during|within)\s+(?:the\s+)?(\d+)\s*minutes?/.exec(x);
  if (r) return Number(r[1]);
  r = /\b(\d+)[- ]minute\b/.exec(x);
  if (r) return Number(r[1]);
  return null;
}

const isTransfer = (x: string): boolean => /\btransfers?\b|transferred/.test(x);
const isCashout = (x: string): boolean => /cash-?\s?outs?|\bmfs\b/.test(x);
const isCard = (x: string): boolean => /\bcard\b/.test(x);
const isBill = (x: string): boolean => /\bbills?\b/.test(x);
const isLogin = (x: string): boolean => /\blog(?:s|ged|ging)? ?in\b|\blogins?\b|login attempts?|\bsign(?:s|ed)?[- ]in\b/.test(x);
const isFailed = (x: string): boolean =>
  /\bfail|unsuccessful|did not succeed|didn't succeed|not successful|not succeed|rejected|wrong password/.test(x);
const isSim = (x: string): boolean => /\bsim\b/.test(x) && /swap|replac|change/.test(x);
const isReset = (x: string): boolean =>
  /password reset|reset (?:of )?(?:their|the|his|her|a) password|password (?:was |had been )?reset|\breset\b/.test(x);
const isDevChange = (x: string): boolean =>
  /device change|device (?:was |had been )?changed|changed (?:their |the |his |her )?device|moved .* device|switch(?:ed)? (?:to )?(?:a )?(?:new )?device|device (?:the customer )?(?:most recently |last |latest )?(?:changed|moved|switched) to/.test(x);
const isOut4 = (x: string): boolean =>
  /outgoing payments?|payments? (?:going )?out|money (?:going )?out|outgoing (?:transactions?|money)/.test(x) ||
  ([isTransfer(x), isCashout(x), isCard(x), isBill(x)].filter(Boolean).length >= 3 && /payments?/.test(x));

function undef(slug: string): string {
  return `undefined.${slug}`;
}

/** Resolve a described feature ("the number of ... in the N minutes before ...") to its keyword. */
function resolveFeature(x: string, cmps: CmpAtom[], ctx: CmpAtom[] = cmps): string | null {
  const N = findWindow(x);
  const hasMinutesSince =
    /minutes? (?:have )?(?:passed |elapsed )?since|minutes ago|\bago\b|time since|since the (?:last|latest|most recent)|how long/.test(x) ||
    cmps.some((c) => c.ago) ||
    ctx.some((c) => /^min/.test(c.unit ?? ''));
  const incl =
    /including (?:this|the current|it)|counting (?:this|the current|it)|(?:this|the current) (?:one|event|transfer|payment|transaction)(?: also)? (?:is |are )?(?:included|counts|counted)|plus this|and this one|also counts|(?:current|this) (?:event|one) counts/.test(
      x,
    );
  const isMax = /largest|biggest|highest|maximum|greatest|\bmax\b/.test(x);
  const isSum = /\btotal\b|sum of|combined|altogether|add(?:s|ing|ed)? up|\bsum\b/.test(x);
  const isDistinct = /different|distinct|unique|separate/.test(x);
  const isLast = /latest|most recent|\blast\b|previous/.test(x);
  const sim = isSim(x);
  const login = isLogin(x);
  const failed = isFailed(x);
  const transfer = isTransfer(x);
  const cashout = isCashout(x);
  const card = isCard(x);
  const bill = isBill(x);
  const out4 = isOut4(x);
  const reset = isReset(x);
  const devchange = isDevChange(x);
  const device = /\bdevice\b/.test(x);
  const countWords = /number of|how many|\btotal\b|sum of|largest|biggest|highest|maximum|different|distinct|unique/.test(x);

  const needWin = (name: (n: number) => string): string | null => {
    if (N === null) return countWords ? undef('window') : null;
    return name(N);
  };

  // ---- latest value features
  if (/\bmemo\b/.test(x) && isLast && !isMax && !isSum) {
    if (cashout) return 'f.last_out_memo';
    return transfer ? 'f.last_memo' : 'f.last_out_memo';
  }
  if (reset && /method|\bhow\b/.test(x) && isLast) return 'f.last_reset_method';
  // "the customer's last password reset was done by "CALL_CENTER"": the method of the PREVIOUS reset is a feature,
  // event.method is only the current event's own method (a password reset event)
  if (reset && isLast && !hasMinutesSince && /\b(?:done|made|performed|carried out|handled|reset)?\s*(?:by|using|via|through)\b/.test(x)) return 'f.last_reset_method';
  if (devchange && /new device|changed to|moved to|device after/.test(x) && isLast && !hasMinutesSince) return 'f.new_device';

  // ---- minutes since
  if (hasMinutesSince && !/\bnumber of (?!minutes)|how many/.test(x)) {
    if (sim) return 'f.mins_since_sim_swap';
    if (reset) return 'f.mins_since_reset';
    if (devchange) return 'f.mins_since_device_change';
    if (login && failed) return 'f.mins_since_fail';
    if (login) return 'f.mins_since_login';
    if (out4 || transfer || cashout || card || bill) return 'f.mins_since_out';
    return null;
  }

  // ---- distinct counts
  if (isDistinct) {
    if (cashout && /agent/.test(x)) return needWin((n) => (n === 90 ? 'f.agents_90m' : `f.agents_${n}m`));
    const distinctDevices = /(?:different|distinct|unique|separate)\s+(?:\w+\s+)?devices?/.test(x);
    const distinctPeople = /(?:different|distinct|unique|separate)\s+(?:\w+\s+)?(?:customers?|people|users|persons)/.test(x);
    if (login && distinctDevices) {
      return needWin((n) => (n === 60 ? 'f.devices_60m' : `f.devices_${n}m`));
    }
    if (device && distinctPeople) {
      return needWin((n) => (n === 60 ? 'f.dev_people_60m' : `f.dev_people_${n}m`));
    }
    if (transfer || /sender|payer|paid into|accounts? (?:that )?(?:sent|paid)/.test(x)) {
      return needWin((n) => {
        if (n === 15) return 'f.senders_15m';
        if (n === 30) return 'f.cp_senders_30m';
        if (n === 60) return incl ? 'f.senders_to_cp_60m' : 'f.payers_60m';
        return `f.senders_${n}m`;
      });
    }
  }
  // ---- max
  if (isMax) {
    if (card) return needWin((n) => (n === 120 ? 'f.card_max_120m' : n === 30 ? 'f.card_max_30m' : `f.card_max_${n}m`));
    if (cashout) return needWin((n) => (n === 45 ? 'f.cash_max_45m' : `f.cash_max_${n}m`));
    if (transfer) return needWin((n) => (n === 60 ? 'f.tr_max_60m' : `f.tr_max_${n}m`));
  }
  // ---- sums
  if (isSum) {
    if (transfer && login) return needWin((n) => (n === 60 ? 'f.cust_amt_60m' : `f.cust_amt_${n}m`));
    if (transfer && /never paid|new payees?|first.?seen|not (?:been )?paid before|unknown payees?/.test(x)) {
      return needWin((n) => (n === 90 ? 'f.out_new_sum_90m' : `f.out_new_sum_${n}m`));
    }
    if (out4) return needWin((n) => (n === 30 && incl ? 'f.out_sum_30m_inc' : `f.out_sum_${n}m`));
    if (N !== null && (transfer || cashout || card || bill || login)) return undef('history_sum');
    return null;
  }
  // ---- counts
  if (login && failed) {
    if (/device/.test(x) && !/customer/.test(x)) return needWin((n) => (n === 30 ? 'f.dev_fail_30m' : `f.dev_fail_${n}m`));
    return needWin((n) => (n === 25 ? 'f.failed_25m' : `f.failed_logins_${n}m`));
  }
  if (card && !out4) {
    if (/\bsmall\b/.test(x) || (ctx.length > cmps.length && ctx.some((c) => c.op === 'lte' && c.value === 100))) {
      return needWin((n) => (n === 10 ? 'f.small_card_10m' : `f.small_card_${n}m`));
    }
    return needWin(
      (n) => (({ 5: 'f.card_cnt_5m', 10: 'f.card_count_10m', 15: 'f.card_txn_15m', 30: 'f.card_30m' }) as Record<number, string>)[n] ?? `f.card_${n}m`,
    );
  }
  if (bill && !out4 && !transfer && !cashout) return needWin((n) => (n === 20 ? 'f.bills_20m' : `f.bills_${n}m`));
  if (device && (transfer || cashout) && !out4 && /10000|large|big/.test(x + ' ' + ctx.map((c) => String(c.value)).join(' '))) {
    return needWin((n) => (n === 60 ? 'f.dev_big_60m' : `f.dev_big_${n}m`));
  }
  if (cashout && !out4 && !transfer) {
    return needWin((n) => {
      if (/customer/.test(x) && !/account/.test(x)) return n === 60 ? 'f.cash_count_60m' : `f.cash_count_${n}m`;
      if (/account/.test(x) && !/customer/.test(x)) return n === 10 ? 'f.cashouts_10m' : `f.cashouts_${n}m`;
      if (n === 60) return 'f.cash_count_60m';
      if (n === 10) return 'f.cashouts_10m';
      return `f.cashouts_${n}m`;
    });
  }
  if (out4) return needWin((n) => (n === 60 ? 'f.out_cnt_60m' : `f.out_count_${n}m`));
  return null;
}

interface Subject {
  fact: string;
  bool?: boolean; // a boolean fact (can be said without a comparator)
}

const EVENT_FIELD_TABLE: [RegExp, string][] = [
  [/(?:payee|counterparty|recipient)'?s? bank|bank of the (?:payee|counterparty)/, 'event.counterparty.bank'],
  [/(?:payee|counterparty|recipient)'?s? name|name of the (?:payee|counterparty)/, 'event.counterparty.name'],
  [/(?:payee|counterparty|recipient)'?s? account|(?:payee|counterparty) account|account of the (?:payee|counterparty)/, 'event.counterparty.account_id'],
  [/first.?seen/, 'event.counterparty.first_seen'],
  [/(?:beneficiary|saved payee)'?s? bank/, 'event.beneficiary.bank'],
  [/(?:beneficiary|saved payee)'?s? name/, 'event.beneficiary.name'],
  [/(?:beneficiary|saved payee)'?s? account|account (?:that was )?saved/, 'event.beneficiary.account_id'],
  [/merchant'?s? country|country of the merchant|merchant country/, 'event.merchant.country'],
  [/merchant'?s? category|merchant category|what the merchant sells|merchant sells|\bsells\b|kind of merchant|category of the merchant/, 'event.merchant.category'],
  [/\bmerchant\b/, 'event.merchant.id'],
  [/biller|kind of bill|bill'?s? (?:category|type)|type of bill|bill category|bill kind|bill (?:is )?for\b|paying an? .* bill/, 'event.biller_category'],
  [/\bagent\b/, 'event.agent_id'],
  [/entry mode|used online|used at a point of sale|point of sale|\bpos\b|\bonline\b|in person/, 'event.entry_mode'],
  [/source country|country the remittance|remittance (?:came )?from|sent from abroad|remittance.*country/, 'event.source_country'],
  [/who paid the salary|salary (?:source|payer)|paid the salary|source of the salary|salary (?:was )?paid by|paid by|salary (?:came )?from|\bsource\b/, 'event.source'],
  [/reset method|method .*reset|reset (?:was done )?(?:by|using|via)|\bmethod\b|how the password was reset/, 'event.method'],
  [/old device|previous device|device before|former device|device (?:the customer )?moved from/, 'event.old_device_id'],
  [/new device|device after|device (?:the customer )?(?:changed|moved) to/, 'event.new_device_id'],
  [/\bmemo\b|note (?:the customer )?wrote|text (?:the customer )?wrote/, 'event.memo'],
  [/\brail\b|sent (?:by|over|through|via)|payment rail|npsb|beftn|rtgs/, 'event.rail'],
  [/customer'?s id|customer id|customer identifier/, 'event.customer.id'],
  [/segment|elderly|student|salaried|expat|\bbusiness\b|general customer|\bgeneral\b/, 'event.customer.segment'],
  [/age band|\baged\b/, 'event.customer.age_band'],
  [/(?:usual|home) (?:city|district)|home geo/, 'event.customer.home_geo'],
  [/(?:login|log in|sign in).*(?:succe|work|fail)|success|(?:succe|fail).*(?:login|log in)/, 'event.success'],
  [/\bgeo\b|where the .*(?:was )?made|\bcity\b|district|location|\bplace\b|made (?:from|in)|happen(?:ed)? (?:in|at)|took place|located in|\bfrom\b/, 'event.geo'],
  [/\bdevice\b/, 'event.device_id'],
  [/verdict|analyst/, 'event.verdict'],
  [/\bref\b|refers to|earlier event/, 'event.ref_seq'],
  [/\bamount\b|\btaka\b/, 'event.amount'],
  [/\bcard\b/, 'event.card_id'],
  [/account (?:id|number)|source account|from account|\baccount\b/, 'event.account_id'],
];

function resolveSubject(x: string, cmps: CmpAtom[], ctx: CmpAtom[] = cmps): Subject | null {
    const cmp = cmps[0];
  const strVal = cmp !== undefined && (typeof cmp.value === 'string' || Array.isArray(cmp.value));
  // units swallowed by comparators ("180 days ago or more") still describe the subject
  x = `${x} ${ctx.map((c) => c.unit ?? '').join(' ')}`.trim();

  // ---- payee/counterparty built-ins
  if (
    /(?:payee|counterparty|recipient|beneficiary).*(?:confirmed|fraudster)|(?:confirmed|fraudster).*(?:payee|counterparty)|confirmed as a fraudster/.test(x)
  ) {
    return { fact: 'counterparty.confirmed_fraud', bool: true };
  }
  if (/(?:added|saved).*(?:payee|beneficiary)|beneficiary/.test(x) && /minutes?/.test(x) && !/different/.test(x)) {
    return { fact: 'counterparty.mins_since_beneficiary_add' };
  }
  if (/first paid|days ago.*(?:first|payee)|first.?seen.*days|days.*first.?seen/.test(x) && /days?/.test(x)) {
    return { fact: 'counterparty.first_seen_days' };
  }
  // ---- features first: windows and counts are unambiguous
  const feat = resolveFeature(x, cmps, ctx);
  if (feat) return { fact: feat };
  if (
    /(?:payee|counterparty|recipient)/.test(x) &&
    /\bnever\b|\bnew\b|first time|not paid|hasn't paid|has not paid|already paid|previously paid|paid (?:the|this|that) (?:payee|counterparty|recipient)|paid before|has paid|have paid|been paid|paid .* before/.test(x) &&
    !/\bbank\b|\bname\b|account number|'s account/.test(x)
  ) {
    return { fact: 'counterparty.is_new', bool: true };
  }
  // ---- built-ins
  if (/\bbalance\b/.test(x)) return { fact: 'account.balance' };
  if (/percent|%/.test(x)) return { fact: 'txn.amount_pct_of_monthly_avg' };
  if (/\bhour\b|o'clock|time of day/.test(x)) return { fact: 'txn.hour' };
  if (/(?:last|latest) (?:been )?active|inactive|\bactive\b|inactivity/.test(x) && /days?/.test(x)) {
    return { fact: 'event.customer.last_active_days' };
  }
  if (
    /account/.test(x) &&
    (/opened|account age|age of the (?:customer's )?account|days old|\bold\b/.test(x) || (/\bdays?\b/.test(x) && !/active|first paid/.test(x))) &&
    !/payee|counterparty/.test(x)
  ) {
    return { fact: 'event.customer.account_age_days' };
  }
  if (/average monthly|monthly average|avg monthly|monthly outgoing/.test(x)) return { fact: 'event.customer.avg_monthly_out' };

  // ---- the event type named as a field ("the event type is "TRANSFER""); its values are checked by the caller
  if (/\bevent type\b|\btype of (?:the )?event\b/.test(x) && strVal) return { fact: 'event.type' };

  // ---- event-type statements ("it's a transfer", "the event is a card payment")
  const typeStmt = /^(?:it(?:'s| is| was)|this is|the event (?:is|was)|the event type is|the transaction is)\s+(?:an?\s+)?(.+)$/.exec(x);
  if (typeStmt) {
    for (const [re] of EVENT_TYPE_WORDS) if (re.test(typeStmt[1])) return { fact: 'event.type' };
  }

  // ---- home geo
  if (/home (?:city|district|geo|location|town|area)|(?:customer's|their|his|her) home|from home|usual (?:city|district)|home geo/.test(x)) {
    if (strVal && /customer'?s (?:usual|home)|usual/.test(x) && !/geo is exactly|made (?:from|in)|where/.test(x)) {
      return { fact: 'event.customer.home_geo' };
    }
    if (!cmp || typeof cmp.value === 'boolean' || typeof cmp.value === 'number') return { fact: 'txn.geo_is_home', bool: true };
    return { fact: 'event.customer.home_geo' };
  }

  // ---- event fields
  for (const [re, fact] of EVENT_FIELD_TABLE) {
    if (re.test(x)) return { fact, bool: fact === 'event.success' };
  }
  for (const [re] of EVENT_TYPE_WORDS) if (re.test(x)) return { fact: 'event.type' };
  return null;
}

function mapBare(fact: string, bare: string): Json {
  if (fact === 'event.entry_mode' && /point of sale|pos/i.test(bare)) return 'POS';
  return mapEnumWord(bare) ?? bare;
}

function polarity(fact: string, x: string): boolean {
  switch (fact) {
    case 'counterparty.is_new': {
      if (/not (?:a )?new|isn't (?:a )?new|is not new/.test(x)) return false;
      if (/\bnever\b|first time|new payee|\bnew\b|not (?:been )?paid|hasn't paid|has not paid|haven't paid|have not paid/.test(x)) return true;
      if (/paid before|already paid|previously paid|has paid|have paid|been paid/.test(x)) return false;
      return true;
    }
    case 'counterparty.confirmed_fraud':
      return !/not (?:been )?confirmed|hasn't been confirmed|has not been confirmed|never confirmed|unconfirmed|not a (?:confirmed )?fraudster|isn't/.test(x);
    case 'txn.geo_is_home':
      return !/away from|outside|not (?:made )?(?:from|in|at)|other than|differs|different from|isn't|is not|far from/.test(x);
    case 'event.success':
      if (/unsuccess|not succe|did not succe|didn't succe|\bfail|\bnot\b/.test(x)) return false;
      return true;
  }
  return true;
}

function plainEnumValues(x: string): string[] {
  const out: string[] = [];
  for (const [re, code] of ENUM_WORDS) if (re.test(x) && !out.includes(code)) out.push(code);
  return out;
}

const NUMERIC_EVENT_FIELDS = new Set([
  'event.amount',
  'event.ref_seq',
  'event.customer.last_active_days',
  'event.customer.account_age_days',
  'event.customer.avg_monthly_out',
]);

/** Words that name a measurable quantity: a leaf about one the table lacks is a deliberately undefined quantity. */
const QUANTITY_EVIDENCE =
  /\b(?:score|scores|rating|risk|number of|how many|count of|total|sum of|average|largest|biggest|highest|lowest|smallest|maximum|minimum|ratio|percentage|percent)\b|\b(?:minutes?|days?|hours?|times|taka)\b/;

const NEGATION_CUE = /\b(?:not|never|neither|nor|none|unless|without|except|no)\b|n't\b/;
/** Wording whose negation is part of a documented reading (the polarity of a boolean fact, "failed" logins). */
const CONSUMED_NEGATION =
  /\b(?:has|have|had|is|are|was|were|did|does|do)(?:n't| not)\s+(?:been\s+)?(?:paid|succe\w*|successful)\b|\bnot (?:been )?paid before\b|\bnever paid\b|\bnever been paid\b|\bnot successful\b|\bnot succeed\b/g;
const PRONOUN_FILLER = new Set(
  'it its it\'s was were is are has had have been be being this that they he she there one ago the a an and or but also then so did do does done minutes minute mins min'.split(' '),
);

/** A clause with no subject of its own ("it was", "and they did"): its antecedent cannot be resolved here. */
function isPronounOnly(x: string): boolean {
  const words = x.replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
  return words.every((w) => PRONOUN_FILLER.has(w) || /^\d+$/.test(w));
}

const TYPE_RESIDUAL_FILLER = new Set(
  'it it\'s is was a an the event transaction type this that of being one kind as an'.split(' '),
);

class LeafResolver {
  warnings: string[] = [];
  /** Leaves read with full confidence (a known fact, every word accounted for). */
  confirmed: Condition[] = [];
  /** Leaves that read as undefined quantities (missing facts) and leaves whose wording was not understood. */
  undefinedLeaves: string[] = [];
  unsupportedLeaves: string[] = [];
  constructor(private m: Masker) {}

  /** Expand txt atoms back into text; collect cmp atoms in order. */
  private expand(text: string): { text: string; cmps: CmpAtom[]; conds: CondAtom[]; vals: Json[] } {
    const cmps: CmpAtom[] = [];
    const vals: Json[] = [];
    const conds: CondAtom[] = [];
    const seen = new Set<number>();
    const walk = (s: string): string =>
      s.replace(ANY_PH_RE, (_t, i: string) => {
        const idx = Number(i);
        const a = this.m.get(idx);
        if (a.k === 'txt') return walk(a.text);
        if (a.k === 'cmp') {
          if (!seen.has(idx)) {
            seen.add(idx);
            cmps.push(a);
          }
          return ' ';
        }
        if (a.k === 'cond') {
          conds.push(a);
          return ' ';
        }
        vals.push(a.value);
        return ' ';
      });
    return { text: walk(text), cmps, conds, vals };
  }

  /** The wording of this leaf cannot be turned into a rule with certainty: the whole rule becomes unsupported_syntax. */
  private reject(text: string, why: string): Condition {
    this.warnings.push(`${why}: "${text.trim()}"`);
    this.unsupportedLeaves.push(text.trim());
    return { fact: undef('unrecognised'), op: 'eq', value: null } as Condition;
  }

  resolve(raw: string): Condition {
    const before = this.unsupportedLeaves.length + this.undefinedLeaves.length;
    const c = this.resolveLeaf(raw);
    if ('fact' in c && this.unsupportedLeaves.length + this.undefinedLeaves.length === before && isKnownFact(c.fact)) this.confirmed.push(c);
    return c;
  }

  private resolveLeaf(raw: string): Condition {
    const ex = this.expand(raw);
    const { text, conds } = ex;
    if (conds.length) return conds[0].cond;
    let all = ex.cmps;
    if (all.length === 0 && ex.vals.length > 0) {
      // a quoted value with no stated comparison ("the remittance came from "MY"") is an equality
      all = [ex.vals.length === 1 ? { k: 'cmp', op: 'eq', value: ex.vals[0] } : { k: 'cmp', op: 'in', value: ex.vals }];
    }
    let cmps = all;
    // definitional thresholds (big transfer >= 10000, small card <= 100) belong to the feature's name
    if (cmps.length >= 2) {
      const xx = lc(text);
      const definitionIndex = all.findIndex((c) =>
        (/\bdevice\b/.test(xx) && c.op === 'gte' && c.value === 10000) ||
        (/\bcard\b/.test(xx) && c.op === 'lte' && c.value === 100),
      );
      if (definitionIndex >= 0) cmps = all.filter((_, index) => index !== definitionIndex);
    }
    const x = lc(text).replace(/\s+/g, ' ').trim();
    const cmp = cmps[0];

    if (cmp?.fact) return { fact: cmp.fact, op: cmp.op, value: cmp.value };

    // a clause that only says "it was ..." has no subject we can resolve: never guess (RL 1.7: every part is said)
    if (isPronounOnly(x)) return this.reject(text, 'pronoun-only condition');

    const subj = resolveSubject(x, cmps, all);
    if (!subj) {
      this.warnings.push(`unrecognised condition: "${text.trim()}"`);
      // a recognisable comparison about an undefined quantity reads as missing (RL §1.6 item 5);
      // text with no comparison at all is not a condition
      if (!cmp) throw unsupported(`cannot read condition: "${text.trim()}"`);
      // positive evidence of a quantity (a score, a count, a window, a unit) means "undefined"; anything else is wording we do not know
      if (cmp.unit || QUANTITY_EVIDENCE.test(x)) this.undefinedLeaves.push(text.trim());
      else this.unsupportedLeaves.push(text.trim());
      return { fact: undef('unrecognised'), op: cmp.op, value: cmp.value } as Condition;
    }

    // event.type is compared only with event types, never with a value that belongs to another field
    if (subj.fact === 'event.type') {
      if (cmp) {
        const v = cmp.bare ? mapBare(subj.fact, cmp.bare) : cmp.value;
        const vs = Array.isArray(v) ? v : [v];
        const okOp = cmp.op === 'eq' || cmp.op === 'neq' || cmp.op === 'in' || cmp.op === 'not_in';
        if (!okOp || vs.length === 0 || !vs.every((e) => typeof e === 'string' && EVENT_TYPE_CODES.includes(e))) {
          return this.reject(text, 'event type compared with something that is not an event type');
        }
      } else {
        // "it's a transfer sent by RTGS": everything besides the event type is another condition we would drop
        let rest = ' ' + x + ' ';
        for (const [re] of EVENT_TYPE_WORDS) rest = rest.replace(new RegExp(re.source, 'gi'), ' ');
        if (rest.replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).some((w) => w && !TYPE_RESIDUAL_FILLER.has(w))) {
          return this.reject(text, 'event type said together with other wording');
        }
      }
    }

    // a negation the chosen reading does not consume would silently turn the rule into its opposite
    if (!subj.bool && subj.fact !== 'event.success' && !cmp?.fact) {
      const scrubbed = x.replace(CONSUMED_NEGATION, ' ');
      if (NEGATION_CUE.test(scrubbed) && !(cmp && cmp.op === 'is_missing')) return this.reject(text, 'unconsumed negation');
    }

    if (
      cmp &&
      subj.fact.startsWith('event.') &&
      ['gt', 'gte', 'lt', 'lte'].includes(cmp.op) &&
      !NUMERIC_EVENT_FIELDS.has(subj.fact)
    ) {
      // a quantity about a non-numeric field ("device seen on 3 or more accounts") is not that field
      this.warnings.push(`undefined quantity: "${text.trim()}"`);
      this.undefinedLeaves.push(text.trim());
      return { fact: undef('unrecognised'), op: cmp.op, value: cmp.value } as Condition;
    }

    if (cmp) {
      const value = cmp.bare ? mapBare(subj.fact, cmp.bare) : cmp.value;
      return cmp.op === 'is_missing' ? { fact: subj.fact, op: 'is_missing' } : { fact: subj.fact, op: cmp.op, value };
    }

    if (subj.bool) return { fact: subj.fact, op: 'eq', value: polarity(subj.fact, x) };

    if (subj.fact === 'event.type') {
      for (const [re, code] of EVENT_TYPE_WORDS) if (re.test(x)) return { fact: 'event.type', op: 'eq', value: code };
    }
    let vals = plainEnumValues(x);
    if (subj.fact === 'event.rail') vals = vals.filter((v) => ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'].includes(v));
    if (subj.fact === 'event.entry_mode') vals = vals.filter((v) => v === 'ONLINE' || v === 'POS');
    if (subj.fact === 'event.verdict') vals = vals.filter((v) => v === 'FRAUD' || v === 'LEGIT');
    if (subj.fact === 'event.customer.segment') {
      vals = vals.filter((v) => ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'].includes(v));
    }
    if (vals.length === 1) return { fact: subj.fact, op: 'eq', value: vals[0] };
    if (vals.length > 1) return { fact: subj.fact, op: 'in', value: vals };
    throw unsupported(`no comparison in: "${text.trim()}"`);
  }
}

// ------------------------------------------------------------------ entry points

export interface CompiledText {
  when: Condition;
  then: { decision: Decision; reason: Reason; freeze: boolean };
  stop: boolean;
  warnings: string[];
}

export interface OutcomeParts {
  decision: Decision;
  reason: Reason;
  freeze: boolean;
  stop: boolean;
}

interface Internal extends CompiledText {
  undefinedLeaves: string[];
  unsupportedLeaves: string[];
}

function compileInternal(text: string, sink?: { outcome?: OutcomeParts; confirmed?: Condition[] }): Internal {
  const m = new Masker();
  let s = normalizeRuleText(text);
  s = maskQuotes(s, m);
  const out = extractOutcome(s);
  if (sink) sink.outcome = { decision: out.decision, reason: out.reason, freeze: out.freeze, stop: out.stop };
  let cond = maskDescriptive(out.rest, m);
  cond = maskComparators(cond, m);
  // "neither ... nor ..." is not a form of Rule Language 1.7 (not / either / both / all of / any one of are): never read it leaf by leaf
  if (/\b(?:neither|nor)\b/i.test(cond)) throw unsupported('"neither ... nor ..." is not an official connective');
  const resolver = new LeafResolver(m);
  if (sink) sink.confirmed = resolver.confirmed;
  const toks = lex(cond);
  let when: Condition;
  try {
    when = new Parser(toks, (t) => resolver.resolve(t)).parse();
  } catch (e) {
    if (e instanceof CompilationError) throw e;
    throw unsupported(`malformed condition structure: ${(e as Error).message}`);
  }
  return {
    when,
    then: { decision: out.decision, reason: out.reason, freeze: out.freeze },
    stop: out.stop,
    warnings: resolver.warnings,
    undefinedLeaves: resolver.undefinedLeaves,
    unsupportedLeaves: resolver.unsupportedLeaves,
  };
}

/** Legacy entry point: anything the parser reads, including undefined quantities, compiles; the rest throws. */
export function compileText(text: string): CompiledText {
  const { when, then, stop, warnings } = compileInternal(text);
  return { when, then, stop, warnings };
}

/**
 * Four-way classification of one rule text.
 *  ok                  the parser understood every part
 *  undefined_quantity  valid, but reads something the keyword table does not define: compiled with missing-fact semantics
 *  unsupported_syntax  plausible rule whose condition wording the parser cannot read; `outcome` is already authoritative
 *  malformed           not a rule (no decision / reason / stop statement, no condition)
 */
export type ClassifiedRule =
  | { kind: 'ok'; compiled: CompiledText }
  | { kind: 'undefined_quantity'; compiled: CompiledText; details: string[] }
  /** `confirmed`: leaves the parser read with confidence; a model-written rule must still contain every one of them. */
  | { kind: 'unsupported_syntax'; outcome: OutcomeParts; details: string[]; confirmed?: Condition[] }
  | { kind: 'malformed'; details: string[] };

export function classifyText(text: string): ClassifiedRule {
  const sink: { outcome?: OutcomeParts; confirmed?: Condition[] } = {};
  let c: Internal;
  try {
    c = compileInternal(text, sink);
  } catch (e) {
    if (e instanceof CompilationError && e.kind === 'unsupported_syntax' && sink.outcome) {
      return { kind: 'unsupported_syntax', outcome: sink.outcome, details: [e.message], confirmed: sink.confirmed ?? [] };
    }
    return { kind: 'malformed', details: [(e as Error).message] };
  }
  const compiled: CompiledText = { when: c.when, then: c.then, stop: c.stop, warnings: c.warnings };
  if (c.unsupportedLeaves.length) {
    return { kind: 'unsupported_syntax', outcome: { ...c.then, stop: c.stop }, details: c.unsupportedLeaves, confirmed: sink.confirmed ?? [] };
  }
  if (c.undefinedLeaves.length || hasUnknownFact(c.when)) {
    return { kind: 'undefined_quantity', compiled, details: c.undefinedLeaves };
  }
  return { kind: 'ok', compiled };
}

/** True when a condition reads a fact the table does not define (e.g. a window the table lacks). */
function hasUnknownFact(c: Condition): boolean {
  if ('all' in c) return c.all.some(hasUnknownFact);
  if ('any' in c) return c.any.some(hasUnknownFact);
  if ('not' in c) return hasUnknownFact(c.not);
  return !isKnownFact(c.fact);
}

export function compileRuleset(rs: JsonObject): CompiledRuleset {
  const rules = rs.rules as JsonObject[];
  const def = rs.default as { decision: Decision; reason: Reason };
  const out: CompiledRule[] = [];
  for (const r of rules) {
    if (r.enabled !== true) continue; // disabled rules are skipped completely
    let c: CompiledText;
    try {
      c = compileText(String(r.text));
    } catch (e) {
      // any rule that cannot be translated fails the whole ruleset: nothing partial is ever returned
      throw e instanceof CompilationError
        ? new CompilationError(e.message, String(r.id), e.kind)
        : new CompilationError(`rule ${String(r.id)}: ${(e as Error).message}`, String(r.id));
    }
    if (c.warnings.length && process.env.NW_DEBUG) console.warn(`[rule ${r.id}]`, c.warnings);
    out.push({ id: String(r.id), priority: r.priority as number, enabled: true, when: c.when, then: c.then, stop: c.stop });
  }
  return buildRuleset(String(rs.version), { decision: def.decision, reason: def.reason }, out);
}
