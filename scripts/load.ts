const BASE = process.env.BASE ?? 'http://localhost:8099';
const post = async (body: unknown) => {
  const t = Date.now();
  const r = await fetch(`${BASE}/decide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any, ms: Date.now() - t };
};
const cust = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 30000, home_geo: 'Rajshahi', account_age_days: 1460, last_active_days: 1 };
const base = (s: string, seq: number, type: string, min: number, extra: object) => ({
  session_id: s, seq, type,
  ts: `2026-12-10T22:${String(min).padStart(2, '0')}:00+06:00`,
  received_at: `2026-12-10T22:${String(min).padStart(2, '0')}:02+06:00`, ...extra,
});
async function night(id: string) {
  const rules = { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
    { id: 'R-A', priority: 10, enabled: true, text: 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 10 minutes before this one is 3 or more, hold it as mule activity, and keep checking the rest.' } ] };
  const s = await post(base(id, 1, 'SESSION_START', 0, { config: { night_start: '2026-12-10T22:00:00+06:00', night_end: '2026-12-11T04:00:00+06:00', hold_capacity_per_hour: 5, gap_timeout_ms: 1500, accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }], rules } }));
  if (s.status !== 200) throw new Error('start failed');
  const evs = Array.from({ length: 30 }, (_, i) => base(id, 2 + i, 'TRANSFER', 1 + Math.floor(i / 10), { customer: cust, account_id: 'A-1', amount: 1000, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null } }));
  evs.sort(() => Math.random() - 0.5); // arrive in random order
  const res = await Promise.all(evs.map((e) => post(e).then((r) => ({ seq: e.seq, ...r }))));
  res.sort((a, b) => a.seq - b.seq);
  const debited = res.reduce((n, r) => n + (r.body.decision === 'APPROVE' ? 1000 : r.body.decision === 'HOLD' ? 1000 : 0), 0);
  const min = Math.min(...res.map((r) => r.body.balance_after));
  return { id, maxMs: Math.max(...res.map((r) => r.ms)), debited, min, statuses: new Set(res.map((r) => r.status)).size };
}
(async () => {
  const out = await Promise.all(Array.from({ length: 8 }, (_, i) => night(`L-${Date.now()}-${i}`)));
  console.log(out);
  const bad = out.filter((o) => o.min < 0 || o.debited > 10000);
  console.log(bad.length ? 'OVERSPEND!' : 'no overspend', 'max latency ms:', Math.max(...out.map((o) => o.maxMs)));
})();
