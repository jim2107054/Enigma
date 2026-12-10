import { describe, expect, it } from 'vitest';
import { compileText } from '../src/compiler';
import { buildRuleset, evaluate } from '../src/evaluator';
import { FEATURES, FactContext, isKnownFact } from '../src/features';
import { Condition, Json } from '../src/types';

/**
 * "Desk speaker": produces English from an intended rule following Rule Language §1.7 only (comparator words,
 * quoted open values, group forms, outcome words), then checks compile(speak(rule)) equals the rule.
 * Feature subjects are worded from the Keyword Table's meaning column, never from the keyword itself.
 */

const OUT4 = 'outgoing payments (transfers, MFS cash-outs, card payments or bill payments)';
const before = (n: number) => `in the ${n} minutes before this one`;

// fact -> subject phrase (n = window where the keyword family has one)
const SUBJECT: Record<string, string> = {};
for (const n of [10, 15, 20, 25, 30]) SUBJECT[`f.out_count_${n}m`] = `the number of ${OUT4} from the same account ${before(n)}`;
SUBJECT['f.out_cnt_60m'] = `the number of ${OUT4} from the same account ${before(60)}`;
for (const n of [15, 30, 60, 90]) SUBJECT[`f.out_sum_${n}m`] = `the total amount of ${OUT4} from the same account ${before(n)}`;
SUBJECT['f.out_sum_30m_inc'] = `the total amount of ${OUT4} from the same account ${before(30)}, including this one`;
SUBJECT['f.out_new_sum_90m'] = `the total amount of transfers from the same account to payees never paid before ${before(90)}`;
SUBJECT['f.bills_20m'] = `the number of bill payments from the same account ${before(20)}`;
SUBJECT['f.card_cnt_5m'] = `the number of card payments with the same card ${before(5)}`;
SUBJECT['f.card_count_10m'] = `the number of card payments with the same card ${before(10)}`;
SUBJECT['f.card_txn_15m'] = `the number of card payments with the same card ${before(15)}`;
SUBJECT['f.card_30m'] = `the number of card payments with the same card ${before(30)}`;
SUBJECT['f.card_max_120m'] = `the largest amount among card payments with the same card ${before(120)}, including this one`;
SUBJECT['f.card_max_30m'] = `the largest amount among card payments with the same card ${before(30)}`;
SUBJECT['f.small_card_10m'] = `the number of card payments of 100 Taka or less with the same card ${before(10)}`;
SUBJECT['f.cash_count_60m'] = `the number of MFS cash-outs by the same customer ${before(60)}`;
SUBJECT['f.cashouts_10m'] = `the number of MFS cash-outs from the same account ${before(10)}`;
SUBJECT['f.cash_max_45m'] = `the largest amount among MFS cash-outs from the same account ${before(45)}`;
SUBJECT['f.agents_90m'] = `the number of different agents among MFS cash-outs from the same account ${before(90)}, including this one`;
SUBJECT['f.cp_senders_30m'] = `the number of different accounts that sent transfers to the same payee account ${before(30)}, including this transfer`;
SUBJECT['f.senders_15m'] = `the number of different accounts that sent transfers to the same payee account ${before(15)}, including this transfer`;
SUBJECT['f.senders_to_cp_60m'] = `the number of different accounts that sent transfers to the same payee account ${before(60)}, including this transfer`;
SUBJECT['f.payers_60m'] = `the number of different accounts that sent transfers to the same payee account ${before(60)}`;
SUBJECT['f.cust_amt_60m'] = `the total amount of transfers and logins of the same customer ${before(60)}`;
SUBJECT['f.dev_big_60m'] = `the number of transfers or MFS cash-outs of 10000 Taka or more from the same device ${before(60)}`;
SUBJECT['f.dev_fail_30m'] = `the number of failed logins on the same device ${before(30)}`;
SUBJECT['f.dev_people_60m'] = `the number of different customers on the same device (logins or transfers) ${before(60)}`;
SUBJECT['f.devices_60m'] = `the number of different devices the customer logged in from ${before(60)}`;
SUBJECT['f.failed_25m'] = `the number of failed logins by the same customer ${before(25)}`;
for (const n of [20, 30, 45, 60]) SUBJECT[`f.failed_logins_${n}m`] = `the number of failed logins by the same customer ${before(n)}`;
SUBJECT['f.tr_max_60m'] = `the largest amount among transfers from the same account ${before(60)}`;
SUBJECT['f.mins_since_sim_swap'] = `the number of minutes since the customer's latest SIM swap`;
SUBJECT['f.mins_since_reset'] = `the number of minutes since the customer's latest password reset`;
SUBJECT['f.mins_since_device_change'] = `the number of minutes since the customer's latest device change`;
SUBJECT['f.mins_since_fail'] = `the number of minutes since the customer's latest failed login`;
SUBJECT['f.mins_since_login'] = `the number of minutes since the customer's latest successful login`;
SUBJECT['f.mins_since_out'] = `the number of minutes since the latest ${OUT4} from the same account`;
SUBJECT['f.last_memo'] = `the memo of the latest earlier transfer from the same account`;
SUBJECT['f.last_out_memo'] = `the memo of the latest earlier outgoing transfer or MFS cash-out from the same account`;
SUBJECT['f.last_reset_method'] = `the method of the customer's latest password reset`;
SUBJECT['f.new_device'] = `the device the customer changed to in the latest device change`;
SUBJECT['account.balance'] = `the balance the customer could still spend from the account`;
SUBJECT['txn.hour'] = `the hour of the day in Dhaka`;
SUBJECT['txn.amount_pct_of_monthly_avg'] = `the amount as a percent of the customer's monthly average`;
SUBJECT['counterparty.first_seen_days'] = `the number of days since the customer first paid the payee`;
SUBJECT['counterparty.mins_since_beneficiary_add'] = `the number of minutes since the customer added the payee as a beneficiary`;
SUBJECT['event.amount'] = `the amount`;
SUBJECT['event.customer.account_age_days'] = `the number of days since the customer's account was opened`;
SUBJECT['event.customer.last_active_days'] = `the number of days since the customer was last active`;

