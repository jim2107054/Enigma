/**
 * Evidence that a model-written rule is grounded in the English text it translates. A fact being allowed by the
 * schema is not evidence that the sentence talks about it: every fact the model uses needs words in the text that
 * name its concept, every number and quoted word of the text must be used, and negations must come from the text.
 */
import { Condition } from '../types';
import { eventTypeStated } from '../compiler';
import { MISSING_QUANTITY } from './facts';

/** Words (lower-case text) that must appear for a fact to belong in the rule. Every allowed fact has an entry (tested). */
const EVIDENCE: [RegExp, RegExp][] = [
  // ---- features
  [/^f\.agents_/, /\bagents?\b/],
  [/^f\.bills_/, /\bbills?\b/],
  [/^f\.(?:card_|small_card_)/, /\bcards?\b/],
  [/^f\.cash/, /cash-?\s?outs?|\bmfs\b/],
  [/^f\.(?:cp_senders_|senders_|payers_)/, /sender|\bsent\b|\bsend|payer|\bpaid\b|payee|transfer|accounts?/],
  [/^f\.tr_max_/, /transfer/],
  [/^f\.cust_amt_/, /transfer|log(?:ged|s)? ?in|login/],
  [/^f\.dev_|^f\.devices_/, /\bdevices?\b/],
  [/^f\.(?:failed_|mins_since_fail)/, /\bfail|unsuccess|did not succeed|didn't succeed|wrong password|rejected/],
  [/^f\.last_(?:out_)?memo$/, /\bmemo\b|\bnote\b|\btext\b/],
  [/^f\.(?:last_reset_method|mins_since_reset)$/, /\breset\b/],
  [/^f\.(?:mins_since_device_change|new_device)$/, /\bdevice/],
  [/^f\.mins_since_login$/, /log(?:ged|s)? ?in|login|sign(?:s|ed)?[- ]?in/],
  [/^f\.mins_since_sim_swap$/, /\bsim\b/],
  [/^f\.(?:mins_since_out|out_)/, /outgoing|payments?|transfer|cash-?\s?out|\bcards?\b|\bbills?\b|money out|\bsent\b|\bspent\b/],
  // ---- built-ins
  [/^account\.balance$/, /\bbalance\b/],
  [/^txn\.hour$/, /\bhour\b|clock|o'clock|time/],
  [/^txn\.geo_is_home$/, /\bhome\b|\busual\b/],
  [/^txn\.amount_pct_of_monthly_avg$/, /percent|%|average|monthly|\bavg\b/],
  [/^counterparty\.confirmed_fraud$/, /confirm|fraud/],
  [/^counterparty\.first_seen_days$/, /\bfirst\b|\bdays?\b/],
  [/^counterparty\.is_new$/, /payee|counterparty|recipient|beneficiary|\bnew\b|never|before/],
  [/^counterparty\.mins_since_beneficiary_add$/, /beneficiar|\badded\b|\bsaved\b|payee/],
  // ---- event fields
  [/^event\.amount$/, /amount|taka|\d/],
  [/^event\.account_id$/, /account/],
  [/^event\.customer\.id$/, /customer|\bid\b/],
  [/^event\.customer\.segment$/, /segment|elderly|student|salaried|expat|business|general|customers?/],
  [/^event\.customer\.age_band$/, /\bage|\baged\b|\d\d\+|\d\d-\d\d/],
  [/^event\.customer\.account_age_days$/, /account|opened|\bold\b|\bage\b/],
  [/^event\.customer\.last_active_days$/, /active|inactiv/],
  [/^event\.customer\.avg_monthly_out$/, /average|monthly|\bavg\b/],
  [/^event\.customer\.home_geo$/, /\bhome\b|\busual\b|city|district|geo/],
  [/^event\.geo$/, /\bgeo\b|city|district|location|\bplace\b|\bmade\b|happen|\bfrom\b|\bin\b/],
  [/^event\.device_id$/, /\bdevices?\b/],
  [/^event\.rail$/, /\brail\b|rtgs|npsb|beftn|internal|sent (?:by|over|through|via)/],
  [/^event\.memo$/, /\bmemo\b|\bnote\b|\btext\b|wrote/],
  [/^event\.counterparty\.account_id$/, /payee|counterparty|recipient|account/],
  [/^event\.counterparty\.bank$/, /\bbank\b/],
  [/^event\.counterparty\.name$/, /\bname\b/],
  [/^event\.counterparty\.first_seen$/, /\bfirst\b|\bnever\b|\bpaid\b|\bseen\b/],
  [/^event\.agent_id$/, /\bagent\b/],
  [/^event\.card_id$/, /\bcard\b/],
  [/^event\.merchant\.id$/, /\bmerchant\b/],
  [/^event\.merchant\.category$/, /merchant|categor|sells/],
  [/^event\.merchant\.country$/, /country|merchant/],
  [/^event\.entry_mode$/, /online|point of sale|\bpos\b|\bentry\b|in person/],
  [/^event\.biller_category$/, /\bbill|biller/],
  [/^event\.source$/, /source|salary|paid by|\bfrom\b/],
  [/^event\.source_country$/, /country|remittance|abroad|\bfrom\b/],
  [/^event\.success$/, /log(?:ged|s)? ?in|login|succe|fail|\bwork/],
  [/^event\.old_device_id$/, /\bdevice|\bold\b|previous|before/],
  [/^event\.new_device_id$/, /\bdevice|\bnew\b|after|changed|moved/],
  [/^event\.method$/, /method|\breset\b|\bby\b|\bvia\b|\busing\b/],
  [/^event\.beneficiary\./, /beneficiar|\bsaved\b|payee/],
  [/^event\.ref_seq$/, /\bref\b|refer|earlier|\bseq/],
  [/^event\.verdict$/, /verdict|fraud|legit|analyst/],
  [/^event\.type$/, /./], // checked separately: the type must be said
];

export function hasEvidenceRule(fact: string): boolean {
  return fact === MISSING_QUANTITY || EVIDENCE.some(([re]) => re.test(fact));
}

/** Numbers the table builds into a feature's definition ("big" device transfers, "small" card payments). */
const IMPLIED_NUMBERS: [RegExp, number][] = [
  [/^f\.dev_big_/, 10000],
  [/^f\.small_card_/, 100],
];

export function leavesOf(c: Condition): Extract<Condition, { fact: string }>[] {
  if ('all' in c) return c.all.flatMap(leavesOf);
  if ('any' in c) return c.any.flatMap(leavesOf);
  if ('not' in c) return leavesOf(c.not);
  return [c];
}

function countNodes(c: Condition, kind: 'not'): number {
  if ('all' in c) return c.all.reduce((n, k) => n + countNodes(k, kind), 0);
  if ('any' in c) return c.any.reduce((n, k) => n + countNodes(k, kind), 0);
  if ('not' in c) return 1 + countNodes(c.not, kind);
  return 0;
}

const STRICT_NEGATION = /\bit(?:'s| is) not the case that\b|\bsomething other than\b|\bis not equal to\b|\bdoes not equal\b|\bis none of\b|\bis different from\b/g;
const ANY_NEGATION = /\b(?:not|never|neither|nor|none|unless|without|except|other than|different from|no longer)\b|n't\b/;
const MISSING_EVIDENCE = /\b(?:risk|score|rating|ratio|number of|how many|count of|total|sum|average|largest|smallest|minutes?|days?|hours?)\b/;
const NUMERIC_BOUNDARIES = [
  ['gte', /\b(?:at least|no less than)\s+(?:the number\s+)?(-?\d+)\b|\b(-?\d+)\s+(?:taka\s+)?or more\b/gi],
  ['lte', /\b(?:at most|no more than)\s+(?:the number\s+)?(-?\d+)\b|\b(-?\d+)\s+(?:taka\s+)?or less\b/gi],
  ['gt', /\b(?:exceeds?|surpasses?|greater than|more than)\s+(?:the number\s+)?(-?\d+)\b/gi],
  ['lt', /\b(?:less than|fewer than)\s+(?:the number\s+)?(-?\d+)\b/gi],
  ['neq', /\b(?:is not equal to|does not equal|is something other than)\s+(?:the number\s+)?(-?\d+)\b/gi],
  ['eq', /\b(?:is equal to|equals?|is exactly)\s+(?:the number\s+)?(-?\d+)\b/gi],
] as const;

/** Associate recognizable number boundaries with their operators, consuming longer phrases first. */
function numericBoundaries(text: string): Map<number, Set<string>> {
  const boundaries = new Map<number, Set<string>>();
  for (const [op, pattern] of NUMERIC_BOUNDARIES) {
    text = text.replace(pattern, (_match, prefix, suffix) => {
      const value = Number(prefix ?? suffix);
      const ops = boundaries.get(value) ?? new Set<string>();
      ops.add(op);
      boundaries.set(value, ops);
      return ' ';
    });
  }
  return boundaries;
}

const scalarsOf = (leaves: ReturnType<typeof leavesOf>): (string | number | boolean | null)[] =>
  leaves.flatMap((l) => ('value' in l ? (Array.isArray(l.value) ? l.value : [l.value]) : [])) as (string | number | boolean | null)[];

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Throws (via `bad`) unless the rebuilt condition is supported by the text. `text` is the quote-normalised rule text.
 */
export function checkGrounding(
  when: Condition,
  text: string,
  confirmed: readonly Condition[],
  bad: (msg: string) => never,
): void {
  const stripped = text.replace(/"[^"]*"/g, ' ');
  const lower = stripped.toLowerCase();
  const leaves = leavesOf(when);
  const facts = leaves.map((l) => l.fact);

  // 1. every fact belongs to the sentence: words naming its concept, and its window if the name carries one
  for (const f of facts) {
    if (f === MISSING_QUANTITY) {
      if (!MISSING_EVIDENCE.test(lower)) bad('no undefined quantity is described');
      continue;
    }
    const rule = EVIDENCE.find(([re]) => re.test(f));
    if (!rule) bad(`no evidence rule for ${f}`);
    else if (!rule[1].test(lower)) bad(`${f} is not supported by the words of the rule text`);
    const w = /_(\d+)m(?:_inc)?$/.exec(f);
    if (w && !new RegExp(`(?<![\\d.])${w[1]}(?!\\d)`).test(text)) bad(`window of ${f} (${w[1]} minutes) is not in the rule text`);
  }

  // 2. nothing dropped: every quoted word and every number of the text is used by some leaf
  const scalars = scalarsOf(leaves);
  const quoted = [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]).filter((q) => q !== '');
  for (const q of quoted) if (!scalars.includes(q)) bad(`quoted "${q}" of the rule text is not used by any condition`);
  const nums = [...stripped.matchAll(/(?<![\w.\-+])(\d+)(?![\w])(?!\s+things)/g)].map((m) => Number(m[1]));
  for (const n of nums) {
    const used =
      scalars.some((v) => v === n || (typeof v === 'string' && new RegExp(`(?<!\\d)${n}(?!\\d)`).test(v))) ||
      facts.some((f) => new RegExp(`_${n}m(?:_inc)?$`).test(f)) ||
      (facts.includes(MISSING_QUANTITY) && new RegExp(`\\b${n}\\s+minutes?\\b`, 'i').test(stripped)) ||
      facts.some((f) => IMPLIED_NUMBERS.some(([re, v]) => re.test(f) && v === n));
    if (!used) bad(`the number ${n} of the rule text is not used by any condition`);
  }

  // 3. negation comes from the text: no invented negation, no dropped official one
  const negating =
    countNodes(when, 'not') + leaves.filter((l) => l.op === 'neq' || l.op === 'not_in').length;
  const strict = (lower.match(STRICT_NEGATION) ?? []).length;
  if (negating > 0 && !ANY_NEGATION.test(lower)) bad('the rule negates something the text does not negate');
  if (strict > negating) bad('a negation said in the rule text is missing from the rule');
  if (leaves.some((l) => l.op === 'is_missing') && !/\bmissing\b|\bnull\b|\babsent\b|\bnever\b|\bwithout\b|\bno\b/.test(lower)) {
    bad('is_missing is not said in the rule text');
  }

  const boundaries = numericBoundaries(stripped);
  for (const l of leaves) {
    if (typeof l.value !== 'number') continue;
    const ops = boundaries.get(l.value);
    if (ops && !ops.has(l.op)) bad(`comparison ${l.op} ${l.value} contradicts the boundary in the rule text`);
  }

  // 4. no extra conditions: the number of leaves is bounded by the connectives the sentence has
  const links = (lower.match(/\b(?:and|or|nor|both|either|all of|any)\b|[;,:]/g) ?? []).length;
  if (leaves.length > 2 + links) bad(`${leaves.length} conditions are more than the sentence can state`);

  // 5. event.type values must be stated types
  for (const l of leaves) {
    if (l.fact !== 'event.type' || !('value' in l)) continue;
    for (const v of Array.isArray(l.value) ? l.value : [l.value]) {
      if (typeof v !== 'string' || !eventTypeStated(v, text)) bad(`event type ${String(v)} is not named in the rule text`);
    }
  }

  // 6. leaves the deterministic parser read with confidence must be present unchanged
  for (const c of confirmed) {
    if (!('fact' in c)) continue;
    if (!leaves.some((l) => l.fact === c.fact && l.op === c.op && sameJson('value' in l ? l.value : null, 'value' in c ? c.value : null))) {
      bad(`a condition read deterministically (${c.fact} ${c.op}) is missing from the model's rule`);
    }
  }
}
