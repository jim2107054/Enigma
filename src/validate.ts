import { EVENT_TYPES, Json, JsonObject, NwEvent } from './types';
import { parseDateDay, parseTs } from './time';

export type ErrorCode =
  | 'MALFORMED_JSON'
  | 'MISSING_FIELD'
  | 'INVALID_FIELD'
  | 'UNKNOWN_TYPE'
  | 'UNKNOWN_SESSION'
  | 'UNKNOWN_ACCOUNT'
  | 'PAYLOAD_MISMATCH'
  | 'STALE_SEQ'
  | 'COMPILATION_FAILED'
  | 'INTERNAL';

class Bad extends Error {
  constructor(public code: ErrorCode) {
    super(code);
  }
}
const missing = (): never => {
  throw new Bad('MISSING_FIELD');
};
const invalid = (): never => {
  throw new Bad('INVALID_FIELD');
};

const isObj = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const present = (v: unknown): boolean => v !== undefined && v !== null;

export const SEGMENTS = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
export const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];
export const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
export const ENTRY_MODES = ['ONLINE', 'POS'];
export const VERDICTS = ['FRAUD', 'LEGIT'];
const DECISIONS = ['APPROVE', 'HOLD', 'DECLINE'];
const REASONS = [
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
];

type Kind = 'str' | 'int' | 'posint' | 'ts' | 'bool' | { enum: string[] } | 'customer' | 'counterparty' | 'merchant' | 'beneficiary' | 'config' | 'rules';
type FieldSpec = [string, Kind];

const e = (...v: string[]): Kind => ({ enum: v });

const SPECS: Record<string, FieldSpec[]> = {
  ANALYST_VERDICT: [['ref_seq', 'posint'], ['verdict', e(...VERDICTS)]],
  BENEFICIARY_ADD: [['customer', 'customer'], ['beneficiary', 'beneficiary']],
  BILL_PAY: [['customer', 'customer'], ['account_id', 'str'], ['amount', 'posint'], ['biller_category', 'str']],
  CARD_TXN: [
    ['customer', 'customer'],
    ['account_id', 'str'],
    ['amount', 'posint'],
    ['card_id', 'str'],
    ['merchant', 'merchant'],
    ['entry_mode', e(...ENTRY_MODES)],
  ],
  DEVICE_CHANGE: [['customer', 'customer'], ['old_device_id', 'str'], ['new_device_id', 'str']],
  LOGIN: [['customer', 'customer'], ['device_id', 'str'], ['geo', 'str'], ['success', 'bool']],
  MFS_CASHOUT: [
    ['customer', 'customer'],
    ['account_id', 'str'],
    ['amount', 'posint'],
    ['agent_id', 'str'],
    ['geo', 'str'],
  ],
  PASSWORD_RESET: [['customer', 'customer'], ['device_id', 'str'], ['method', 'str']],
  REMITTANCE_IN: [['customer', 'customer'], ['account_id', 'str'], ['amount', 'posint'], ['source_country', 'str']],
  RULES_UPDATE: [['rules', 'rules']],
  SALARY_CREDIT: [['customer', 'customer'], ['account_id', 'str'], ['amount', 'posint'], ['source', 'str']],
  SESSION_END: [],
  SESSION_START: [['config', 'config']],
  SIM_SWAP: [['customer', 'customer']],
  TRANSFER: [
    ['customer', 'customer'],
    ['account_id', 'str'],
    ['amount', 'posint'],
    ['rail', e(...RAILS)],
    ['device_id', 'str'],
    ['geo', 'str'],
    ['counterparty', 'counterparty'],
  ],
};

const CUSTOMER_FIELDS: FieldSpec[] = [
  ['id', 'str'],
  ['segment', e(...SEGMENTS)],
  ['age_band', e(...AGE_BANDS)],
  ['account_age_days', 'int'],
  ['last_active_days', 'int'],
  ['avg_monthly_out', 'int'],
  ['home_geo', 'str'],
];

/** Documented keys of each nested block; anything else in a block is ignored. */
const BLOCK_KEYS: Record<string, string[]> = {
  customer: CUSTOMER_FIELDS.map(([k]) => k),
  counterparty: ['account_id', 'bank', 'name', 'first_seen'],
  merchant: ['id', 'category', 'country'],
  beneficiary: ['account_id', 'bank', 'name'],
};

const MEMO_TYPES = new Set(['TRANSFER', 'MFS_CASHOUT']);

function pick(o: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(keys.map((key) => [key, o[key]]));
}

function cleanRuleset(o: JsonObject): JsonObject {
  return {
    version: o.version,
    default: pick(o.default as JsonObject, ['decision', 'reason']),
    rules: (o.rules as JsonObject[]).map((rule) => pick(rule, ['id', 'priority', 'enabled', 'text'])),
  };
}

/**
 * A copy of a VALID event with only the fields the documents list for its type ("Fields not listed here are
 * ignored"): extra fields never change duplicate identity, features or facts.
 */