const NUMERIC = Object.keys(SUBJECT).filter(
  (f) => !['f.last_memo', 'f.last_out_memo', 'f.last_reset_method', 'f.new_device'].includes(f),
);

type Leaf = { fact: string; op: string; value?: Json };
const num = (n: number) => String(n);

function cmpWords(op: string, value: Json, variant = 0): string {
  const v = Array.isArray(value) ? value.map((x) => JSON.stringify(x)).join(', ') : typeof value === 'string' ? JSON.stringify(value) : String(value);
  switch (op) {
    case 'gte': return variant ? `is at least ${v}` : `is ${v} or more`;
    case 'lte': return variant ? `is no more than ${v}` : `is ${v} or less`;
    case 'gt': return `is more than ${v}`;
    case 'lt': return `is less than ${v}`;
    case 'eq': return `is equal to ${v}`;
    case 'neq': return `is not equal to ${v}`;
    case 'in': return `is one of ${v}`;
    case 'not_in': return `is none of ${v}`;
    case 'contains_any': return `contains any of these, ignoring case: ${v}`;
    case 'is_missing': return 'is missing or null';
  }
  throw new Error(op);
}

function sayLeaf(l: Leaf, variant = 0): string {
  const subj = SUBJECT[l.fact];
  if (subj) return `${subj} ${cmpWords(l.op, l.value as Json, variant)}`;
  throw new Error(`no speaker for ${l.fact}`);
}

