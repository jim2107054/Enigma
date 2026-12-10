/**
 * Semantic audit regressions: the parser must never confidently compile a sentence into a different rule.
 * A leaf is compiled deterministically only when every meaningful word is accounted for; otherwise the rule is
 * unsupported_syntax (model fallback or 422), never a rule with a dropped negation / condition / subject.
 */
import { describe, expect, it } from 'vitest';
import { classifyText } from '../src/compiler';

const OUT = ', hold it for the analysts as an account takeover, and keep checking the rest.';
const rule = (cond: string): string => `If ${cond}${OUT}`;
const compiled = (cond: string): any => {
  const c = classifyText(rule(cond));
  if (c.kind !== 'ok') throw new Error(`${cond}: expected ok, got ${c.kind} ${JSON.stringify((c as any).details)}`);
  return c.compiled.when;
};
const kind = (cond: string): string => classifyText(rule(cond)).kind;
const RTGS = { fact: 'event.rail', op: 'eq', value: 'RTGS' };

describe('previously misread conditions', () => {
  it('reads adding up as a sum and treats an unlisted transfer-only sum as missing', () => {
    expect(compiled('the account has made outgoing payments (transfers, MFS cash-outs, card payments or bill payments) adding up to 100000 Taka or more in the 30 minutes before this one')).toEqual({
      fact: 'f.out_sum_30m', op: 'gte', value: 100000,
    });
    expect(kind('the total amount of earlier transfers of the same account in the 30 minutes before this event is at least 1000 Taka')).toBe('undefined_quantity');
  });

  it('preserves quoted characters and reads the last successful sign-in', () => {
    expect(compiled('the memo is equal to "ভাড়া  O’Neil"')).toEqual({
      fact: 'event.memo', op: 'eq', value: 'ভাড়া  O’Neil',
    });
    expect(compiled('the full minutes since the last successful sign-in of the same customer are no more than 10')).toEqual({
      fact: 'f.mins_since_login', op: 'lte', value: 10,
    });
  });

  it('distinguishes a card-count threshold from a filter on each amount', () => {
    expect(compiled('the number of earlier card payments on the same card in the 10 minutes before this event is 100 or less')).toEqual({
      fact: 'f.card_count_10m', op: 'lte', value: 100,
    });
    expect(compiled('the number of card payments of 100 Taka or less on the same card in the 10 minutes before this event is 100 or less')).toEqual({
      fact: 'f.small_card_10m', op: 'lte', value: 100,
    });
  });
});

describe('negation is never dropped', () => {
  it('"was not sent by" is unsupported, never a positive equality', () => {
    expect(kind('the transfer was not sent by RTGS')).toBe('unsupported_syntax');
    expect(kind("the transfer wasn't sent by RTGS")).toBe('unsupported_syntax');
    expect(kind('the payee\'s bank is not "ABC Bank"')).toBe('unsupported_syntax');
    expect(kind('it is not a transfer')).toBe('unsupported_syntax');
    expect(kind('the balance is not less than 20000 Taka')).toBe('unsupported_syntax');
  });
  it('the official forms stay correct', () => {
    expect(compiled('the rail is something other than RTGS')).toEqual({ fact: 'event.rail', op: 'neq', value: 'RTGS' });
    expect(compiled('the payee\'s bank is not equal to "ABC Bank"')).toEqual({ fact: 'event.counterparty.bank', op: 'neq', value: 'ABC Bank' });
    expect(compiled('it is not the case that the transfer was sent by RTGS')).toEqual({ not: RTGS });
    expect(compiled('the geo is none of these: "Dhaka", "Khulna"')).toEqual({ fact: 'event.geo', op: 'not_in', value: ['Dhaka', 'Khulna'] });
  });
  it('negations that belong to a documented reading are untouched', () => {
    expect(compiled('it is a transfer to a payee this customer has never paid before')).toEqual({ fact: 'counterparty.is_new', op: 'eq', value: true });
    expect(compiled('the login did not succeed')).toEqual({ fact: 'event.success', op: 'eq', value: false });
    expect(compiled('the amount is no more than 5000 Taka')).toEqual({ fact: 'event.amount', op: 'lte', value: 5000 });
  });
});

describe('no condition is dropped from a clause', () => {
  it('"it is a transfer sent by RTGS" keeps its rail condition or is unsupported', () => {
    expect(kind('it is a transfer sent by RTGS')).toBe('unsupported_syntax');
  });
  it('the official "both ... and ..." form keeps both conditions', () => {
    expect(compiled('both it is a transfer and the transfer was sent by RTGS')).toEqual({
      all: [{ fact: 'event.type', op: 'eq', value: 'TRANSFER' }, RTGS],
    });
  });
  it('a plain event-type statement is still a type condition', () => {
    expect(compiled("it's a transfer")).toEqual({ fact: 'event.type', op: 'eq', value: 'TRANSFER' });
    expect(compiled('the event is a card payment')).toEqual({ fact: 'event.type', op: 'eq', value: 'CARD_TXN' });
  });
});

