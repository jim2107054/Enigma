/**
 * Local validation of a model-written rule. Nothing the model says is trusted: the result is rebuilt from
 * validated parts, the outcome must equal the deterministic extraction, and every literal must be in the text.
 */
import type { OutcomeParts } from '../compiler';
import { Condition, Json, Op } from '../types';
import { ENUM_FACTS, isAllowedFact } from './facts';
import { checkGrounding } from './grounding';
import { DECISIONS, MAX_NESTING, OPS, REASON_CODES } from './schema';

export class LlmRejection extends Error {
  constructor(
    readonly code:
      | 'cannot_compile'
      | 'malformed_output'
      | 'refusal'
      | 'incomplete'
      | 'timeout'
      | 'api_error'
      | 'outcome_mismatch'
      | 'invalid_rule'
      | 'budget_exhausted',
    message: string,
  ) {
    super(message);
    this.name = 'LlmRejection';
  }
}

const bad = (m: string): never => {
  throw new LlmRejection('invalid_rule', m);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function exactKeys(o: Record<string, unknown>, keys: string[], where: string): void {
  const k = Object.keys(o).sort();
  const want = [...keys].sort();
  if (k.length !== want.length || k.some((x, i) => x !== want[i])) bad(`${where}: keys must be exactly ${want.join(',')}`);
}

const SCALAR = (v: unknown): v is string | number | boolean =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isSafeInteger(v));

export interface TextContext {
  /** The rule text as received, and its quote-normalised form. */
  texts: string[];
}

const inText = (ctx: TextContext, needle: string): boolean => ctx.texts.some((t) => t.includes(needle));
const numberInText = (ctx: TextContext, n: number): boolean =>
  ctx.texts.some((t) => new RegExp(`(?<![\\d.])${String(n).replace('-', '\\-')}(?!\\d)`).test(t));

function checkScalar(fact: string, v: string | number | boolean, ctx: TextContext): void {
  if (typeof v === 'number') {
    if (!numberInText(ctx, v)) bad(`number ${v} does not appear in the rule text`);
  } else if (typeof v === 'string') {
    const dom = ENUM_FACTS[fact];
    if (dom) {
      if (!dom.includes(v)) bad(`"${v}" is not a published value of ${fact}`);
    } else if (!inText(ctx, v)) {
      bad(`string "${v}" does not appear in the rule text`);
    }
  }
}

/**
 * An event-type condition must be SAID ("it's a transfer", "the event is a card payment"). A noun used as a modifier
 * ("the transfer amount", "transfer fees") describes the amount, it is not a condition on the event type (Rule
 * Language §1.7: every part of the condition is said, and nothing else).
 */
const TYPE_WORD =
  '(?:transfers?|mfs|cash-?\\s?outs?|card|bills?|logins?|log in|sim|password|device|beneficiary|salary|remittances?|verdicts?|analyst|payments?)';
const TYPE_STATEMENT = new RegExp(
  `\\b(?:it(?:'s| is| was)|this (?:is|was)|the (?:event|transaction|payment)(?: type)? (?:is|was)|is of type|event type|of type)\\b(?:(?!\\bthe case\\b|\\bthat\\b)[^,.;]){0,40}?\\b${TYPE_WORD}`,
  'i',
);

function leaf(o: Record<string, unknown>, ctx: TextContext): Condition {
  exactKeys(o, ['fact', 'op', 'value'], 'leaf');
  const { fact, op, value } = o;
  if (typeof fact !== 'string' || !isAllowedFact(fact) || fact.startsWith('undefined.')) bad(`unknown fact ${String(fact)}`);
  if (typeof op !== 'string' || !(OPS as readonly string[]).includes(op)) bad(`unknown operator ${String(op)}`);
  const f = fact as string;
  const p = op as Op;
  if (f === 'event.type' && !ctx.texts.some((t) => TYPE_STATEMENT.test(t))) bad('event.type is not said in the rule text');
  switch (p) {
    case 'is_missing':
      if (value !== null) bad('is_missing takes a null value');
      return { fact: f, op: p };
    case 'eq':
    case 'neq':
      if (!SCALAR(value)) bad(`${p} needs a string, integer or boolean value`);
      checkScalar(f, value as string | number | boolean, ctx);
      return { fact: f, op: p, value: value as Json };
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) bad(`${p} needs an integer value`);
      checkScalar(f, value as number, ctx);
      return { fact: f, op: p, value: value as number };
    case 'in':
    case 'not_in':
    case 'contains_any': {
      if (!Array.isArray(value) || !value.every(SCALAR)) bad(`${p} needs an array of scalars`);
      const arr = value as (string | number | boolean)[];
      if (p === 'contains_any' && !arr.every((x) => typeof x === 'string')) bad('contains_any needs strings');
      for (const x of arr) {
        if (p === 'contains_any') {
          if (typeof x === 'string' && x !== '' && !inText(ctx, x)) bad(`string "${x}" does not appear in the rule text`);
        } else checkScalar(f, x, ctx);
      }
      return { fact: f, op: p, value: arr };
    }
  }
}

function cond(v: unknown, depth: number, ctx: TextContext): Condition {
  if (!isObj(v)) return bad('condition must be an object');
  if ('fact' in v) return leaf(v, ctx);
  if (depth > MAX_NESTING) bad(`nesting deeper than ${MAX_NESTING}`);
  if ('all' in v || 'any' in v) {
    const key = 'all' in v ? 'all' : 'any';
    exactKeys(v, [key], key);
    const arr = v[key];
    if (!Array.isArray(arr)) return bad(`${key} must be an array`);
    const kids = arr.map((c) => cond(c, depth + 1, ctx));
    return key === 'all' ? { all: kids } : { any: kids };
  }
  if ('not' in v) {
    exactKeys(v, ['not'], 'not');
    return { not: cond(v.not, depth + 1, ctx) };
  }
  return bad('condition is none of leaf / all / any / not');
}

/** Validate the parsed model output; returns the rebuilt condition. Throws LlmRejection. */
export function validateModelRule(
  raw: unknown,
  ruleText: string,
  outcome: OutcomeParts,
  normalisedText = ruleText,
  confirmed: readonly Condition[] = [],
): Condition {
  if (!isObj(raw)) throw new LlmRejection('malformed_output', 'output is not an object');
  exactKeys(raw, ['status', 'explanation', 'rule'], 'output');
  if (raw.status === 'cannot_compile') throw new LlmRejection('cannot_compile', 'model could not map the rule to the table');
  if (raw.status !== 'compiled' || !isObj(raw.rule)) throw new LlmRejection('malformed_output', 'status/rule mismatch');
  const r = raw.rule;
  exactKeys(r, ['when', 'decision', 'reason', 'freeze', 'stop'], 'rule');
  if (!(DECISIONS as readonly string[]).includes(r.decision as string)) bad('decision');
  if (!(REASON_CODES as readonly string[]).includes(r.reason as string)) bad('reason');
  if (typeof r.freeze !== 'boolean' || typeof r.stop !== 'boolean') bad('freeze/stop must be booleans');
  // the deterministic outcome extraction is authoritative: any difference rejects the whole ruleset
  if (r.decision !== outcome.decision || r.reason !== outcome.reason || r.freeze !== outcome.freeze || r.stop !== outcome.stop) {
    throw new LlmRejection('outcome_mismatch', 'model outcome differs from the deterministic outcome');
  }
  const when = cond(r.when, 1, { texts: [ruleText, normalisedText] });
  checkGrounding(when, normalisedText, confirmed, bad);
  return when;
}