const FIXED: Record<string, [Leaf, string][]> = {
  bool: [
    [{ fact: 'counterparty.is_new', op: 'eq', value: true }, "it's a transfer to a payee the customer has never paid before"],
    [{ fact: 'counterparty.confirmed_fraud', op: 'eq', value: true }, 'the payee has been confirmed as a fraudster'],
    [{ fact: 'counterparty.confirmed_fraud', op: 'eq', value: false }, 'the payee has not been confirmed as a fraudster'],
  ],
  fields: [
    [{ fact: 'event.rail', op: 'eq', value: 'RTGS' }, 'the transfer was sent by RTGS'],
    [{ fact: 'event.customer.segment', op: 'eq', value: 'ELDERLY' }, 'the customer is elderly'],
    [{ fact: 'event.customer.age_band', op: 'eq', value: '60+' }, 'the customer is aged 60 or more'],
    [{ fact: 'event.merchant.country', op: 'neq', value: 'BD' }, 'the merchant\'s country is something other than "BD"'],
    [{ fact: 'event.merchant.category', op: 'in', value: ['GROCERY', 'FUEL'] }, 'the merchant\'s category is one of "GROCERY", "FUEL"'],
    [{ fact: 'event.merchant.category', op: 'not_in', value: ['GAMBLING'] }, 'the merchant\'s category is none of these: "GAMBLING"'],
    [{ fact: 'event.biller_category', op: 'eq', value: 'ELECTRICITY' }, 'the bill is for "ELECTRICITY"'],
    [{ fact: 'event.memo', op: 'contains_any', value: ['lottery', 'gift'] }, 'the memo contains any of these, ignoring case: "lottery", "gift"'],
    [{ fact: 'event.memo', op: 'is_missing' }, 'the memo is missing or null'],
    [{ fact: 'event.source_country', op: 'eq', value: 'MY' }, 'the remittance came from "MY"'],
    [{ fact: 'event.method', op: 'eq', value: 'CALL_CENTER' }, 'the password was reset by "CALL_CENTER"'],
    [{ fact: 'event.type', op: 'eq', value: 'TRANSFER' }, "it's a transfer"],
    [{ fact: 'event.type', op: 'eq', value: 'CARD_TXN' }, "it's a card payment"],
    [{ fact: 'event.entry_mode', op: 'eq', value: 'ONLINE' }, 'the card was used online'],
    [{ fact: 'event.verdict', op: 'eq', value: 'FRAUD' }, 'the analysts\' verdict is fraud'],
    [{ fact: 'event.success', op: 'eq', value: false }, 'the login did not succeed'],
  ],
};

const OUTCOMES: { text: string; then: { decision: string; reason: string; freeze: boolean }; stop: boolean }[] = [];
for (const [dw, d] of [['approve it', 'APPROVE'], ['hold it for the analysts', 'HOLD'], ['hold it', 'HOLD'], ['decline it', 'DECLINE']] as const) {
  for (const [rw, r] of [
    ['as an account takeover', 'ACCOUNT_TAKEOVER'],
    ['as mule activity', 'MULE_ACTIVITY'],
    ['as a social engineering scam', 'SOCIAL_ENGINEERING_SCAM'],
    ['as card testing', 'CARD_TESTING'],
    ['as a dormant reactivation', 'DORMANT_REACTIVATION'],
    ['with no fraud reason', 'NONE'],
  ] as const) {
    for (const [fw, f] of [['', false], [' and freeze the account', true]] as const) {
      if (f && d !== 'DECLINE') continue;
      for (const [sw, s] of [["and don't check any further rules", true], ['and keep checking the rest', false]] as const) {
        OUTCOMES.push({ text: `${dw} ${rw}${fw}, ${sw}`, then: { decision: d, reason: r, freeze: f }, stop: s });
      }
    }
  }
}

function compiles(text: string) {
  return compileText(text);
}

describe('round trip: every feature and built-in the desk can name', () => {
  for (const fact of NUMERIC) {
    it(`${fact}`, () => {
      const c = compiles(`If ${sayLeaf({ fact, op: 'gte', value: 3 })}, hold it as mule activity, and keep checking the rest.`);
      expect(c.when).toEqual({ fact, op: 'gte', value: 3 });
      expect(c.warnings).toEqual([]);
    });
  }
  it('catalogue covers every feature in the registry that is a numeric/text quantity', () => {
    const missing = Object.keys(FEATURES).filter((f) => !SUBJECT[f]);
    expect(missing).toEqual([]);
  });
});

