import { describe, expect, it } from 'vitest';
import { buildRuleset, evalCondition, evalLeaf, evaluate } from '../src/evaluator';
import { CompiledRule, Condition } from '../src/types';
import { FactContext } from '../src/features';

describe('leaf semantics (Rule Language §1.4)', () => {
  it('types are strict: booleans are not numbers, "1" is not 1', () => {
    expect(evalLeaf(true, 'eq', 1)).toBe(false);
    expect(evalLeaf(1, 'eq', true)).toBe(false);
    expect(evalLeaf('7000', 'eq', 7000)).toBe(false);
    expect(evalLeaf(true, 'gte', 0)).toBe(false);
    expect(evalLeaf(5, 'gt', 4)).toBe(true);
    expect(evalLeaf(5, 'lte', 5)).toBe(true);
  });
  it('missing / null / mistyped facts make every leaf false except is_missing, including neq and not_in', () => {
    for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any']) {
      expect(evalLeaf(undefined, op, op.includes('in') || op === 'contains_any' ? ['a'] : 1), op).toBe(false);
      expect(evalLeaf(null, op, op.includes('in') || op === 'contains_any' ? ['a'] : 1), op).toBe(false);
    }
    expect(evalLeaf(undefined, 'is_missing', undefined)).toBe(true);
    expect(evalLeaf(null, 'is_missing', undefined)).toBe(true);
    expect(evalLeaf(0, 'is_missing', undefined)).toBe(false);
    expect(evalLeaf('', 'is_missing', undefined)).toBe(false);
    expect(evalLeaf('x', 'neq', 5)).toBe(false); // type mismatch: false, not true
    expect(evalLeaf(5, 'neq', 6)).toBe(true);
  });
  it('in / not_in: element of another type never equals; empty list', () => {
    expect(evalLeaf(1, 'in', ['1', true])).toBe(false);
    expect(evalLeaf(1, 'not_in', ['1', true])).toBe(true);
    expect(evalLeaf('a', 'in', [])).toBe(false);
    expect(evalLeaf('a', 'not_in', [])).toBe(true);
  });
  it('contains_any: NFC + lower-case, substring, strings only, empty-string element matches any present string', () => {
    expect(evalLeaf('Send CASH now', 'contains_any', ['cash'])).toBe(true);
    expect(evalLeaf('Café', 'contains_any', ['café'])).toBe(true); // decomposed vs composed é
    expect(evalLeaf('abc', 'contains_any', [])).toBe(false);
    expect(evalLeaf('abc', 'contains_any', [''])).toBe(true);
    expect(evalLeaf('', 'contains_any', [''])).toBe(true);
    expect(evalLeaf(123, 'contains_any', ['1'])).toBe(false);
  });
  it('empty all is true, empty any is false, not flips a false leaf', () => {
    const get = () => undefined;
    expect(evalCondition({ all: [] }, get)).toBe(true);
    expect(evalCondition({ any: [] }, get)).toBe(false);
    expect(evalCondition({ not: { fact: 'x', op: 'neq', value: 1 } }, get)).toBe(true);
  });
});

const ctx = (): FactContext => ({
  ev: { session_id: 's', seq: 2, type: 'TRANSFER', ts: '2026-12-10T22:05:00+06:00', received_at: '2026-12-10T22:05:00+06:00', amount: 100 },
  type: 'TRANSFER',
  t: 0,
  history: [],
  balanceBefore: 500,
  confirmedFraud: new Set(),
  isMoneyOut: true,
});
const rule = (id: string, priority: number, decision: 'APPROVE' | 'HOLD' | 'DECLINE', reason: any, stop: boolean, when: Condition = { all: [] }, freeze = false, enabled = true): CompiledRule => ({
  id, priority, enabled, when, then: { decision, reason, freeze }, stop,
});

describe('rule ordering and outcomes', () => {
  const def = { decision: 'APPROVE' as const, reason: 'NONE' as const };
  it('orders by priority then id code point; skips disabled rules', () => {
    const rs = buildRuleset('v', def, [
      rule('b', 10, 'HOLD', 'MULE_ACTIVITY', false),
      rule('B', 10, 'HOLD', 'ACCOUNT_TAKEOVER', false),
      rule('a', 20, 'HOLD', 'CARD_TESTING', false),
      rule('z', 1, 'HOLD', 'MULE_ACTIVITY', false, { all: [] }, false, false),
    ]);
    expect(evaluate(rs, ctx()).matched).toEqual(['B', 'b', 'a']); // 'B' < 'b' in code point order; z is disabled
  });
  it('a matching stop rule ends evaluation; a non-matching stop rule has no effect', () => {
    const never: Condition = { any: [] };
    const rs = buildRuleset('v', def, [
      rule('r1', 1, 'HOLD', 'MULE_ACTIVITY', true, never),
      rule('r2', 2, 'HOLD', 'ACCOUNT_TAKEOVER', true),
      rule('r3', 3, 'DECLINE', 'CARD_TESTING', false),
    ]);
    const r = evaluate(rs, ctx());
    expect(r.matched).toEqual(['r2']);
    expect(r.decision).toBe('HOLD');
  });
  it('no match gives the default; several matches: most severe decision, every matched reason in evaluation order, freeze only if DECLINE', () => {
    const none = buildRuleset('v', { decision: 'HOLD', reason: 'MULE_ACTIVITY' }, [rule('r', 1, 'APPROVE', 'NONE', false, { any: [] })]);
    expect(evaluate(none, ctx())).toMatchObject({ decision: 'HOLD', reasons: ['MULE_ACTIVITY'], matched: [], freeze: false });
    const rs = buildRuleset('v', def, [
      rule('r1', 1, 'HOLD', 'ACCOUNT_TAKEOVER', false),
      rule('r2', 2, 'DECLINE', 'MULE_ACTIVITY', false, { all: [] }, true),
      rule('r3', 3, 'APPROVE', 'NONE', false),
      rule('r4', 4, 'DECLINE', 'MULE_ACTIVITY', false),
      rule('r5', 5, 'DECLINE', 'CARD_TESTING', false),
    ]);
    const r = evaluate(rs, ctx());
    expect(r).toMatchObject({ decision: 'DECLINE', reasons: ['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'CARD_TESTING'], matched: ['r1', 'r2', 'r3', 'r4', 'r5'], freeze: true });
    const first = evaluate(rs, ctx(), 'first');
    expect(first).toMatchObject({ decision: 'HOLD', reasons: ['ACCOUNT_TAKEOVER'], freeze: false });
  });
  it('facts list every table fact an enabled rule reads (not event.*, not disabled rules), null when missing', () => {
    const rs = buildRuleset('v', def, [
      rule('r1', 1, 'HOLD', 'NONE', false, { all: [{ fact: 'event.amount', op: 'gte', value: 1 }, { fact: 'f.mins_since_sim_swap', op: 'lte', value: 5 }, { fact: 'account.balance', op: 'gte', value: 1 }, { fact: 'f.not_in_table', op: 'gte', value: 1 }] }),
      rule('r2', 2, 'HOLD', 'NONE', false, { fact: 'f.out_count_10m', op: 'gte', value: 1 }, false, false),
    ]);
    expect(evaluate(rs, ctx()).facts).toEqual({ 'f.mins_since_sim_swap': null, 'account.balance': 500 });
  });
});
