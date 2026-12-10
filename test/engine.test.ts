import { describe, expect, it, vi } from 'vitest';
import { C, ev, makeApp, rs, sleep, startEv, transfer, ts } from './helpers';

const HOLD_RULE = {
  id: 'R-H',
  priority: 10,
  text: 'If the amount is 1000 or more, hold it for the analysts as an account takeover, and keep checking the rest.',
};
const FREEZE_RULE = {
  id: 'R-F',
  priority: 5,
  text: "If the amount is 90000 or more, decline it as mule activity, freeze the account, and don't check any further rules.",
};

async function start(post: any, session: string, rules: any = rs([]), accounts?: any, extra: any = { gap_timeout_ms: 100 }) {
  const r = await post(startEv(session, rules, accounts, extra));
  expect(r.status).toBe(200);
  return r;
}

describe('validation', () => {
  it('rejects bad bodies with the documented codes', async () => {
    const { post } = makeApp();
    expect(await post('{not json')).toEqual({ status: 400, body: { error: 'MALFORMED_JSON' } });
    expect(await post('[1,2]')).toEqual({ status: 400, body: { error: 'MALFORMED_JSON' } });
    expect(await post('"str"')).toEqual({ status: 400, body: { error: 'MALFORMED_JSON' } });
    await start(post, 'V1');
    const base = () => transfer('V1', 2, 5, 5000);
    const bad = (mut: (e: any) => void, code: string, status = 400) => async () => {
      const e: any = base();
      mut(e);
      expect(await post(e)).toEqual({ status, body: { error: code } });
    };
    await bad((e) => delete e.amount, 'MISSING_FIELD')();
    await bad((e) => (e.amount = null), 'MISSING_FIELD')();
    await bad((e) => delete e.counterparty.first_seen, 'MISSING_FIELD')();
    await bad((e) => (e.amount = 0), 'INVALID_FIELD')();
    await bad((e) => (e.amount = -5), 'INVALID_FIELD')();
    await bad((e) => (e.amount = 12.5), 'INVALID_FIELD')();
    await bad((e) => (e.amount = '5000'), 'INVALID_FIELD')();
    await bad((e) => (e.amount = true), 'INVALID_FIELD')();
    await bad((e) => (e.rail = 'SWIFT'), 'INVALID_FIELD')();
    await bad((e) => (e.ts = '2026-12-10 22:05:00'), 'INVALID_FIELD')();
    await bad((e) => (e.ts = '2026-02-30T22:05:00+06:00'), 'INVALID_FIELD')();
    await bad((e) => (e.type = 'WIRE'), 'UNKNOWN_TYPE')();
    await bad((e) => (e.session_id = 'NOPE'), 'UNKNOWN_SESSION')();
    await bad((e) => (e.account_id = 'A-999'), 'UNKNOWN_ACCOUNT')();
    await bad((e) => ((e.rail = 'INTERNAL'), (e.counterparty.account_id = 'A-404')), 'UNKNOWN_ACCOUNT')();
    // invalid events never take their seq's turn: a valid seq 2 still processes straight away
    const ok = await post(base());
    expect(ok.status).toBe(200);
    expect(ok.body.decision).toBe('APPROVE');
  });

  it('ignores unknown extra fields', async () => {
    const { post } = makeApp();
    await start(post, 'V2');
    const r = await post({ ...transfer('V2', 2, 5, 100), surprise: { a: 1 } });
    expect(r.status).toBe(200);
  });

  it('ignores extras in replays, historical features and unrelated event fields', async () => {
    const { post } = makeApp();
    const text = 'If the number of earlier transfers or MFS cash-outs from the same device whose amounts are at least 10000 in the 60 minutes before this event is 1 or more, hold it as mule activity, and keep checking the rest.';
    const opening = startEv('V-extras', rs([{ id: 'R', priority: 1, text }]));
    const ack = await post(opening);
    expect(await post({ ...opening, config: { ...opening.config, unused: true } })).toEqual(ack);
    const payment = transfer('V-extras', 2, 5, 10000);
    const first = await post(payment);
    const counterparty = { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null, extra: 1 };
    expect(await post({ ...payment, extra: 1, counterparty })).toEqual(first);
    const cash = ev('V-extras', 3, 'MFS_CASHOUT', 6, {
      customer: C(), account_id: 'A-1', amount: 100, agent_id: 'AG-1', geo: 'Dhaka', device_id: 'D-1',
    });
    expect((await post(cash)).body).toMatchObject({ decision: 'APPROVE', facts: { 'f.dev_big_60m': null } });
    expect((await post(ev('V-extras', 4, 'SESSION_END', 7, { memo: 23 }))).body.decision).toBe('ACK');
  });

  it('rejects SESSION_START at a later seq and accepts a valid replacement at that seq', async () => {
    const { post } = makeApp();
    await start(post, 'V-restart');
    await post(transfer('V-restart', 2, 5, 100));
    expect(await post({ ...startEv('V-restart', rs([])), seq: 3 })).toEqual({ status: 400, body: { error: 'INVALID_FIELD' } });
    expect((await post(transfer('V-restart', 3, 6, 100))).body.balance_after).toBe(99800);
  });
});

