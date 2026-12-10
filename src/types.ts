export type Json = null | boolean | number | bigint | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };

export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE';
export type Reason =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';

export const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
export const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

export const EVENT_TYPES = new Set([
  'ANALYST_VERDICT',
  'BENEFICIARY_ADD',
  'BILL_PAY',
  'CARD_TXN',
  'DEVICE_CHANGE',
  'LOGIN',
  'MFS_CASHOUT',
  'PASSWORD_RESET',
  'REMITTANCE_IN',
  'RULES_UPDATE',
  'SALARY_CREDIT',
  'SESSION_END',
  'SESSION_START',
  'SIM_SWAP',
  'TRANSFER',
]);

/** A validated event. Shape is checked by validate.ts; fields are read dynamically. */
export interface NwEvent {
  session_id: string;
  seq: number;
  type: string;
  ts: string;
  received_at: string;
  [k: string]: Json | undefined;
}

// ---- compiled rules ----
export type Op =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains_any'
  | 'is_missing';

export type Condition =
  | { fact: string; op: Op; value?: Json }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Condition;
  then: { decision: Decision; reason: Reason; freeze: boolean };
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: { decision: Decision; reason: Reason };
  /** Enabled rules in evaluation order (priority, then id by code point). */
  rules: CompiledRule[];
  /** Facts read by enabled rules (excluding event.*), in first-appearance order. */
  factNames: string[];
}

export interface ApiResponse {
  decision: 'APPROVE' | 'HOLD' | 'DECLINE' | 'ACK';
  reason_codes: string[];
  matched_rules: string[];
  actions: { type: 'FREEZE'; account_id: string }[];
  balance_after?: number | bigint;
  facts?: Record<string, Json>;
  explanation?: string;
}

export interface Stored {
  status: number;
  body: unknown;
  hash: string;
}