describe('values bind only to the field they belong to', () => {
  it('a quoted source never becomes an event.type value', () => {
    const r = classifyText(rule('the event is a salary credit whose source is "ACME Ltd"'));
    expect(r.kind).toBe('unsupported_syntax');
    expect(JSON.stringify(r)).not.toContain('"fact":"event.type","op":"eq","value":"ACME Ltd"');
  });
  it('event.type accepts only event types', () => {
    expect(compiled('the event type is "TRANSFER"')).toEqual({ fact: 'event.type', op: 'eq', value: 'TRANSFER' });
    expect(compiled('the event type is one of "LOGIN", "TRANSFER"')).toEqual({ fact: 'event.type', op: 'in', value: ['LOGIN', 'TRANSFER'] });
    expect(kind('the event type is "SWIFT"')).toBe('unsupported_syntax');
    expect(kind('the event type is something other than RTGS')).toBe('unsupported_syntax');
  });
  it('the salary source and the payee bank map to their own facts', () => {
    expect(compiled('the salary source is "ACME Ltd"')).toEqual({ fact: 'event.source', op: 'eq', value: 'ACME Ltd' });
    expect(compiled('the payee\'s bank is "ABC Bank"')).toEqual({ fact: 'event.counterparty.bank', op: 'eq', value: 'ABC Bank' });
  });
});

describe('password reset facts', () => {
  it('the method of the LAST reset is f.last_reset_method (not the current event\'s method)', () => {
    expect(compiled('the customer\'s last password reset was done by "CALL_CENTER"')).toEqual({ fact: 'f.last_reset_method', op: 'eq', value: 'CALL_CENTER' });
    expect(compiled('the latest password reset method was "SMS_OTP"')).toEqual({ fact: 'f.last_reset_method', op: 'eq', value: 'SMS_OTP' });
  });
  it('the current event\'s own method stays event.method', () => {
    expect(compiled('the password was reset by "CALL_CENTER"')).toEqual({ fact: 'event.method', op: 'eq', value: 'CALL_CENTER' });
  });
  it('reset recency is f.mins_since_reset', () => {
    expect(compiled("the customer's password was reset 30 minutes ago or less")).toEqual({ fact: 'f.mins_since_reset', op: 'lte', value: 30 });
  });
  it('a pronoun-only leaf is unsupported, never undefined.unrecognised', () => {
    const r = classifyText(rule('the customer\'s last password reset was done by "CALL_CENTER" and it was 30 minutes ago or less'));
    expect(r.kind).toBe('unsupported_syntax');
    // the confidently read half is carried along for the model's result to be checked against
    expect((r as any).confirmed).toEqual([{ fact: 'f.last_reset_method', op: 'eq', value: 'CALL_CENTER' }]);
    expect(kind('it was 30 minutes ago or less')).toBe('unsupported_syntax');
  });
});

describe('connectives', () => {
  it('"neither ... nor ..." is unsupported syntax, not an undefined quantity', () => {
    const r = classifyText(rule('neither the amount is 5000 Taka or more nor the transfer was sent by RTGS'));
    expect(r.kind).toBe('unsupported_syntax');
  });
  it('the official group forms are unchanged', () => {
    expect(compiled('both the amount is 5000 Taka or more and the transfer was sent by RTGS')).toEqual({ all: [{ fact: 'event.amount', op: 'gte', value: 5000 }, RTGS] });
    expect(compiled('either the amount is 5000 Taka or more or the transfer was sent by RTGS')).toEqual({ any: [{ fact: 'event.amount', op: 'gte', value: 5000 }, RTGS] });
    expect(compiled('all of these: the amount is 5000 Taka or more; the geo is "Dhaka"')).toEqual({ all: [{ fact: 'event.amount', op: 'gte', value: 5000 }, { fact: 'event.geo', op: 'eq', value: 'Dhaka' }] });
    expect(compiled('any one of these: the amount is 5000 Taka or more; the geo is "Dhaka"')).toEqual({ any: [{ fact: 'event.amount', op: 'gte', value: 5000 }, { fact: 'event.geo', op: 'eq', value: 'Dhaka' }] });
  });
});

describe('undefined quantities are still undefined quantities (RL 1.6 item 5)', () => {
  it('a risk score / unlisted window / unknown count read as missing facts', () => {
    expect(kind("the customer's risk score is 80 or more")).toBe('undefined_quantity');
    expect(kind('the number of failed logins by the same customer in the 15 minutes before this event is 1 or more')).toBe('undefined_quantity');
  });
});
