/** The model may only write conditions the English text supports: grounding of model output. */
import { describe, expect, it } from 'vitest';
import { classifyText } from '../src/compiler';
import { allowedFacts } from '../src/llm/facts';
import { hasEvidenceRule } from '../src/llm/grounding';
import { LlmRejection, validateModelRule } from '../src/llm/validate-output';
import { compiledOut, FakeLlm, makeLlmApp, UNSUP_OUTCOME } from './llm-helpers';
import { ev, rs, startEv } from './helpers';

const OUTCOME = { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false };
const DEV = 'If the number of different customers who logged in or sent transfers from the same device in the 60 minutes before this one is 2 or more, hold it for the analysts as an account takeover, and keep checking the rest.';
const DEV_WHEN = { fact: 'f.dev_people_60m', op: 'gte', value: 2 };

const run = (text: string, when: unknown, confirmed: any[] = []) =>
  validateModelRule({ status: 'compiled', explanation: '', rule: { when, ...OUTCOME } }, text, OUTCOME as any, text, confirmed);
const rejects = (fn: () => unknown, re?: RegExp) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(LlmRejection);
    if (re) expect((e as Error).message).toMatch(re);
    return;
  }
  throw new Error('expected a rejection');
};

describe('every allowed fact has grounding evidence rules', () => {
  it('no allowed fact slips through without one', () => {
    for (const f of allowedFacts()) expect(hasEvidenceRule(f), f).toBe(true);
  });
});

