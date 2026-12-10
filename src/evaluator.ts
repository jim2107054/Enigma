import { CompiledRule, CompiledRuleset, Condition, Decision, Json, Reason } from './types';
import { FactContext, isKnownFact, resolveFact } from './features';

const SEVERITY: Record<Decision, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

const isNum = (v: unknown): v is number | bigint => typeof v === 'number' || typeof v === 'bigint';

/** Strict JSON-type equality: booleans are not numbers, "1" is not 1. */
function strictEq(a: Json, b: Json): boolean {
  if (isNum(a) && isNum(b) && typeof a !== typeof b) return a >= b && a <= b;
  return typeof a === typeof b && a === b;
}

const norm = (s: string): string => s.normalize('NFC').toLowerCase();

/** Evaluate one leaf. `fact` is undefined when the fact is missing. */
export function evalLeaf(fact: Json | undefined, op: string, value: Json | undefined): boolean {
  const isMissing = fact === undefined || fact === null;
  if (op === 'is_missing') return isMissing;
  if (isMissing) return false;
  const f = fact as Json;
  switch (op) {
    case 'eq':
      return value !== undefined && value !== null && strictEq(f, value);
    case 'neq':
      return value !== undefined && value !== null && (typeof f === typeof value || (isNum(f) && isNum(value))) && !strictEq(f, value);
    case 'gt':
      return isNum(f) && isNum(value) && f > value;
    case 'gte':
      return isNum(f) && isNum(value) && f >= value;
    case 'lt':
      return isNum(f) && isNum(value) && f < value;
    case 'lte':
      return isNum(f) && isNum(value) && f <= value;
    case 'in':
      return Array.isArray(value) && value.some((x) => strictEq(f, x));
    case 'not_in':
      return Array.isArray(value) && !value.some((x) => strictEq(f, x));
    case 'contains_any': {
      if (typeof f !== 'string' || !Array.isArray(value)) return false;
      const hay = norm(f);
      return value.some((x) => typeof x === 'string' && hay.includes(norm(x)));
    }
  }
  return false;
}

export function evalCondition(c: Condition, get: (fact: string) => Json | undefined): boolean {
  if ('all' in c) return c.all.every((x) => evalCondition(x, get));
  if ('any' in c) return c.any.some((x) => evalCondition(x, get));
  if ('not' in c) return !evalCondition(c.not, get);
  return evalLeaf(get(c.fact), c.op, c.value);
}

function collectFacts(c: Condition, out: string[], seen: Set<string>): void {
  if ('all' in c) c.all.forEach((x) => collectFacts(x, out, seen));
  else if ('any' in c) c.any.forEach((x) => collectFacts(x, out, seen));
  else if ('not' in c) collectFacts(c.not, out, seen);
  else if (!seen.has(c.fact)) {
    seen.add(c.fact);
    out.push(c.fact);
  }
}

/** Compare by Unicode code point (not UTF-16 code unit, which misorders characters above U+FFFF). */
function cmpCodePoints(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0)!);
  const y = Array.from(b, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}

/** Order enabled rules by (priority, id code point) and list the facts they read. */
export function buildRuleset(
  version: string,
  def: { decision: Decision; reason: Reason },
  rules: CompiledRule[],
): CompiledRuleset {
  const ordered = rules
    .filter((r) => r.enabled)
    .sort((a, b) => a.priority - b.priority || cmpCodePoints(a.id, b.id));
  const names: string[] = [];
  const seen = new Set<string>();
  for (const r of ordered) collectFacts(r.when, names, seen);
  return { version, default: def, rules: ordered, factNames: names };
}

export interface EvalResult {
  decision: Decision;
  reasons: string[];
  matched: string[];
  freeze: boolean;
  facts: Record<string, Json>;
}

export type CombineMode = 'severity' | 'first';

export function evaluate(
  rs: CompiledRuleset,
  ctx: FactContext,
  mode: CombineMode = 'severity',
): EvalResult {
  const cache = new Map<string, Json | undefined>();
  const get = (name: string): Json | undefined => {
    if (!cache.has(name)) cache.set(name, resolveFact(name, ctx));
    return cache.get(name);
  };

  const matchedRules: CompiledRule[] = [];
  for (const r of rs.rules) {
    if (evalCondition(r.when, get)) {
      matchedRules.push(r);
      if (r.stop) break;
    }
  }

  // Facts: every table fact read by an enabled rule (event.* is not echoed), null when missing.
  const facts: Record<string, Json> = {};
  for (const n of rs.factNames) {
    if (n.startsWith('event.') || !isKnownFact(n)) continue;
    const v = get(n);
    facts[n] = v === undefined ? null : v;
  }

  if (matchedRules.length === 0) {
    return {
      decision: rs.default.decision,
      reasons: [rs.default.reason],
      matched: [],
      freeze: false,
      facts,
    };
  }

  let decision: Decision;
  let contributing: CompiledRule[];
  if (mode === 'first') {
    decision = matchedRules[0].then.decision;
    contributing = [matchedRules[0]];
  } else {
    decision = matchedRules.reduce<Decision>(
      (acc, r) => (SEVERITY[r.then.decision] > SEVERITY[acc] ? r.then.decision : acc),
      matchedRules[0].then.decision,
    );
    contributing = matchedRules; // reasons of every matched rule, in evaluation order
  }
  const reasons: string[] = [];
  for (const r of contributing) {
    if (r.then.reason !== 'NONE' && !reasons.includes(r.then.reason)) reasons.push(r.then.reason);
  }
  if (reasons.length === 0) reasons.push('NONE');

  const freeze = decision === 'DECLINE' && matchedRules.some((r) => r.then.decision === 'DECLINE' && r.then.freeze);
  return { decision, reasons, matched: matchedRules.map((r) => r.id), freeze, facts };
}
