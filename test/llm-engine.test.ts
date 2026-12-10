import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { ev, rs, sleep, startEv, transfer } from './helpers';
import { compiledOut, FakeLlm, gate, makeLlmApp, settledWithin, UNSUP_TEXT } from './llm-helpers';

const UNSUP_RULES = rs([{ id: 'R-U', priority: 10, text: UNSUP_TEXT }]);
const EMPTY_RULES = rs([]);
const rulesUpdate = (session: string, seq: number, min: number, rules: unknown) => ev(session, seq, 'RULES_UPDATE', min, { rules });
const start = (session: string, rules: unknown, gap = 100) => startEv(session, rules, undefined, { gap_timeout_ms: gap });

describe('asynchronous compilation keeps the sequence order', () => {
  it('does not consume a 400 seq admitted while SESSION_START is compiling', async () => {
    const model = gate<unknown>();
    const { app, post } = makeLlmApp(new FakeLlm(() => model.promise));
    try {
      const opening = post(startEv('early-invalid', rs([{ id: 'R', priority: 1, text: UNSUP_TEXT }])));
      await sleep(10);
      const good = transfer('early-invalid', 2, 5, 100);
      const invalid = post({ ...good, account_id: 'A-UNKNOWN' });
      await sleep(10);
      model.release(compiledOut());
      expect((await opening).status).toBe(200);
      expect(await invalid).toEqual({ status: 400, body: { error: 'UNKNOWN_ACCOUNT' } });
      expect((await post(good)).body.balance_after).toBe(99900);
    } finally {
      await app.close();
    }
  });

  it('pending SESSION_START: a later event waits, is not rejected, and runs under the compiled rules', async () => {
    const g = gate();
    const llm = new FakeLlm(async () => (await g.promise, compiledOut()));
    const { post } = makeLlmApp(llm);
    const s1 = post(start('L1', UNSUP_RULES));
    await sleep(20);
    const t2 = post(transfer('L1', 2, 5, 5000)); // arrives while seq 1 compiles: its slot is reserved behind seq 1
    expect(await settledWithin(t2, 400)).toBe('pending'); // gap timeout is 100 ms: seq 1 must not look missing
    expect(await settledWithin(s1, 10)).toBe('pending');
    g.release();
    expect(await s1).toEqual({ status: 200, body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] } });
    const r = await t2;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ decision: 'HOLD', matched_rules: ['R-U'], reason_codes: ['MULE_ACTIVITY'] });
    expect(llm.calls.length).toBe(1);
  });

  it('pending RULES_UPDATE: a concurrent TRANSFER never runs under the old ruleset', async () => {
    const g = gate();
    const llm = new FakeLlm(async () => (await g.promise, compiledOut()));
    const { post } = makeLlmApp(llm);
    expect((await post(start('L2', EMPTY_RULES))).status).toBe(200);
    const upd = post(rulesUpdate('L2', 2, 1, UNSUP_RULES));
    await sleep(10);
    const t3 = post(transfer('L2', 3, 5, 5000));
    expect(await settledWithin(t3, 400)).toBe('pending'); // would have been APPROVE under the old (empty) rules
    g.release();
    expect((await upd).body.decision).toBe('ACK');
    expect((await t3).body).toMatchObject({ decision: 'HOLD', matched_rules: ['R-U'] });
  });

  it('gap timeout while a compilation is pending: the gap is given up, the slot being compiled is not', async () => {
    const g = gate();
    const llm = new FakeLlm(async () => (await g.promise, compiledOut()));
    const { post } = makeLlmApp(llm);
    await post(start('L3', EMPTY_RULES, 100));
    const upd = post(rulesUpdate('L3', 2, 1, UNSUP_RULES)); // compiling
    await sleep(10);
    const t4 = post(transfer('L3', 4, 5, 5000)); // seq 3 never arrives
    expect(await settledWithin(t4, 600)).toBe('pending'); // several gap timeouts pass; seq 2 is still the head
    g.release();
    expect((await upd).status).toBe(200);
    const r4 = await t4;
    expect(r4.status).toBe(200);
    expect(r4.body).toMatchObject({ decision: 'HOLD' }); // processed after seq 3 was given up, under the new rules
    expect((await post(transfer('L3', 3, 4, 100))).body).toEqual({ error: 'STALE_SEQ' });
  });

  it('the gap clock runs while compiling: a missing seq is given up as soon as the compile is done', async () => {
    const llm = new FakeLlm(async () => (await sleep(150), compiledOut()));
    const { post } = makeLlmApp(llm);
    await post(start('L3b', EMPTY_RULES, 100));
    const upd = post(rulesUpdate('L3b', 2, 1, UNSUP_RULES));
    const t4 = post(transfer('L3b', 4, 5, 5000));
    const t0 = Date.now();
    expect((await upd).status).toBe(200);
    expect((await t4).body.decision).toBe('HOLD');
    expect(Date.now() - t0).toBeLessThan(600); // ~150 ms compile + ~100 ms gap, never compile + several gaps
  });

  it('a failed compilation answers 422, takes its turn, and the old ruleset stays in force', async () => {
    const llm = new FakeLlm(async () => ({ status: 'cannot_compile', explanation: '', rule: null }));
    const { post } = makeLlmApp(llm);
    const det = rs([{ id: 'R-D', priority: 10, text: 'If the amount is 9000 Taka or more, hold it as card testing, and keep checking the rest.' }]);
    await post(start('L4', det));
    const upd = rulesUpdate('L4', 2, 1, UNSUP_RULES);
    const t3 = post(transfer('L4', 3, 5, 5000));
    expect(await post(upd)).toEqual({ status: 422, body: { error: 'COMPILATION_FAILED' } });
    expect((await t3).body).toMatchObject({ decision: 'APPROVE', matched_rules: [] }); // old rules: 5000 < 9000
    expect(await post(upd)).toEqual({ status: 422, body: { error: 'COMPILATION_FAILED' } }); // duplicate: same 422
    expect(llm.calls.length).toBe(1); // the duplicate did not call the model again
  });

  it('a failed SESSION_START leaves the night with the defaults', async () => {
    const llm = new FakeLlm(async () => {
      throw new Error('socket hang up');
    });
    const { post } = makeLlmApp(llm);
    expect(await post(start('L5', UNSUP_RULES))).toEqual({ status: 422, body: { error: 'COMPILATION_FAILED' } });
    const r = await post(transfer('L5', 2, 5, 5000));
    expect(r.body).toMatchObject({ decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [] });
  });

  it('no double spending while a compilation is pending', async () => {
    const g = gate();
    const llm = new FakeLlm(async () => (await g.promise, compiledOut()));
    const { post } = makeLlmApp(llm);
    await post(start('L6', EMPTY_RULES)); // balance 100000
    const upd = post(rulesUpdate('L6', 2, 1, UNSUP_RULES));
    await sleep(10);
    const sends = [3, 4, 5, 6].map((seq) => post(transfer('L6', seq, 5, 70000)));
    await sleep(50);
    g.release();
    await upd;
    const res = await Promise.all(sends);
    const spent = res.filter((r) => r.body.decision !== 'DECLINE');
    expect(spent.length).toBe(1); // 70000 reserved once; the rest hit INSUFFICIENT_FUNDS
    expect(res.filter((r) => r.body.reason_codes?.[0] === 'INSUFFICIENT_FUNDS').length).toBe(3);
    expect(Math.min(...res.map((r) => r.body.balance_after))).toBe(30000);
  });

  it('events behind a pending compilation are answered in order', async () => {
    const g = gate();
    const llm = new FakeLlm(async () => (await g.promise, compiledOut()));
    const { post } = makeLlmApp(llm);
    await post(start('L7', EMPTY_RULES));
    const order: number[] = [];
    const track = (seq: number, p: Promise<unknown>) => p.then(() => order.push(seq));
    const all = [
      track(4, post(transfer('L7', 4, 7, 2000))),
      track(3, post(transfer('L7', 3, 6, 2000))),
      track(2, post(rulesUpdate('L7', 2, 1, UNSUP_RULES))),
    ];
    await sleep(30);
    g.release();
    await Promise.all(all);
    expect(order).toEqual([2, 3, 4]);
  });

  it('deterministic rulesets never call the model and behave as before', async () => {
    const llm = new FakeLlm();
    const { post } = makeLlmApp(llm);
    const det = rs([{ id: 'R-D', priority: 10, text: 'If the amount is 1000 Taka or more, hold it as card testing, and keep checking the rest.' }]);
    await post(start('L8', det));
    expect((await post(transfer('L8', 2, 5, 5000))).body.decision).toBe('HOLD');
    expect(llm.calls.length).toBe(0);
  });

  it('never calls the model for money-out events', async () => {
    const llm = new FakeLlm();
    const { post } = makeLlmApp(llm);
    await post(start('L9', UNSUP_RULES));
    expect(llm.calls.length).toBe(1);
    const base = { customer: transfer('L9', 0, 0, 1).customer, account_id: 'A-1' };
    const events = [
      transfer('L9', 2, 2, 2000),
      ev('L9', 3, 'MFS_CASHOUT', 3, { ...base, amount: 2000, agent_id: 'AG', geo: 'Dhaka' }),
      ev('L9', 4, 'CARD_TXN', 4, { ...base, amount: 2000, card_id: 'K', merchant: { id: 'M', category: 'GROCERY', country: 'BD' }, entry_mode: 'POS' }),
      ev('L9', 5, 'BILL_PAY', 5, { ...base, amount: 2000, biller_category: 'GAS' }),
      transfer('L9', 6, 6, 2000),
    ];
    for (const e of events) expect((await post(e)).status).toBe(200);
    expect(llm.calls.length).toBe(1);
  });
});

