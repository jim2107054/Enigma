import { describe, expect, it } from 'vitest';
import { makeApp, rs, sleep, startEv, transfer } from './helpers';

async function begin(post: any, id: string, gap: number) {
  const r = await post(startEv(id, rs([]), undefined, { gap_timeout_ms: gap }));
  expect(r.status).toBe(200);
}
const timed = async <T,>(p: Promise<T>, t0: number) => ({ r: await p, ms: Date.now() - t0 });

describe('gap timeout: one per run of missing seqs, capped', () => {
  it('one missing seq waits about one gap', async () => {
    const { post } = makeApp();
    await begin(post, 'G1', 300);
    const t0 = Date.now();
    const { r, ms } = await timed(post(transfer('G1', 3, 5, 100)), t0);
    expect(r.status).toBe(200);
    expect(ms).toBeGreaterThanOrEqual(250);
    expect(ms).toBeLessThan(900);
  });
  it('two consecutive missing seqs are given up together after one gap', async () => {
    const { post } = makeApp();
    await begin(post, 'G2', 250);
    const t0 = Date.now();
    const { r, ms } = await timed(post(transfer('G2', 4, 5, 100)), t0);
    expect(r.status).toBe(200);
    expect(ms).toBeGreaterThanOrEqual(200);
    expect(ms).toBeLessThan(450);
  });
  it('three consecutive missing seqs are given up together; a late copy of the last one is STALE_SEQ', async () => {
    const { post } = makeApp();
    await begin(post, 'G3', 250);
    const t0 = Date.now();
    const { r, ms } = await timed(post(transfer('G3', 5, 5, 100)), t0);
    expect(r.status).toBe(200);
    expect(ms).toBeGreaterThanOrEqual(200);
    expect(ms).toBeLessThan(450);
    const late = await post(transfer('G3', 4, 4, 100));
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: 'STALE_SEQ' });
  });
  it('late arrival inside the window: both answered, in seq order, without waiting out the gap', async () => {
    const { post } = makeApp();
    await begin(post, 'G4', 600);
    const t0 = Date.now();
    const p3 = timed(post(transfer('G4', 3, 6, 200)), t0);
    await sleep(100);
    const p2 = timed(post(transfer('G4', 2, 5, 100)), t0);
    const [a3, a2] = await Promise.all([p3, p2]);
    expect(a2.r.body.balance_after).toBe(99900);
    expect(a3.r.body.balance_after).toBe(99700);
    expect(a3.ms).toBeLessThan(450);
  });
  it('arrival just before the timeout is accepted', async () => {
    const { post } = makeApp();
    await begin(post, 'G5', 500);
    const p3 = post(transfer('G5', 3, 6, 200));
    await sleep(380);
    const r2 = await post(transfer('G5', 2, 5, 100));
    const r3 = await p3;
    expect(r2.status).toBe(200);
    expect(r3.body.balance_after).toBe(99700);
  });
  it('arrival just after the timeout is STALE_SEQ, and the later event kept its answer', async () => {
    const { post } = makeApp();
    await begin(post, 'G6', 200);
    const r3 = await post(transfer('G6', 3, 6, 200));
    expect(r3.status).toBe(200);
    expect(r3.body.balance_after).toBe(99800);
    const r2 = await post(transfer('G6', 2, 5, 100));
    expect(r2).toEqual({ status: 409, body: { error: 'STALE_SEQ' } });
    // the given-up seq does not touch the ledger
    expect((await post(transfer('G6', 4, 7, 100))).body.balance_after).toBe(99700);
  });
  it('concurrent arrivals of buffered seqs and the missing one are processed in seq order', async () => {
    const { post } = makeApp();
    await begin(post, 'G7', 600);
    const ps = [5, 3, 4].map((s) => post(transfer('G7', s, s + 3, s * 100)));
    await sleep(80);
    ps.push(post(transfer('G7', 2, 5, 100)));
    const rs_ = await Promise.all(ps);
    expect(rs_.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    // order 2,3,4,5: 100, 300, 400, 500
    expect(rs_.map((r) => r.body.balance_after)).toEqual([100000 - 100 - 300 - 400 - 500, 100000 - 100 - 300, 100000 - 100 - 300 - 400, 99900]);
  });
  it('a duplicate arriving while the original is buffered gets the same answer', async () => {
    const { post } = makeApp();
    await begin(post, 'G8', 600);
    const t = transfer('G8', 3, 6, 200);
    const a = post(t);
    await sleep(50);
    const b = post({ ...t, received_at: '2026-12-10T23:30:00+06:00' });
    await sleep(50);
    await post(transfer('G8', 2, 5, 100));
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.status).toBe(200);
    expect(rb).toEqual(ra);
    expect(ra.body.balance_after).toBe(99700); // debited once
  });
  it('production gap (1500 ms): three consecutive missing seqs stay well under the 8 s limit', async () => {
    const { post } = makeApp();
    await begin(post, 'G9', 1500);
    const t0 = Date.now();
    const { r, ms } = await timed(post(transfer('G9', 5, 5, 100)), t0);
    expect(r.status).toBe(200);
    expect(ms).toBeLessThan(6500);
  }, 15000);
  it('an absurd configured gap is capped below the 8 s limit', async () => {
    const { post } = makeApp();
    await begin(post, 'G10', 60000);
    const t0 = Date.now();
    const { r, ms } = await timed(post(transfer('G10', 3, 5, 100)), t0);
    expect(r.status).toBe(200);
    expect(ms).toBeLessThan(6500);
  }, 15000);
});
