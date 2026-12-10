import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ApiResponse } from '../src/types';

const BASE = (process.env.BASE ?? 'http://localhost:8080').replace(/\/$/, '');
const post = async (body: unknown) => {
  const t = performance.now();
  const r = await fetch(`${BASE}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const response = (await r.json()) as ApiResponse;
  return { status: r.status, body: response, ms: performance.now() - t };
};
const cust = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 30000, home_geo: 'Rajshahi', account_age_days: 1460, last_active_days: 1 };
const base = (s: string, seq: number, type: string, min: number, extra: object) => ({
  session_id: s, seq, type,
  ts: `2026-12-10T22:${String(min).padStart(2, '0')}:${String(seq - 1).padStart(2, '0')}+06:00`,
  received_at: `2026-12-10T22:${String(min).padStart(2, '0')}:${String(seq).padStart(2, '0')}+06:00`, ...extra,
});
async function night(id: string) {
  const rules = { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
    { id: 'R-A', priority: 10, enabled: true, text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 10 minutes before this one is 3 or more, hold it as mule activity, and keep checking the rest.' } ] };
  const s = await post(base(id, 1, 'SESSION_START', 0, { config: { night_start: '2026-12-10T22:00:00+06:00', night_end: '2026-12-11T04:00:00+06:00', hold_capacity_per_hour: 5, gap_timeout_ms: 1500, accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }], rules } }));
  assert.equal(s.status, 200, `${id} SESSION_START status`);
  assert.deepEqual(s.body, { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] }, id);
  assert.ok(s.ms < 8000, `${id} SESSION_START exceeded 8 seconds`);
  const evs = Array.from({ length: 30 }, (_, i) => base(id, 2 + i, 'TRANSFER', 1 + Math.floor(i / 10), { customer: cust, account_id: 'A-1', amount: 1000, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null } }));
  evs.sort(() => Math.random() - 0.5); // arrive in random order
  const res = await Promise.all(evs.map((e) => post(e).then((r) => ({ seq: e.seq, ...r }))));
  res.sort((a, b) => a.seq - b.seq);
  for (const { seq, status, body, ms } of res) {
    const label = `${id} seq ${seq}`;
    const held = seq >= 5 && seq <= 9;
    const capped = seq === 10 || seq === 11;
    const insufficient = seq >= 12;
    const reason = insufficient ? 'INSUFFICIENT_FUNDS' : held ? 'MULE_ACTIVITY' : capped ? 'HOLD_CAPACITY_EXCEEDED' : 'NONE';
    const { explanation, ...decision } = body;
    assert.equal(status, 200, label);
    assert.ok(ms < 8000, `${label} exceeded 8 seconds`);
    assert.ok(typeof explanation === 'string' && explanation.trim(), label);
    assert.deepEqual(decision, {
      decision: insufficient ? 'DECLINE' : held ? 'HOLD' : 'APPROVE',
      reason_codes: [reason],
      matched_rules: held || capped ? ['R-A'] : [],
      actions: [],
      balance_after: Math.max(0, 10000 - (seq - 1) * 1000),
      ...(insufficient ? {} : { facts: { 'f.out_count_10m': seq - 2 } }),
    }, label);
  }
  return res.map((r) => r.ms);
}
(async () => {
  const run = randomUUID();
  const times = (await Promise.all(Array.from({ length: 8 }, (_, i) => night(`L-${run}-${i}`)))).flat().sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(times[Math.ceil(p * times.length) - 1]);
  console.log(`${times.length} responses matched their expected results`, {
    p95Ms: percentile(0.95), p99Ms: percentile(0.99), maxMs: percentile(1),
  });
})().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