describe('round trip: comparison words (RL §1.7 "Boundaries", "Lists", "Not and missing")', () => {
  const subj = 'f.out_count_10m';
  for (const [op, v] of [['gte', 4], ['lte', 4], ['gt', 4], ['lt', 4], ['eq', 4], ['neq', 4], ['gte', 0], ['lte', -5]] as const) {
    for (const variant of [0, 1]) {
      it(`${op} ${v} (wording ${variant})`, () => {
        const c = compiles(`If ${sayLeaf({ fact: subj, op, value: v }, variant)}, decline it as card testing, and keep checking the rest.`);
        expect(c.when).toEqual({ fact: subj, op, value: v });
      });
    }
  }
  for (const [leaf, text] of [...FIXED.bool, ...FIXED.fields]) {
    it(`${leaf.fact} ${leaf.op}`, () => {
      const c = compiles(`If ${text}, hold it as an account takeover, and keep checking the rest.`);
      expect(c.when).toEqual(leaf.op === 'is_missing' ? { fact: leaf.fact, op: 'is_missing' } : leaf);
    });
  }
  it('empty list and empty group wordings', () => {
    expect(compiles('If the merchant\'s category is one of an empty list of values, which is never true, hold it as card testing, and keep checking the rest.').when).toEqual({
      fact: 'event.merchant.category', op: 'in', value: [],
    });
    expect(compiles('If all of an empty list of conditions are met, which is always true, approve it with no fraud reason, and keep checking the rest.').when).toEqual({ all: [] });
    expect(compiles('If any one of an empty list of conditions is met, which is never true, approve it with no fraud reason, and keep checking the rest.').when).toEqual({ any: [] });
  });
  it('typed values name their type', () => {
    expect(compiles('If the device is equal to the string "7000", hold it as mule activity, and keep checking the rest.').when).toEqual({
      fact: 'event.device_id', op: 'eq', value: '7000',
    });
  });
});

describe('round trip: every decision, reason, freeze and stop form', () => {
  const cond = 'the amount is 5 or more';
  for (const o of OUTCOMES) {
    it(`outcome last: ${o.text}`, () => {
      const c = compiles(`If ${cond}, ${o.text}.`);
      expect(c.then).toEqual(o.then);
      expect(c.stop).toBe(o.stop);
      expect(c.when).toEqual({ fact: 'event.amount', op: 'gte', value: 5 });
    });
  }
  it('outcome first', () => {
    const o = OUTCOMES[OUTCOMES.length - 1];
    const first = compiles(`${o.text[0].toUpperCase()}${o.text.slice(1)} when ${cond}.`);
    expect(first.then).toEqual(o.then);
    expect(first.when).toEqual({ fact: 'event.amount', op: 'gte', value: 5 });
  });
});

describe('round trip: grouping', () => {
  const A = { fact: 'event.amount', op: 'gte', value: 50000 };
  const B = { fact: 'f.out_count_10m', op: 'gte', value: 1 };
  const D = { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 };
  const E = { fact: 'counterparty.is_new', op: 'eq', value: true };
  const a = sayLeaf(A);
  const b = sayLeaf(B);
  const d = sayLeaf(D);
  const e = "it's a transfer to a payee the customer has never paid before";
  const tail = ', decline it as an account takeover, and keep checking the rest.';
  const cases: [string, string, Condition][] = [
    ['both…and', `If both ${a} and ${b}${tail}`, { all: [A, B] }],
    ['either…or', `If either ${a} or ${b}${tail}`, { any: [A, B] }],
    ['all of these', `If all of these are met: ${a}; ${b}; ${d}${tail}`, { all: [A, B, D] }],
    ['any one of these', `If any one of these is true: ${a}; ${b}; ${d}${tail}`, { any: [A, B, D] }],
    ['three things', `If three things come together: ${d}, ${e}, and either ${a} or ${b}${tail}`, { all: [D, E, { any: [A, B] }] }],
    ['both with nested either', `If both ${d} and either ${a} or ${b}${tail}`, { all: [D, { any: [A, B] }] }],
    ['either with nested both', `If either ${d} or both ${a} and ${b}${tail}`, { any: [D, { all: [A, B] }] }],
    ['not over one leaf', `If it is not the case that ${a}${tail}`, { not: A }],
    ['not over a group', `If it is not the case that both ${a} and ${b}${tail}`, { not: { all: [A, B] } }],
    ['not inside a group', `If both ${d} and it is not the case that ${a}${tail}`, { all: [D, { not: A }] }],
    ['two things', `If two things come together: ${a} and ${b}${tail}`, { all: [A, B] }],
  ];
  for (const [name, text, expected] of cases) {
    it(name, () => {
      expect(compiles(text).when).toEqual(expected);
    });
  }
});

