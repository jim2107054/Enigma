import { describe, expect, it } from 'vitest';
import { compileText } from '../src/compiler';

const when = (t: string) => compileText(t).when;
const IF = (cond: string) => `Hold it as an account takeover and keep checking the rest if ${cond}.`;

describe('Rule Language §1.7 (Night 0)', () => {
  const R2_ATO02 = {
    all: [
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      { fact: 'counterparty.is_new', op: 'eq', value: true },
      {
        any: [
          { fact: 'event.amount', op: 'gte', value: 50000 },
          { fact: 'f.out_count_10m', op: 'gte', value: 1 },
        ],
      },
    ],
  };
  it('R-1 text compiles to the documented rule', () => {
    const c = compileText(
      "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    );
    expect(c.when).toEqual(R2_ATO02);
    expect(c.then).toEqual({ decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true });
    expect(c.stop).toBe(true);
  });
  it('R-2 ATO-02 (re-worded) compiles to the same rule', () => {
    const c = compileText(
      "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
    );
    expect(c.when).toEqual(R2_ATO02);
    expect(c.then).toEqual({ decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true });
    expect(c.stop).toBe(true);
  });
  it('R-2 ATO-03 compiles to the documented rule', () => {
    const c = compileText(
      'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
    );
    expect(c.when).toEqual({
      all: [
        { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      ],
    });
    expect(c.then).toEqual({ decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false });
    expect(c.stop).toBe(false);
  });
});

describe('outcomes', () => {
  it.each([
    ['approve it with no fraud reason and keep checking the rest', 'APPROVE', 'NONE', false, false],
    ['hold it for the analysts as mule activity and don\'t check any further rules', 'HOLD', 'MULE_ACTIVITY', false, true],
    ['decline it as a social engineering scam and freeze the account and keep checking the rest', 'DECLINE', 'SOCIAL_ENGINEERING_SCAM', true, false],
    ['decline it as card testing and keep checking the rest', 'DECLINE', 'CARD_TESTING', false, false],
    ['decline it as a dormant reactivation, freeze the account, and don\'t check any further rules', 'DECLINE', 'DORMANT_REACTIVATION', true, true],
  ])('%s', (out, decision, reason, freeze, stop) => {
    for (const text of [`If the amount is 1 or more, ${out}.`, `${out[0].toUpperCase()}${out.slice(1)} when the amount is 1 or more.`]) {
      const c = compileText(text);
      expect(c.then).toEqual({ decision, reason, freeze });
      expect(c.stop).toBe(stop);
      expect(c.when).toEqual({ fact: 'event.amount', op: 'gte', value: 1 });
    }
  });
});

describe('operators, types, missing', () => {
  it('boundary words', () => {
    expect(when(IF('the amount is at least 5 Taka'))).toEqual({ fact: 'event.amount', op: 'gte', value: 5 });
    expect(when(IF('the amount is 5 Taka or more'))).toEqual({ fact: 'event.amount', op: 'gte', value: 5 });
    expect(when(IF('the amount is more than 5 Taka'))).toEqual({ fact: 'event.amount', op: 'gt', value: 5 });
    expect(when(IF('the amount is less than 5 Taka'))).toEqual({ fact: 'event.amount', op: 'lt', value: 5 });
    expect(when(IF('the amount is no more than 5 Taka'))).toEqual({ fact: 'event.amount', op: 'lte', value: 5 });
    expect(when(IF('the amount is 5 Taka or less'))).toEqual({ fact: 'event.amount', op: 'lte', value: 5 });
    expect(when(IF('the amount is more than -5'))).toEqual({ fact: 'event.amount', op: 'gt', value: -5 });
  });
  it('typed values stay typed', () => {
    expect(when(IF('whether the payee is new equals the number 1'))).toEqual({ fact: 'counterparty.is_new', op: 'eq', value: 1 });
    expect(when(IF('the memo equals the string "7000"'))).toEqual({ fact: 'event.memo', op: 'eq', value: '7000' });
    expect(when(IF('the amount is something other than 5000'))).toEqual({ fact: 'event.amount', op: 'neq', value: 5000 });
  });
  it('lists', () => {
    expect(when(IF('the merchant\'s country is none of these: "BD"'))).toEqual({ fact: 'event.merchant.country', op: 'not_in', value: ['BD'] });
    expect(when(IF('the payee\'s bank is one of "A Bank", "B Bank", "C Bank"'))).toEqual({
      fact: 'event.counterparty.bank',
      op: 'in',
      value: ['A Bank', 'B Bank', 'C Bank'],
    });
    expect(when(IF('the memo contains any of these, ignoring case: "লোন", "Cash"'))).toEqual({
      fact: 'event.memo',
      op: 'contains_any',
      value: ['লোন', 'Cash'],
    });
    expect(when(IF('the merchant\'s category is one of an empty list of values, which is never true'))).toEqual({
      fact: 'event.merchant.category',
      op: 'in',
      value: [],
    });
  });
  it('missing, not, empty groups', () => {
    expect(when(IF("the minutes since the customer's latest SIM swap is missing or null"))).toEqual({ fact: 'f.mins_since_sim_swap', op: 'is_missing' });
    expect(when(IF('it is not the case that the amount is 5 Taka or more'))).toEqual({ not: { fact: 'event.amount', op: 'gte', value: 5 } });
    expect(when(IF('all of an empty list of conditions are met, which is always true'))).toEqual({ all: [] });
  });
});

describe('structure', () => {
  const A = { fact: 'event.amount', op: 'gte', value: 1 };
  const B = { fact: 'event.amount', op: 'lte', value: 9 };
  const C = { fact: 'event.rail', op: 'eq', value: 'RTGS' };
  it('both / either / all of these / any one of these / N things / not', () => {
    expect(when(IF('both the amount is 1 or more and the amount is 9 or less'))).toEqual({ all: [A, B] });
    expect(when(IF('either the amount is 1 or more or the amount is 9 or less'))).toEqual({ any: [A, B] });
    expect(when(IF('all of these: the amount is 1 or more; the amount is 9 or less; the transfer was sent by RTGS'))).toEqual({ all: [A, B, C] });
    expect(when(IF('any one of these is true: the amount is 1 or more, the amount is 9 or less, or the transfer was sent by RTGS'))).toEqual({ any: [A, B, C] });
    expect(when(IF('three things are true: the amount is 1 or more, the amount is 9 or less, and the transfer was sent by RTGS'))).toEqual({ all: [A, B, C] });
    expect(when(IF('it is not the case that either the amount is 1 or more or the amount is 9 or less'))).toEqual({ not: { any: [A, B] } });
    expect(when(IF('the amount is 1 or more, and either the amount is 9 or less or the transfer was sent by RTGS'))).toEqual({ all: [A, { any: [B, C] }] });
  });
});

describe('features (the irregular names)', () => {
  const f = (t: string, fact: string, op: string, value?: number) =>
    expect(when(IF(t))).toEqual(value === undefined ? { fact, op } : { fact, op, value });
  it('count families pick the right keyword per window', () => {
    f('the number of failed logins by the customer in the 25 minutes before this event is 1 or more', 'f.failed_25m', 'gte', 1);
    f('the number of failed logins by the customer in the 60 minutes before this event is 1 or more', 'f.failed_logins_60m', 'gte', 1);
    f('the number of failed logins by the customer in the 15 minutes before this event is 1 or more', 'f.failed_logins_15m', 'gte', 1); // undefined: reads missing
    f('the number of earlier card payments from the same card in the 5 minutes before this one is 3 or more', 'f.card_cnt_5m', 'gte', 3);
    f('the number of earlier card payments from the same card in the 10 minutes before this one is 3 or more', 'f.card_count_10m', 'gte', 3);
    f('the number of earlier card payments from the same card in the 15 minutes before this one is 3 or more', 'f.card_txn_15m', 'gte', 3);
    f('the number of earlier card payments from the same card in the 30 minutes before this one is 3 or more', 'f.card_30m', 'gte', 3);
    f('the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 60 minutes before this one is 5 or more', 'f.out_cnt_60m', 'gte', 5);
    f('the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 25 minutes before this one is 5 or more', 'f.out_count_25m', 'gte', 5);
  });
  it('"including this one" changes the keyword', () => {
    f('the number of different accounts that sent transfers to the same payee account in the 60 minutes before this one is 3 or more', 'f.payers_60m', 'gte', 3);
    f('the number of different accounts that sent transfers to the same payee account in the 60 minutes before this one, including this transfer, is 3 or more', 'f.senders_to_cp_60m', 'gte', 3);
    f('the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one is 9 or more', 'f.out_sum_30m', 'gte', 9);
    f('the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one, including this one, is 9 or more', 'f.out_sum_30m_inc', 'gte', 9);
  });
  it('minutes since / latest values / device', () => {
    f("the customer's password was reset 30 minutes ago or less", 'f.mins_since_reset', 'lte', 30);
    f("the customer's last failed login was 10 minutes ago or less", 'f.mins_since_fail', 'lte', 10);
    f("the customer's last successful login was 10 minutes ago or more", 'f.mins_since_login', 'gte', 10);
    f('the device the customer most recently changed to is missing or null', 'f.new_device', 'is_missing');
    f('the number of different customers who used the same device in the 60 minutes before this event is 2 or more', 'f.dev_people_60m', 'gte', 2);
    f('the number of transfers or MFS cash-outs from the same device with an amount of at least 10000 in the 60 minutes before this one is 3 or more', 'f.dev_big_60m', 'gte', 3);
    f('the number of earlier card payments of the same card whose amount is 100 or less in the 10 minutes before this one is 5 or more', 'f.small_card_10m', 'gte', 5);
  });
  it('a quantity the table does not define reads as an undefined (missing) fact', () => {
    const c = when(IF("the customer's risk score is 80 or more")) as { fact: string };
    expect(c.fact.startsWith('undefined.')).toBe(true);
  });
});

describe('sentence shapes', () => {
  it('outcome in separate sentences, condition without "if"', () => {
    const c = compileText(
      "The customer's SIM was swapped 60 minutes ago or less and the payee is one they have never paid before. Hold it for the analysts as an account takeover. Keep checking the rest.",
    );
    expect(c.when).toEqual({
      all: [
        { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
        { fact: 'counterparty.is_new', op: 'eq', value: true },
      ],
    });
    expect(c.then.decision).toBe('HOLD');
    expect(c.stop).toBe(false);
  });
  it('a leading "when" group with the outcome at the end', () => {
    const c = compileText(
      'When either the number of earlier card payments from the same card in the 5 minutes before this one is 3 or more or the number of earlier card payments from the same card in the 15 minutes before this one is 6 or more, and the merchant\'s country is something other than "BD", decline it as card testing. Don\'t check any further rules.',
    );
    expect(c.when).toEqual({
      all: [
        {
          any: [
            { fact: 'f.card_cnt_5m', op: 'gte', value: 3 },
            { fact: 'f.card_txn_15m', op: 'gte', value: 6 },
          ],
        },
        { fact: 'event.merchant.country', op: 'neq', value: 'BD' },
      ],
    });
    expect(c.stop).toBe(true);
  });
  it('"all of these hold:" is a marker, not the decision "hold"', () => {
    const c = compileText(
      'Decline it as a dormant reactivation, and freeze the account, and keep checking the rest, if all of these hold: the customer was last active 200 days ago or more; the amount is 60 percent or more of the customer\'s monthly average.',
    );
    expect(c.then).toEqual({ decision: 'DECLINE', reason: 'DORMANT_REACTIVATION', freeze: true });
    expect(c.when).toEqual({
      all: [
        { fact: 'event.customer.last_active_days', op: 'gte', value: 200 },
        { fact: 'txn.amount_pct_of_monthly_avg', op: 'gte', value: 60 },
      ],
    });
  });
  it('semicolons separate whole list items', () => {
    const c = compileText(
      'Hold it as a social engineering scam and keep checking the rest when any one of these is true: the memo contains any of these, ignoring case: "lottery", "gift"; the customer is aged 60 or more and the amount is 10000 Taka or more.',
    );
    expect(c.when).toEqual({
      any: [
        { fact: 'event.memo', op: 'contains_any', value: ['lottery', 'gift'] },
        {
          all: [
            { fact: 'event.customer.age_band', op: 'eq', value: '60+' },
            { fact: 'event.amount', op: 'gte', value: 10000 },
          ],
        },
      ],
    });
  });
});
