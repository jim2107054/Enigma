import { Json, JsonObject, NwEvent } from './types';
import { dhakaDay, dhakaHour, parseDateDay } from './time';
import { exactInteger, stringifyExact } from './exact-json';

/** One processed event in the night's history (seq order). t = ts in epoch seconds. */
export interface HistEntry {
  seq: number;
  type: string;
  t: number;
  ev: NwEvent;
}

export function getPath(obj: unknown, path: string): Json | undefined {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
    if (cur === undefined) return undefined;
  }
  return cur as Json;
}

const present = (v: unknown): boolean => v !== undefined && v !== null;

type Kind = 'count' | 'sum' | 'max' | 'distinct' | 'last' | 'mins';

interface FeatureDef {
  kind: Kind;
  types: readonly string[];
  /** Path of the key shared with the current event. */
  key: string;
  window?: number; // minutes
  incl?: boolean; // the current event also counts if it qualifies
  field?: string; // value path for sum / max / distinct / last
  filter?: (ev: NwEvent) => boolean;
}

const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'] as const;

export const FEATURES: Record<string, FeatureDef> = {};
const def = (name: string, d: FeatureDef): void => {
  FEATURES[name] = d;
};

for (const n of [10, 15, 20, 25, 30]) {
  def(`f.out_count_${n}m`, { kind: 'count', types: OUT4, key: 'account_id', window: n });
}
def('f.out_cnt_60m', { kind: 'count', types: OUT4, key: 'account_id', window: 60 });
for (const n of [15, 30, 60, 90]) {
  def(`f.out_sum_${n}m`, { kind: 'sum', types: OUT4, key: 'account_id', window: n, field: 'amount' });
}
def('f.out_sum_30m_inc', { kind: 'sum', types: OUT4, key: 'account_id', window: 30, field: 'amount', incl: true });
def('f.out_new_sum_90m', {
  kind: 'sum',
  types: ['TRANSFER'],
  key: 'account_id',
  window: 90,
  field: 'amount',
  filter: (ev) => !present(getPath(ev, 'counterparty.first_seen')),
});
def('f.bills_20m', { kind: 'count', types: ['BILL_PAY'], key: 'account_id', window: 20 });
def('f.card_cnt_5m', { kind: 'count', types: ['CARD_TXN'], key: 'card_id', window: 5 });
def('f.card_count_10m', { kind: 'count', types: ['CARD_TXN'], key: 'card_id', window: 10 });
def('f.card_txn_15m', { kind: 'count', types: ['CARD_TXN'], key: 'card_id', window: 15 });
def('f.card_30m', { kind: 'count', types: ['CARD_TXN'], key: 'card_id', window: 30 });
def('f.card_max_120m', { kind: 'max', types: ['CARD_TXN'], key: 'card_id', window: 120, field: 'amount', incl: true });
def('f.card_max_30m', { kind: 'max', types: ['CARD_TXN'], key: 'card_id', window: 30, field: 'amount' });
def('f.small_card_10m', {
  kind: 'count',
  types: ['CARD_TXN'],
  key: 'card_id',
  window: 10,
  filter: (ev) => typeof ev.amount === 'number' && ev.amount <= 100,
});
def('f.cash_count_60m', { kind: 'count', types: ['MFS_CASHOUT'], key: 'customer.id', window: 60 });
def('f.cashouts_10m', { kind: 'count', types: ['MFS_CASHOUT'], key: 'account_id', window: 10 });
def('f.cash_max_45m', { kind: 'max', types: ['MFS_CASHOUT'], key: 'account_id', window: 45, field: 'amount' });
def('f.agents_90m', {
  kind: 'distinct',
  types: ['MFS_CASHOUT'],
  key: 'account_id',
  window: 90,
  field: 'agent_id',
  incl: true,
});
def('f.cp_senders_30m', {
  kind: 'distinct',
  types: ['TRANSFER'],
  key: 'counterparty.account_id',
  window: 30,
  field: 'account_id',
  incl: true,
});
def('f.senders_15m', {
  kind: 'distinct',
  types: ['TRANSFER'],
  key: 'counterparty.account_id',
  window: 15,
  field: 'account_id',
  incl: true,
});
def('f.senders_to_cp_60m', {
  kind: 'distinct',
  types: ['TRANSFER'],
  key: 'counterparty.account_id',
  window: 60,
  field: 'account_id',
  incl: true,
});
def('f.payers_60m', {
  kind: 'distinct',
  types: ['TRANSFER'],
  key: 'counterparty.account_id',
  window: 60,
  field: 'account_id',
});
def('f.cust_amt_60m', {
  kind: 'sum',
  types: ['TRANSFER', 'LOGIN'],
  key: 'customer.id',
  window: 60,
  field: 'amount',
});
def('f.dev_big_60m', {
  kind: 'count',
  types: ['TRANSFER', 'MFS_CASHOUT'],
  key: 'device_id',
  window: 60,
  filter: (ev) => typeof ev.amount === 'number' && ev.amount >= 10000,
});
const failed = (ev: NwEvent): boolean => ev.success === false;
def('f.dev_fail_30m', { kind: 'count', types: ['LOGIN'], key: 'device_id', window: 30, filter: failed });
def('f.dev_people_60m', {
  kind: 'distinct',
  types: ['LOGIN', 'TRANSFER'],
  key: 'device_id',
  window: 60,
  field: 'customer.id',
});
def('f.devices_60m', { kind: 'distinct', types: ['LOGIN'], key: 'customer.id', window: 60, field: 'device_id' });
def('f.failed_25m', { kind: 'count', types: ['LOGIN'], key: 'customer.id', window: 25, filter: failed });
for (const n of [20, 30, 45, 60]) {
  def(`f.failed_logins_${n}m`, { kind: 'count', types: ['LOGIN'], key: 'customer.id', window: n, filter: failed });
}
def('f.last_memo', { kind: 'last', types: ['TRANSFER'], key: 'account_id', field: 'memo' });
def('f.last_out_memo', { kind: 'last', types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account_id', field: 'memo' });
def('f.last_reset_method', { kind: 'last', types: ['PASSWORD_RESET'], key: 'customer.id', field: 'method' });
def('f.new_device', { kind: 'last', types: ['DEVICE_CHANGE'], key: 'customer.id', field: 'new_device_id' });
def('f.mins_since_device_change', { kind: 'mins', types: ['DEVICE_CHANGE'], key: 'customer.id' });
def('f.mins_since_fail', { kind: 'mins', types: ['LOGIN'], key: 'customer.id', filter: failed });
def('f.mins_since_login', {
  kind: 'mins',
  types: ['LOGIN'],
  key: 'customer.id',
  filter: (ev) => ev.success === true,
});
def('f.mins_since_out', { kind: 'mins', types: OUT4, key: 'account_id' });
def('f.mins_since_reset', { kind: 'mins', types: ['PASSWORD_RESET'], key: 'customer.id' });
def('f.mins_since_sim_swap', { kind: 'mins', types: ['SIM_SWAP'], key: 'customer.id' });
def('f.tr_max_60m', { kind: 'max', types: ['TRANSFER'], key: 'account_id', window: 60, field: 'amount' });

/** Strictly-typed identity for "number of different values" (values of different types differ). */
const typedKey = (v: Json): string => (typeof v === 'bigint' ? 'number' : typeof v) + ':' + stringifyExact(v);

/**
 * Compute a feature for the current event. `undefined` means missing.
 * `history` holds only earlier, processed events, in seq order.
 */
export function computeFeature(
  name: string,
  cur: { ev: NwEvent; type: string; t: number },
  history: readonly HistEntry[],
): Json | undefined {
  const d = Object.prototype.hasOwnProperty.call(FEATURES, name) ? FEATURES[name] : undefined;
  if (!d) return undefined;
  const keyVal = getPath(cur.ev, d.key);
  if (!present(keyVal)) return undefined;

  const lo = d.window === undefined ? -Infinity : cur.t - d.window * 60;
  const matches = (ev: NwEvent, type: string, t: number): boolean => {
    if (!d.types.includes(type)) return false;
    if (t < lo || t > cur.t) return false;
    if (getPath(ev, d.key) !== keyVal) return false;
    return d.filter ? d.filter(ev) : true;
  };

  const cands: { ev: NwEvent; t: number }[] = [];
  for (const h of history) if (matches(h.ev, h.type, h.t)) cands.push(h);
  if (d.incl && matches(cur.ev, cur.type, cur.t)) cands.push({ ev: cur.ev, t: cur.t });

  switch (d.kind) {
    case 'count':
      return cands.length;
    case 'sum': {
      let s = 0n;
      for (const c of cands) {
        const v = getPath(c.ev, d.field!);
        if (typeof v === 'number' || typeof v === 'bigint') s += BigInt(v);
      }
      return exactInteger(s);
    }
    case 'max': {
      let m: number | undefined;
      for (const c of cands) {
        const v = getPath(c.ev, d.field!);
        if (typeof v === 'number' && (m === undefined || v > m)) m = v;
      }
      return m;
    }
    case 'distinct': {
      const seen = new Set<string>();
      for (const c of cands) {
        const v = getPath(c.ev, d.field!);
        if (present(v)) seen.add(typedKey(v as Json));
      }
      return seen.size;
    }
    case 'last': {
      if (cands.length === 0) return undefined;
      const v = getPath(cands[cands.length - 1].ev, d.field!);
      return present(v) ? v : undefined;
    }
    case 'mins': {
      if (cands.length === 0) return undefined;
      return Math.floor((cur.t - cands[cands.length - 1].t) / 60);
    }
  }
}

export interface FactContext {
  ev: NwEvent;
  type: string;
  t: number;
  history: readonly HistEntry[];
  /** Available balance of the event's account just before this event. */
  balanceBefore: number | bigint;
  confirmedFraud: ReadonlySet<string>;
  isMoneyOut: boolean;
}

/** Built-in (non-feature) facts. `undefined` means missing. */
export function computeBuiltin(name: string, c: FactContext): Json | undefined {
  const ev = c.ev;
  switch (name) {
    case 'account.balance':
      return c.isMoneyOut ? c.balanceBefore : undefined;
    case 'txn.hour':
      return c.isMoneyOut ? dhakaHour(c.t) : undefined;
    case 'txn.geo_is_home': {
      if (!c.isMoneyOut) return undefined;
      const geo = ev.geo;
      const home = getPath(ev, 'customer.home_geo');
      if (typeof geo !== 'string' || typeof home !== 'string') return undefined;
      return geo === home;
    }
    case 'txn.amount_pct_of_monthly_avg': {
      if (!c.isMoneyOut || typeof ev.amount !== 'number') return undefined;
      const avg = getPath(ev, 'customer.avg_monthly_out');
      const a = BigInt(typeof avg === 'number' ? avg : 0);
      const den = a > 1n ? a : 1n;
      return exactInteger((BigInt(ev.amount) * 100n) / den);
    }
    case 'counterparty.is_new':
      if (c.type !== 'TRANSFER') return undefined;
      return !present(getPath(ev, 'counterparty.first_seen'));
    case 'counterparty.first_seen_days': {
      if (c.type !== 'TRANSFER') return undefined;
      const fs = getPath(ev, 'counterparty.first_seen');
      const d = parseDateDay(fs);
      if (d === null) return undefined;
      return dhakaDay(c.t) - d;
    }
    case 'counterparty.confirmed_fraud': {
      if (c.type !== 'TRANSFER') return undefined;
      const acct = getPath(ev, 'counterparty.account_id');
      return typeof acct === 'string' && c.confirmedFraud.has(acct);
    }
    case 'counterparty.mins_since_beneficiary_add': {
      if (c.type !== 'TRANSFER') return undefined;
      const acct = getPath(ev, 'counterparty.account_id');
      const cust = getPath(ev, 'customer.id');
      if (!present(acct) || !present(cust)) return undefined;
      for (let i = c.history.length - 1; i >= 0; i--) {
        const h = c.history[i];
        if (
          h.type === 'BENEFICIARY_ADD' &&
          getPath(h.ev, 'customer.id') === cust &&
          getPath(h.ev, 'beneficiary.account_id') === acct
        ) {
          return Math.floor((c.t - h.t) / 60);
        }
      }
      return undefined;
    }
  }
  return undefined;
}

export const BUILTIN_NAMES = new Set([
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

export function isKnownFact(name: string): boolean {
  return name.startsWith('event.') || BUILTIN_NAMES.has(name) || Object.prototype.hasOwnProperty.call(FEATURES, name);
}

/** Resolve any fact by keyword; `undefined` means missing. */
export function resolveFact(name: string, c: FactContext): Json | undefined {
  if (name.startsWith('event.')) {
    const v = getPath(c.ev as unknown as JsonObject, name.slice(6));
    return present(v) ? v : undefined;
  }
  if (BUILTIN_NAMES.has(name)) return computeBuiltin(name, c);
  if (Object.prototype.hasOwnProperty.call(FEATURES, name)) return computeFeature(name, { ev: c.ev, type: c.type, t: c.t }, c.history);
  return undefined;
}
