/** Strict Structured Outputs schema for one compiled rule (Rule Language §1.1). */
import { allowedFacts } from './facts';

export const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing'] as const;
export const DECISIONS = ['APPROVE', 'HOLD', 'DECLINE'] as const;
export const REASON_CODES = [
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
] as const;
/** Deepest chain of all / any / not (Rule Language §1.1: at most 5 levels of nesting). */
export const MAX_NESTING = 5;

type S = Record<string, unknown>;

const scalar: S[] = [{ type: 'string' }, { type: 'integer' }, { type: 'boolean' }];

function leaf(): S {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['fact', 'op', 'value'],
    properties: {
      fact: { type: 'string', enum: allowedFacts() },
      op: { type: 'string', enum: [...OPS] },
      // is_missing ignores the value: send null. Lists are arrays of scalars.
      value: { anyOf: [...scalar, { type: 'null' }, { type: 'array', items: { anyOf: scalar } }] },
    },
  };
}

/** condition at nesting level d: a leaf, or (while d <= MAX_NESTING) a group holding conditions of level d+1. */
function defs(): Record<string, S> {
  const out: Record<string, S> = {};
  for (let d = 1; d <= MAX_NESTING + 1; d++) {
    const variants: S[] = [leaf()];
    if (d <= MAX_NESTING) {
      const child = { $ref: `#/$defs/c${d + 1}` };
      variants.push(
        { type: 'object', additionalProperties: false, required: ['all'], properties: { all: { type: 'array', items: child } } },
        { type: 'object', additionalProperties: false, required: ['any'], properties: { any: { type: 'array', items: child } } },
        { type: 'object', additionalProperties: false, required: ['not'], properties: { not: child } },
      );
    }
    out[`c${d}`] = { anyOf: variants };
  }
  return out;
}

export function buildRuleSchema(): S {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'explanation', 'rule'],
    properties: {
      status: { type: 'string', enum: ['compiled', 'cannot_compile'] },
      explanation: { type: 'string' },
      rule: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            additionalProperties: false,
            required: ['when', 'decision', 'reason', 'freeze', 'stop'],
            properties: {
              when: { $ref: '#/$defs/c1' },
              decision: { type: 'string', enum: [...DECISIONS] },
              reason: { type: 'string', enum: [...REASON_CODES] },
              freeze: { type: 'boolean' },
              stop: { type: 'boolean' },
            },
          },
        ],
      },
    },
    $defs: defs(),
  };
}