describe('request budget (8 s, 500 ms reserved)', () => {
  it('a model that never answers ends in 422 inside the budget, and later events still flow', async () => {
    const llm = new FakeLlm(() => new Promise(() => {}));
    const { post } = makeLlmApp(llm, { timeoutMs: 60000 }); // the per-call cap is not what ends it: the request budget is
    await post(start('B1', EMPTY_RULES));
    const t0 = Date.now();
    const upd = post(rulesUpdate('B1', 2, 1, UNSUP_RULES));
    const t3 = post(transfer('B1', 3, 5, 5000));
    const [u, t] = await Promise.all([upd, t3]);
    const dt = Date.now() - t0;
    expect(u).toEqual({ status: 422, body: { error: 'COMPILATION_FAILED' } });
    expect(t.status).toBe(200);
    expect(dt).toBeGreaterThan(6500);
    expect(dt).toBeLessThan(8000);
  }, 15000);

  it('the per-call OPENAI_TIMEOUT_MS cap ends a slow call early', async () => {
    const llm = new FakeLlm(() => new Promise(() => {}));
    const { post } = makeLlmApp(llm, { timeoutMs: 300 });
    const t0 = Date.now();
    const r = await post(start('B2', UNSUP_RULES));
    expect(r.status).toBe(422);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('a slow compile is capped by the oldest waiting request, not only by its own arrival', async () => {
    const llm = new FakeLlm(() => new Promise(() => {}));
    const { post } = makeLlmApp(llm, { timeoutMs: 60000 });
    await post(start('B3', EMPTY_RULES, 1500));
    const t0 = Date.now();
    const early = post(transfer('B3', 4, 6, 1000)); // arrives first, waits behind seqs 2 and 3
    await sleep(600);
    const upd = post(rulesUpdate('B3', 2, 1, UNSUP_RULES));
    const [e, u] = await Promise.all([early, upd]);
    expect(u.status).toBe(422);
    expect(e.status).toBe(200);
    expect(Date.now() - t0).toBeGreaterThan(7000);
    expect(Date.now() - t0).toBeLessThan(8000); // the early request is answered within its own 8 s
  }, 15000);
});

describe('Night 0 fixture with the model enabled', () => {
  it('replays with zero model calls and identical answers', async () => {
    const fx = JSON.parse(readFileSync(join(__dirname, '..', 'problem_set', 'Night_Watch_Night_0.json'), 'utf8'));
    const llm = new FakeLlm(async () => {
      throw new Error('the model must not be called for Night 0');
    });
    const { post } = makeLlmApp(llm);
    const deliveries: any[] = fx.deliveries;
    const order: number[] = fx.waves[0].order;
    const check = (d: any, r: { status: number; body: any }) => {
      const label = `seq ${d.event.seq} ${d.event.type}`;
      expect(r.status, label).toBe(d.status);
      for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after']) {
        if (k in d.body) expect(r.body[k], `${label} ${k}`).toEqual(d.body[k]);
      }
      if (d.body.facts) expect(r.body.facts, `${label} facts`).toEqual(d.body.facts);
    };
    let i = 0;
    while (i < deliveries.length) {
      const d = deliveries[i];
      if (d.wave === 'ooo') {
        const block: any[] = [];
        while (i < deliveries.length && deliveries[i].wave === 'ooo' && deliveries[i].block === d.block) block.push(deliveries[i++]);
        const ordered = order.map((sq) => block.find((b) => b.event.seq === sq)!);
        const results = await Promise.all(ordered.map(async (b, k) => (await sleep(k * 30), { b, r: await post(b.event) })));
        for (const { b, r } of results) check(b, r);
      } else {
        check(d, await post(d.event));
        i++;
      }
    }
    expect(llm.calls.length).toBe(0);
  });
});