export function cleanEvent(o: JsonObject): NwEvent {
  const out: JsonObject = {};
  for (const k of ['session_id', 'seq', 'type', 'ts', 'received_at']) out[k] = o[k];
  for (const [k, kind] of SPECS[o.type as string]) {
    const v = o[k];
    const keys = typeof kind === 'string' ? BLOCK_KEYS[kind] : undefined;
    if (keys && isObj(v)) out[k] = pick(v, keys);
    else if (kind === 'rules') out[k] = cleanRuleset(v as JsonObject);
    else if (kind === 'config') {
      const config = v as JsonObject;
      out[k] = {
        ...pick(config, ['night_start', 'night_end', 'hold_capacity_per_hour', 'gap_timeout_ms']),
        accounts: (config.accounts as JsonObject[]).map((account) => pick(account, ['account_id', 'customer_id', 'balance'])),
        rules: cleanRuleset(config.rules as JsonObject),
      };
    } else out[k] = v;
  }
  if (MEMO_TYPES.has(o.type as string) && 'memo' in o) out.memo = o.memo;
  return out as unknown as NwEvent;
}

function checkValue(v: Json | undefined, kind: Kind): void {
  if (!present(v)) missing();
  if (typeof kind === 'object') {
    if (typeof v !== 'string' || !kind.enum.includes(v)) invalid();
    return;
  }
  switch (kind) {
    case 'str':
      if (typeof v !== 'string') invalid();
      return;
    case 'int':
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) invalid();
      return;
    case 'posint':
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) invalid();
      return;
    case 'ts':
      if (parseTs(v) === null) invalid();
      return;
    case 'bool':
      if (typeof v !== 'boolean') invalid();
      return;
    case 'customer':
      return checkBlock(v, CUSTOMER_FIELDS);
    case 'merchant':
      return checkBlock(v, [['id', 'str'], ['category', 'str'], ['country', 'str']]);
    case 'beneficiary':
      return checkBlock(v, [['account_id', 'str'], ['bank', 'str'], ['name', 'str']]);
    case 'counterparty': {
      checkBlock(v, [['account_id', 'str'], ['bank', 'str'], ['name', 'str']]);
      const o = v as JsonObject;
      // The key first_seen is required; its value may be null.
      if (!('first_seen' in o)) missing();
      if (o.first_seen !== null && parseDateDay(o.first_seen) === null) invalid();
      return;
    }
    case 'rules':
      return checkRuleset(v);
    case 'config':
      return checkConfig(v);
  }
}

function checkBlock(v: Json | undefined, fields: FieldSpec[]): void {
  if (!isObj(v)) invalid();
  const o = v as JsonObject;
  for (const [k, kind] of fields) checkValue(o[k], kind);
}

function checkRuleset(v: Json | undefined): void {
  if (!isObj(v)) invalid();
  const o = v as JsonObject;
  checkValue(o.version, 'str');
  if (!present(o.default)) missing();
  checkBlock(o.default, [['decision', e(...DECISIONS)], ['reason', e(...REASONS)]]);
  if (!present(o.rules)) missing();
  if (!Array.isArray(o.rules)) invalid();
  for (const r of o.rules as Json[]) {
    if (!present(r)) missing();
    checkBlock(r, [['id', 'str'], ['priority', 'int'], ['enabled', 'bool'], ['text', 'str']]);
  }
}

function checkConfig(v: Json | undefined): void {
  if (!isObj(v)) invalid();
  const o = v as JsonObject;
  checkValue(o.night_start, 'ts');
  checkValue(o.night_end, 'ts');
  checkValue(o.hold_capacity_per_hour, 'int');
  checkValue(o.gap_timeout_ms, 'int');
  if (!present(o.accounts)) missing();
  if (!Array.isArray(o.accounts)) invalid();
  for (const a of o.accounts as Json[]) {
    checkBlock(a, [['account_id', 'str'], ['customer_id', 'str'], ['balance', 'int']]);
  }
  checkValue(o.rules, 'rules');
}

/**
 * Stateless validation. Returns an error code or null.
 * Order: MISSING_FIELD (envelope) -> UNKNOWN_TYPE -> envelope values -> type-specific fields.
 */
export function validateEvent(body: unknown): ErrorCode | null {
  if (!isObj(body)) return 'MALFORMED_JSON';
  const o = body as JsonObject;
  try {
    for (const k of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
      if (!present(o[k])) missing();
    }
    if (typeof o.type !== 'string') invalid();
    if (!EVENT_TYPES.has(o.type as string)) throw new Bad('UNKNOWN_TYPE');
    checkValue(o.session_id, 'str');
    checkValue(o.seq, 'posint');
    if (o.type === 'SESSION_START' && o.seq !== 1) invalid();
    checkValue(o.ts, 'ts');
    checkValue(o.received_at, 'ts');
    for (const [k, kind] of SPECS[o.type as string]) checkValue(o[k], kind);
    // memo (transfers and MFS cash-outs only) is optional (absent or null) but must be a string when present;
    // on any other event type it is not a listed field and is ignored.
    if (MEMO_TYPES.has(o.type as string) && present(o.memo) && typeof o.memo !== 'string') invalid();
    return null;
  } catch (err) {
    if (err instanceof Bad) return err.code;
    throw err;
  }
}

export function asEvent(body: unknown): NwEvent {
  return body as NwEvent;
}
