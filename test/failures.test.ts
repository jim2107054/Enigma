import { describe, expect, it } from 'vitest';
import { CompilationError, compileRuleset, compileText } from '../src/compiler';
import { ev, makeApp, rs, startEv, transfer } from './helpers';

const GOOD = {
  id: 'R-H',
  priority: 10,
  text: 'If the amount is 1000 or more, hold it for the analysts as an account takeover, and keep checking the rest.',
};
const BAD = { id: 'R-BAD', priority: 20, text: 'Blorp flurb wibble.' };
const ERR = { error: 'COMPILATION_FAILED' };

describe('compile failures (RL §1.8): genuine failures throw, undefined quantities do not', () => {
  const T = (cond: string, outcome = 'hold it as mule activity, and keep checking the rest') => `If ${cond}, ${outcome}.`;
  const failing: [string, string][] = [
    ['nonsense', 'Blorp flurb wibble.'],
    ['nonsense with an outcome', T('blorp flurb wibble')],
    ['no decision word', 'If the amount is 5 Taka or more, flag it as card testing, and keep checking the rest.'],
    ['no condition', 'Decline it as card testing, and keep checking the rest.'],
    ['no stop/continue statement', 'If the amount is 5 Taka or more, hold it as mule activity.'],
    ['no reason', 'If the amount is 5 Taka or more, hold it, and keep checking the rest.'],
    ['both with one part', T('both the amount is 5 or more')],
    ['subject without a comparison', T('the amount')],
    ['empty text', ''],
  ];
  for (const [name, text] of failing) {
    it(`fails: ${name}`, () => {
      expect(() => compileText(text)).toThrow(CompilationError);
    });
  }
  it('an unreadable rule fails the whole ruleset, with the rule id, and returns nothing partial', () => {
    let thrown: unknown;
    try {
      compileRuleset(rs([GOOD, BAD]) as any);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CompilationError);
    expect((thrown as CompilationError).ruleId).toBe('R-BAD');
  });
  it('a disabled rule is never compiled', () => {
    const r = compileRuleset(rs([GOOD, { ...BAD, enabled: false }]) as any);
    expect(r.rules.map((x) => x.id)).toEqual(['R-H']);
  });
  it('undefined quantity / window / unknown concept still compile (read as missing)', () => {
    for (const cond of [
      "the customer's risk score is 80 or more",
      "the number of failed logins by the same customer in the 15 minutes before this one is 2 or more",
      "the customer's device was seen on 3 or more accounts",
    ]) {
      expect(() => compileText(T(cond))).not.toThrow();
    }
  });
  it('explicit empty groups are accepted, a missing condition is not', () => {
    expect(compileText('If all of an empty list of conditions are met, which is always true, approve it with no fraud reason, and keep checking the rest.').when).toEqual({ all: [] });
    expect(() => compileText('Approve it with no fraud reason, and keep checking the rest.')).toThrow(CompilationError);
  });
});

async function begin(post: any, id: string, rules: any, def?: any) {
  const body = startEv(id, rules, undefined, { gap_timeout_ms: 150 });
  if (def) (body.config as any).rules.default = def;
  return post(body);
}

describe('failed SESSION_START', () => {
  it('422, consumes seq 1, replays the same 422, night exists with accounts and default-only rules', async () => {
    const { post } = makeApp();
    const bad = rs([GOOD, BAD], { decision: 'HOLD', reason: 'MULE_ACTIVITY' });
    const first = await begin(post, 'F1', bad);
    expect(first).toEqual({ status: 422, body: ERR });
    const dup = await post(startEv('F1', bad, undefined, { gap_timeout_ms: 150 }));
    expect(dup).toEqual({ status: 422, body: ERR });

    // seq 2 is next in line (no waiting) and every event reaching the engine gets the default; no partial rules
    const t0 = Date.now();
    const r = await post(transfer('F1', 2, 5, 5000));
    expect(Date.now() - t0).toBeLessThan(120);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ decision: 'HOLD', reason_codes: ['MULE_ACTIVITY'], matched_rules: [], balance_after: 95000, actions: [] });
    // the account exists with its configured balance (the hold reserved 5000 of the configured 100000)
    const r2 = await post(transfer('F1', 3, 6, 100));
    expect(r2.body.matched_rules).toEqual([]);
  });
  it('a different payload on the same seq is still PAYLOAD_MISMATCH', async () => {
    const { post } = makeApp();
    await begin(post, 'F2', rs([BAD]));
    const other = startEv('F2', rs([GOOD]), undefined, { gap_timeout_ms: 150 });
    expect(await post(other)).toEqual({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  });
});

describe('failed RULES_UPDATE', () => {
  it('422, consumes its seq, replays the 422, previous ruleset stays in force, later updates still work', async () => {
    const { post } = makeApp();
    expect((await begin(post, 'U1', rs([GOOD]))).status).toBe(200);
    const upd = (seq: number, rules: unknown) => ev('U1', seq, 'RULES_UPDATE', seq, { rules });
    const badUpd = upd(2, rs([{ id: 'R-OK', priority: 1, text: 'If the amount is 1 or more, decline it as card testing, and keep checking the rest.' }, BAD]));
    expect(await post(badUpd)).toEqual({ status: 422, body: ERR });
    expect(await post(badUpd)).toEqual({ status: 422, body: ERR });

    const t0 = Date.now();
    const held = await post(transfer('U1', 3, 6, 5000));
    expect(Date.now() - t0).toBeLessThan(120); // seq 2 took its turn
    expect(held.body).toMatchObject({ decision: 'HOLD', reason_codes: ['ACCOUNT_TAKEOVER'], matched_rules: ['R-H'] });

    // the half-compiled "R-OK" never became active: a small transfer is approved by the default
    const small = await post(transfer('U1', 4, 7, 10));
    expect(small.body).toMatchObject({ decision: 'APPROVE', matched_rules: [] });

    // a valid update afterwards replaces the rules
    const ok = await post(upd(5, rs([{ id: 'R-NEW', priority: 1, text: 'If the amount is 1 or more, decline it as card testing, and keep checking the rest.' }])));
    expect(ok.status).toBe(200);
    const declined = await post(transfer('U1', 6, 8, 10));
    expect(declined.body).toMatchObject({ decision: 'DECLINE', matched_rules: ['R-NEW'] });
  });
});

describe('duplicate payload comparison (received_at excluded: documented assumption)', () => {
  it('same seq, same business payload, different received_at → original response replayed', async () => {
    const { post } = makeApp();
    await begin(post, 'D1', rs([GOOD]));
    const first = await post(transfer('D1', 2, 5, 5000));
    expect(first.status).toBe(200);
    const again = await post(transfer('D1', 2, 5, 5000, { received_at: '2026-12-10T22:59:59+06:00' }));
    expect(again).toEqual(first);
  });
  it('changed amount → 409 PAYLOAD_MISMATCH', async () => {
    const { post } = makeApp();
    await begin(post, 'D2', rs([GOOD]));
    await post(transfer('D2', 2, 5, 5000));
    expect(await post(transfer('D2', 2, 5, 5001))).toEqual({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  });
  it('changed customer field → 409 PAYLOAD_MISMATCH', async () => {
    const { post } = makeApp();
    await begin(post, 'D3', rs([GOOD]));
    const t = transfer('D3', 2, 5, 5000);
    await post(t);
    const changed: any = JSON.parse(JSON.stringify(t));
    changed.customer.segment = 'ELDERLY';
    expect(await post(changed)).toEqual({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  });
});