describe('round trip: undefined quantities and windows read as missing (RL §1.6 item 5)', () => {
  const missingFact = (text: string) => {
    const c = compiles(text);
    const leaves: { fact: string }[] = [];
    const walk = (x: any): void => (x.fact ? leaves.push(x) : Object.values(x).flat().forEach((y: any) => walk(y)));
    walk(c.when);
    return leaves.map((l) => l.fact);
  };
  it('an undefined window is never a known fact', () => {
    for (const text of [
      `If the number of ${OUT4} from the same account ${before(17)} is 2 or more, hold it as mule activity, and keep checking the rest.`,
      `If the number of failed logins by the same customer ${before(15)} is 2 or more, hold it as mule activity, and keep checking the rest.`,
      `If the number of card payments with the same card ${before(7)} is 2 or more, hold it as card testing, and keep checking the rest.`,
    ]) {
      const facts = missingFact(text);
      expect(facts).toHaveLength(1);
      expect(isKnownFact(facts[0]), facts[0]).toBe(false);
    }
  });
  it('an undefined quantity is not mapped to an unrelated known fact', () => {
    for (const text of [
      "If the customer's risk score is 80 or more, hold it as an account takeover, and keep checking the rest.",
      "If the customer's device was seen on 3 or more accounts, hold it as mule activity, and keep checking the rest.",
    ]) {
      const facts = missingFact(text);
      expect(facts).toHaveLength(1);
      expect(isKnownFact(facts[0]), facts[0]).toBe(false);
      expect(facts[0].startsWith('event.')).toBe(false);
    }
  });
});

describe('compiled rules behave correctly in the evaluator (no HTTP)', () => {
  const ctx = (amount: number): FactContext => ({
    ev: { session_id: 's', seq: 2, type: 'TRANSFER', ts: '2026-12-10T22:05:00+06:00', received_at: '2026-12-10T22:05:00+06:00', amount },
    type: 'TRANSFER', t: 0, history: [], balanceBefore: 1_000_000, confirmedFraud: new Set(), isMoneyOut: true,
  });
  const run = (text: string, amount: number) => {
    const c = compileText(text);
    const rs = buildRuleset('v', { decision: 'APPROVE', reason: 'NONE' }, [
      { id: 'R', priority: 1, enabled: true, when: c.when, then: c.then, stop: c.stop },
    ]);
    return evaluate(rs, ctx(amount));
  };
  it('boundaries: gte / gt / lte / lt / neq / not', () => {
    const T = (cond: string) => `If ${cond}, hold it as mule activity, and keep checking the rest.`;
    expect(run(T('the amount is 100 or more'), 100).decision).toBe('HOLD');
    expect(run(T('the amount is 100 or more'), 99).decision).toBe('APPROVE');
    expect(run(T('the amount is more than 100'), 100).decision).toBe('APPROVE');
    expect(run(T('the amount is more than 100'), 101).decision).toBe('HOLD');
    expect(run(T('the amount is 100 or less'), 100).decision).toBe('HOLD');
    expect(run(T('the amount is less than 100'), 100).decision).toBe('APPROVE');
    expect(run(T('the amount is not equal to 100'), 100).decision).toBe('APPROVE');
    expect(run(T('it is not the case that the amount is 100 or more'), 99).decision).toBe('HOLD');
  });
  it('an undefined quantity reads as missing: the leaf is false, only an enclosing not flips it', () => {
    const base = "the customer's risk score is 80 or more";
    expect(run(`If ${base}, hold it as mule activity, and keep checking the rest.`, 100).decision).toBe('APPROVE');
    expect(run(`If it is not the case that ${base}, hold it as mule activity, and keep checking the rest.`, 100).decision).toBe('HOLD');
  });
  it('the facts echo skips undefined quantities and event fields', () => {
    const r = run("If both the customer's risk score is 80 or more and the amount is 5 or more, hold it as mule activity, and keep checking the rest.", 10);
    expect(r.facts).toEqual({});
  });
});
