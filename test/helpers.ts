import { buildApp } from '../src/app';

export function makeApp(gapMs?: number) {
  const { app, engine } = buildApp();
  const post = async (body: unknown) => {
    const res = await app.inject({
      method: 'POST',
      url: '/decide',
      headers: { 'content-type': 'application/json' },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
    let json: any = null;
    try {
      json = res.json();
    } catch {
      /* not json */
    }
    return { status: res.statusCode, body: json };
  };
  return { app, engine, post, gapMs };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const customer = (id = 'C-1', over: Record<string, unknown> = {}) => ({
  id,
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1460,
  last_active_days: 1,
  ...over,
});

let clock = 0;
export function ts(min: number, sec = 0): string {
  // minutes after 2026-12-10T22:00:00+06:00
  const base = Date.UTC(2026, 11, 10, 16, 0, 0);
  const d = new Date(base + (min * 60 + sec) * 1000 + clock);
  const dh = new Date(d.getTime() + 6 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dh.getUTCFullYear()}-${p(dh.getUTCMonth() + 1)}-${p(dh.getUTCDate())}T${p(dh.getUTCHours())}:${p(dh.getUTCMinutes())}:${p(dh.getUTCSeconds())}+06:00`;
}

export function ev(session: string, seq: number, type: string, min: number, extra: Record<string, unknown> = {}) {
  return { session_id: session, seq, type, ts: ts(min), received_at: ts(min, 1), ...extra };
}

export const C = customer;

export function startEv(
  session: string,
  rules: unknown,
  accounts = [{ account_id: 'A-1', customer_id: 'C-1', balance: 100000 }],
  extra: Record<string, unknown> = {},
) {
  return ev(session, 1, 'SESSION_START', 0, {
    config: {
      night_start: ts(0),
      night_end: ts(300),
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts,
      rules,
      ...extra,
    },
  });
}

export function rs(rules: { id: string; priority: number; enabled?: boolean; text: string }[], def: any = { decision: 'APPROVE', reason: 'NONE' }) {
  return { version: 'R-T', default: def, rules: rules.map((r) => ({ enabled: true, ...r })) };
}

export function transfer(session: string, seq: number, min: number, amount: number, extra: Record<string, unknown> = {}) {
  return ev(session, seq, 'TRANSFER', min, {
    customer: customer(),
    account_id: 'A-1',
    amount,
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
    ...extra,
  });
}
