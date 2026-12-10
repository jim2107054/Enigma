/**
 * The vocabulary a model-written rule may use. Features and built-ins come from the one registry in
 * features.ts; this file only adds the event-field allowlist (Rule Language §2, "Event fields").
 */
import { AGE_BANDS, ENTRY_MODES, RAILS, SEGMENTS, VERDICTS } from '../validate';
import { BUILTIN_NAMES, FEATURES } from '../features';
import { EVENT_TYPES } from '../types';

export const EVENT_FIELD_ALLOWLIST: readonly string[] = [
  'event.type',
  'event.amount',
  'event.account_id',
  'event.customer.id',
  'event.customer.segment',
  'event.customer.age_band',
  'event.customer.account_age_days',
  'event.customer.last_active_days',
  'event.customer.avg_monthly_out',
  'event.customer.home_geo',
  'event.geo',
  'event.device_id',
  'event.rail',
  'event.memo',
  'event.counterparty.account_id',
  'event.counterparty.bank',
  'event.counterparty.name',
  'event.counterparty.first_seen',
  'event.agent_id',
  'event.card_id',
  'event.merchant.id',
  'event.merchant.category',
  'event.merchant.country',
  'event.entry_mode',
  'event.biller_category',
  'event.source',
  'event.source_country',
  'event.success',
  'event.old_device_id',
  'event.new_device_id',
  'event.method',
  'event.beneficiary.account_id',
  'event.beneficiary.bank',
  'event.beneficiary.name',
  'event.ref_seq',
  'event.verdict',
];

/** Published enum fields: a string value must be one of these (plain words in the text may name them). */
export const ENUM_FACTS: Readonly<Record<string, readonly string[]>> = {
  'event.type': [...EVENT_TYPES],
  'event.rail': RAILS,
  'event.customer.segment': SEGMENTS,
  'event.customer.age_band': AGE_BANDS,
  'event.entry_mode': ENTRY_MODES,
  'event.verdict': VERDICTS,
};

export function featureNames(): string[] {
  return Object.keys(FEATURES);
}

/** The only placeholder a model may use for a quantity absent from the published table. */
export const MISSING_QUANTITY = 'undefined.quantity';

/** Every keyword a model may emit, including the missing-quantity sentinel. */
export function allowedFacts(): string[] {
  return [...featureNames(), ...BUILTIN_NAMES, ...EVENT_FIELD_ALLOWLIST, MISSING_QUANTITY].sort();
}

const ALLOWED = new Set(allowedFacts());
export const isAllowedFact = (f: string): boolean => ALLOWED.has(f);