describe('ledger failure and precision regressions', () => {
  it('returns an internal error without consuming the failed seq or debiting money', async () => {
    const { post, engine } = makeApp();
    await start(post, 'L-error');
    const fault = vi.spyOn(engine as unknown as { onMoneyOut: () => unknown }, 'onMoneyOut');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      fault.mockImplementationOnce(() => { throw new Error('forced money processing failure'); });
      const payment = transfer('L-error', 2, 5, 100);
      expect(await post(payment)).toEqual({ status: 500, body: { error: 'INTERNAL' } });
      expect((await post(payment)).body.balance_after).toBe(99900);
    } finally {
      fault.mockRestore();
      log.mockRestore();
    }
  });

  it('returns an exact JSON integer when safe inputs accumulate beyond Number.MAX_SAFE_INTEGER', async () => {
    const { app, post } = makeApp();
    const text = 'If the available balance is at least 9007199254740991 Taka, approve it with no fraud reason, and keep checking the rest.';
    await start(post, 'L-exact', rs([{ id: 'R', priority: 1, text }]), [
      { account_id: 'A-1', customer_id: 'C-1', balance: Number.MAX_SAFE_INTEGER },
    ]);
    const credit = await app.inject({ method: 'POST', url: '/decide', payload: ev('L-exact', 2, 'SALARY_CREDIT', 5, {
      customer: C(), account_id: 'A-1', amount: 2, source: 'Employer',
    }) });
    expect(credit.statusCode).toBe(200);
    expect(credit.body).toContain('"balance_after":9007199254740993');
    const decision = await app.inject({ method: 'POST', url: '/decide', payload: transfer('L-exact', 3, 6, 2) });
    expect(decision.statusCode).toBe(200);
    expect(decision.body).toContain('"account.balance":9007199254740993');
    expect(decision.json().balance_after).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('idempotency and ordering', () => {
  it('replays a duplicate byte-for-byte, even after the rules changed; mismatch is 409', async () => {
    const { post } = makeApp();
    await start(post, 'I1', rs([HOLD_RULE]));
    const t = transfer('I1', 2, 5, 2000);
    const first = await post(t);
    expect(first.body.decision).toBe('HOLD');
    await post(ev('I1', 3, 'RULES_UPDATE', 6, { rules: rs([]) }));
    const dup = await post({ ...t, received_at: ts(9) }); // network delay differs, same event
    expect(dup).toEqual(first);
    const bad = await post({ ...t, amount: 2001 });
    expect(bad).toEqual({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  });

  it('reorders out-of-order arrivals and answers both', async () => {
    const { post } = makeApp();
    await start(post, 'O1', rs([HOLD_RULE]), undefined, { gap_timeout_ms: 1500 });
    const [r3, r2] = await Promise.all([post(transfer('O1', 3, 6, 100)), (async () => { await sleep(20); return post(transfer('O1', 2, 5, 2000)); })()]);
    expect(r2.body.decision).toBe('HOLD');
    expect(r2.body.balance_after).toBe(98000);
    expect(r3.body.decision).toBe('APPROVE');
    expect(r3.body.balance_after).toBe(97900); // seq 2 was processed first
  });

  it('gives up a lost seq after the gap timeout, then answers its late copy with 409 STALE_SEQ', async () => {
    const { post } = makeApp();
    await start(post, 'G1', rs([]), undefined, { gap_timeout_ms: 150 });
    const t0 = Date.now();
    const r3 = await post(transfer('G1', 3, 6, 100)); // seq 2 never comes
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
    expect(r3.status).toBe(200);
    expect(r3.body.balance_after).toBe(99900);
    const late = await post(transfer('G1', 2, 5, 100));
    expect(late).toEqual({ status: 409, body: { error: 'STALE_SEQ' } });
    // the given-up event left no trace: next event sees only seq 3
    const r4 = await post(transfer('G1', 4, 7, 100));
    expect(r4.body.balance_after).toBe(99800);
  });

  it('a duplicate arriving while its first copy is still buffered shares the answer', async () => {
    const { post } = makeApp();
    await start(post, 'D1', rs([]), undefined, { gap_timeout_ms: 1500 });
    const t3 = transfer('D1', 3, 6, 100);
    const p1 = post(t3);
    const p2 = post(t3);
    await sleep(30);
    const r2 = await post(transfer('D1', 2, 5, 100));
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toEqual(b);
    expect(a.body.balance_after).toBe(99800);
    expect(r2.body.balance_after).toBe(99900);
  });

  it('isolates sessions', async () => {
    const { post } = makeApp();
    await start(post, 'S1', rs([]));
    await start(post, 'S2', rs([]));
    await post(transfer('S1', 2, 5, 50000));
    const r = await post(transfer('S2', 2, 5, 100));
    expect(r.body.balance_after).toBe(99900);
  });
});

describe('ledger', () => {
  it('hold reserves, FRAUD releases, LEGIT captures; repeats change nothing', async () => {
    const { post } = makeApp();
    await start(post, 'L1', rs([HOLD_RULE]));
    const h1 = await post(transfer('L1', 2, 5, 3000));
    expect(h1.body).toMatchObject({ decision: 'HOLD', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['R-H'], balance_after: 97000 });
    const h2 = await post(transfer('L1', 3, 6, 4000));
    expect(h2.body.balance_after).toBe(93000);
    await post(ev('L1', 4, 'ANALYST_VERDICT', 7, { ref_seq: 2, verdict: 'FRAUD' }));
    await post(ev('L1', 5, 'ANALYST_VERDICT', 8, { ref_seq: 3, verdict: 'LEGIT' }));
    await post(ev('L1', 6, 'ANALYST_VERDICT', 9, { ref_seq: 2, verdict: 'LEGIT' })); // already resolved
    await post(ev('L1', 7, 'ANALYST_VERDICT', 10, { ref_seq: 3, verdict: 'FRAUD' })); // already resolved
    await post(ev('L1', 8, 'ANALYST_VERDICT', 11, { ref_seq: 99, verdict: 'FRAUD' })); // never processed
    const r = await post(transfer('L1', 9, 12, 100));
    expect(r.body.balance_after).toBe(96000 - 100); // 100000 -4000 captured +0 (3000 released) -100
  });

  it('INTERNAL transfers credit the receiver on approve, and on LEGIT for a hold', async () => {
    const { post } = makeApp();
    const accounts = [
      { account_id: 'A-1', customer_id: 'C-1', balance: 100000 },
      { account_id: 'A-2', customer_id: 'C-2', balance: 1000 },
    ];
    await start(post, 'L2', rs([HOLD_RULE]), accounts);
    const internal = (seq: number, min: number, amount: number) =>
      transfer('L2', seq, min, amount, { rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'Byte City', name: 'x', first_seen: '2026-12-01' } });
    const a = await post(internal(2, 5, 500)); // approved
    expect(a.body.balance_after).toBe(99500);
    const h = await post(internal(3, 6, 2000)); // held: not credited yet
    expect(h.body.decision).toBe('HOLD');
    // A-2 spends from its own account: 1000 + 500 = 1500 available, so 1600 must be insufficient
    const c2 = (seq: number, amount: number, min: number) =>
      ev('L2', seq, 'TRANSFER', min, {
        customer: C('C-2'),
        account_id: 'A-2',
        amount,
        rail: 'NPSB',
        device_id: 'D-2',
        geo: 'Dhaka',
        counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null },
      });
    const poor = await post(c2(4, 1600, 7));
    expect(poor.body).toMatchObject({ decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [], balance_after: 1500 });
    await post(ev('L2', 5, 'ANALYST_VERDICT', 8, { ref_seq: 3, verdict: 'LEGIT' }));
    const rich = await post(c2(6, 1500, 9));
    expect(rich.body.balance_after).toBe(1500 + 2000 - 1500);
  });

  it('declines with freeze, then ACCOUNT_FROZEN; money in is still credited', async () => {
    const { post } = makeApp();
    await start(post, 'F1', rs([FREEZE_RULE, HOLD_RULE]));
    const d = await post(transfer('F1', 2, 5, 95000));
    expect(d.body).toMatchObject({
      decision: 'DECLINE',
      reason_codes: ['MULE_ACTIVITY'],
      matched_rules: ['R-F'],
      actions: [{ type: 'FREEZE', account_id: 'A-1' }],
      balance_after: 100000,
    });
    const f = await post(transfer('F1', 3, 6, 10));
    expect(f.body).toMatchObject({ decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [], balance_after: 100000 });
    const sal = await post(ev('F1', 4, 'SALARY_CREDIT', 7, { customer: C(), account_id: 'A-1', amount: 5000, source: 'ACME' }));
    expect(sal.body).toMatchObject({ decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], actions: [], balance_after: 105000 });
  });

  it('hold capacity is per Dhaka hour, only final HOLDs use it, and it never comes back', async () => {
    const { post } = makeApp();
    await start(post, 'H1', rs([HOLD_RULE]), undefined, { gap_timeout_ms: 100, hold_capacity_per_hour: 2 });
    const r: any[] = [];
    for (let i = 0; i < 4; i++) r.push(await post(transfer('H1', 2 + i, 5 + i, 1000)));
    expect(r.map((x) => x.body.decision)).toEqual(['HOLD', 'HOLD', 'APPROVE', 'APPROVE']);
    expect(r[2].body.reason_codes).toEqual(['HOLD_CAPACITY_EXCEEDED']);
    expect(r[2].body.matched_rules).toEqual(['R-H']);
    await post(ev('H1', 6, 'ANALYST_VERDICT', 20, { ref_seq: 2, verdict: 'FRAUD' })); // resolving does not free capacity
    const same = await post(transfer('H1', 7, 21, 1000));
    expect(same.body.reason_codes).toEqual(['HOLD_CAPACITY_EXCEEDED']);
    const nextHour = await post(transfer('H1', 8, 61, 1000)); // 23:01 Dhaka: a fresh hour
    expect(nextHour.body.decision).toBe('HOLD');
  });

  it('a burst of 30 concurrent withdrawals never overspends', async () => {
    const { post } = makeApp();
    await start(post, 'C1', rs([]), [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }], { gap_timeout_ms: 1500 });
    const calls = Array.from({ length: 30 }, (_, i) => post(transfer('C1', 2 + i, 5 + i, 1000)));
    const res = await Promise.all(calls);
    const ok = res.filter((r) => r.body.decision === 'APPROVE').length;
    const no = res.filter((r) => r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length;
    expect(ok).toBe(10);
    expect(no).toBe(20);
    expect(Math.min(...res.map((r) => r.body.balance_after))).toBe(0);
  });
});

describe('rules mid-night', () => {
  it('a new rule sees history from before the update; a failed update keeps the previous rules', async () => {
    const { post } = makeApp();
    await start(post, 'R1', rs([]));
    await post(ev('R1', 2, 'LOGIN', 1, { customer: C(), device_id: 'D-1', geo: 'Dhaka', success: false }));
    await post(ev('R1', 3, 'LOGIN', 2, { customer: C(), device_id: 'D-1', geo: 'Dhaka', success: false }));
    const upd = await post(
      ev('R1', 4, 'RULES_UPDATE', 3, {
        rules: rs([{ id: 'R-L', priority: 1, text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, hold it as an account takeover, and keep checking the rest.' }]),
      }),
    );
    expect(upd).toEqual({ status: 200, body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } });
    const t = await post(transfer('R1', 5, 4, 100));
    expect(t.body).toMatchObject({ decision: 'HOLD', matched_rules: ['R-L'], facts: { 'f.failed_logins_45m': 2 } });
  });

  it('window boundaries are inclusive on both ends', async () => {
    const { post } = makeApp();
    await start(post, 'W1', rs([{ id: 'R-L', priority: 1, text: 'If the customer has failed to log in 1 or more times in the 45 minutes before this event, hold it as an account takeover, and keep checking the rest.' }]));
    await post(ev('W1', 2, 'LOGIN', 0, { customer: C(), device_id: 'D-1', geo: 'Dhaka', success: false }));
    // exactly 45:00 later -> inside
    const inside = await post({ ...transfer('W1', 3, 45, 100) });
    expect(inside.body.facts['f.failed_logins_45m']).toBe(1);
    // 45:01 after the login -> outside
    const outside = await post({ ...transfer('W1', 4, 45, 100), ts: ts(45, 1), received_at: ts(45, 2) });
    expect(outside.body.facts['f.failed_logins_45m']).toBe(0);
  });
});