describe('model output must be grounded in the text', () => {
  it('accepts valid conditions the text supports', () => {
    expect(run(DEV, DEV_WHEN)).toEqual(DEV_WHEN);
    const t = 'If the customer\'s last password reset was done by "CALL_CENTER" and the password was reset 30 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.';
    expect(run(t, { all: [{ fact: 'f.last_reset_method', op: 'eq', value: 'CALL_CENTER' }, { fact: 'f.mins_since_reset', op: 'lte', value: 30 }] })).toBeTruthy();
    const neg = 'If it is not the case that the transfer was sent by RTGS, hold it for the analysts as an account takeover, and keep checking the rest.';
    expect(run(neg, { not: { fact: 'event.rail', op: 'eq', value: 'RTGS' } })).toBeTruthy();
    expect(run(neg, { fact: 'event.rail', op: 'neq', value: 'RTGS' })).toBeTruthy(); // not(eq) said as neq is the same rule
  });
  it('rejects an invented fact (allowed by the schema, but the sentence never talks about it)', () => {
    rejects(() => run(DEV, { all: [DEV_WHEN, { fact: 'account.balance', op: 'lt', value: 2 }] }), /balance/);
    rejects(() => run(DEV, { fact: 'f.mins_since_sim_swap', op: 'gte', value: 2 }), /sim/);
  });
  it('rejects a window the text does not carry', () => {
    rejects(() => run('If the number of different customers using the same device in the 45 minutes before this one is 2 or more, hold it for the analysts as an account takeover, and keep checking the rest.', DEV_WHEN), /60 minutes/);
  });
  it('rejects an unnecessary event.type condition', () => {
    const amount = 'If the transfer amount exceeds 1000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.';
    const type = { fact: 'event.type', op: 'eq', value: 'TRANSFER' };
    const amt = { fact: 'event.amount', op: 'gt', value: 1000 };
    expect(run(amount, amt)).toBeTruthy();
    rejects(() => run(amount, { all: [type, amt] }), /event\.type/);
    // "it is not the case that the transfer ..." does not SAY the event is a transfer either
    const notCase = 'If it is not the case that the transfer amount exceeds 1000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(notCase, { all: [type, { not: amt }] }), /event\.type/);
  });
  it('rejects a stated event type that names another type', () => {
    const t = "If it's a card payment and the amount exceeds 1000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.";
    expect(run(t, { all: [{ fact: 'event.type', op: 'eq', value: 'CARD_TXN' }, { fact: 'event.amount', op: 'gt', value: 1000 }] })).toBeTruthy();
    rejects(() => run(t, { all: [{ fact: 'event.type', op: 'eq', value: 'TRANSFER' }, { fact: 'event.amount', op: 'gt', value: 1000 }] }), /TRANSFER|event type/);
  });
  it('rejects a dropped condition (a number or quoted word of the text that nothing uses)', () => {
    const t = 'If the transfer amount exceeds 1000 Taka and the geo is "Dhaka", hold it for the analysts as an account takeover, and keep checking the rest.';
    const amt = { fact: 'event.amount', op: 'gt', value: 1000 };
    expect(run(t, { all: [amt, { fact: 'event.geo', op: 'eq', value: 'Dhaka' }] })).toBeTruthy();
    rejects(() => run(t, amt), /Dhaka/);
    const two = 'If the transfer amount exceeds 1000 Taka and the account balance is less than 500 Taka, hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(two, amt), /500/);
  });
  it('rejects a changed literal value', () => {
    const t = 'If the transfer amount exceeds 1000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(t, { fact: 'event.amount', op: 'gt', value: 10000 }));
    const q = 'If the memo contains any of these, ignoring case: "urgent", hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(q, { fact: 'event.memo', op: 'contains_any', value: ['urgently'] }));
  });
  it('rejects invented negation and dropped official negation', () => {
    const t = 'If the transfer amount exceeds 1000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(t, { not: { fact: 'event.amount', op: 'gt', value: 1000 } }), /negates/);
    rejects(() => run(t, { fact: 'event.amount', op: 'neq', value: 1000 }), /negates/);
    const neg = 'If it is not the case that the transfer was sent by RTGS, hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(neg, { fact: 'event.rail', op: 'eq', value: 'RTGS' }), /negation/);
    const other = 'If the rail is something other than RTGS, hold it for the analysts as an account takeover, and keep checking the rest.';
    rejects(() => run(other, { fact: 'event.rail', op: 'eq', value: 'RTGS' }), /negation/);
  });
  it('rejects a rule with more conditions than the sentence has parts', () => {
    const t = 'If the transfer amount exceeds 1000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.';
    const amt = { fact: 'event.amount', op: 'gt', value: 1000 };
    rejects(() => run(t, { all: [amt, amt, amt, amt, amt, amt, amt, amt] }), /more than the sentence/);
  });
  it('rejects a model rule that omits a leaf the parser read with confidence', () => {
    const t = 'If the customer\'s last password reset was done by "CALL_CENTER" and it was 30 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.';
    const cls = classifyText(t) as any;
    expect(cls.kind).toBe('unsupported_syntax');
    const m = { fact: 'f.mins_since_reset', op: 'lte', value: 30 };
    const method = { fact: 'f.last_reset_method', op: 'eq', value: 'CALL_CENTER' };
    expect(run(t, { all: [method, m] }, cls.confirmed)).toBeTruthy();
    rejects(() => run(t, m, cls.confirmed), /CALL_CENTER/);
    rejects(() => run(t, { all: [{ fact: 'event.method', op: 'eq', value: 'CALL_CENTER' }, m] }, cls.confirmed), /read deterministically/);
  });
});

describe('end to end: a model that invents a condition fails the ruleset (422), nothing partial', () => {
  const T = 'If the transfer amount exceeds 1000 Taka, hold it as mule activity, and keep checking the rest.';
  const start = (rules: unknown[]) => startEv('S-G', rs(rules as any));
  it('rejects an invented event.type and accepts the grounded rule', async () => {
    const bad = new FakeLlm(async () => compiledOut({ all: [{ fact: 'event.type', op: 'eq', value: 'TRANSFER' }, { fact: 'event.amount', op: 'gt', value: 1000 }] }));
    const a = makeLlmApp(bad);
    const r1 = await a.post(start([{ id: 'R-1', priority: 1, enabled: true, text: T }]));
    expect(r1.status).toBe(422);
    expect(r1.body).toEqual({ error: 'COMPILATION_FAILED' });
    const good = new FakeLlm(async () => compiledOut());
    const b = makeLlmApp(good);
    const r2 = await b.post(start([{ id: 'R-1', priority: 1, enabled: true, text: T }]));
    expect(r2.status).toBe(200);
  });
});
