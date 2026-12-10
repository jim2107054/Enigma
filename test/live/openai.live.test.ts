/**
 * Optional live check against the real OpenAI API using YOUR local key (never run by `npm test`).
 *   1. put OPENAI_API_KEY / OPENAI_MODEL (and optionally OPENAI_TIMEOUT_MS) in .env.local
 *   2. npm run test:live
 * Only static rule wording is sent. The key is never printed.
 */
import { describe, expect, it } from 'vitest';
import { RuleCompileService } from '../../src/compile-service';
import { loadLocalEnv } from '../../src/config';
import { llmFromEnv } from '../../src/llm/openai-client';
import { rs } from '../helpers';

loadLocalEnv();
const cfg = process.env.npm_lifecycle_event === 'test:live' ? llmFromEnv() : null;

describe.skipIf(!cfg)('live OpenAI rule compilation', () => {
  const compile = async (text: string) => {
    const svc = new RuleCompileService({ llm: cfg!.llm, timeoutMs: cfg!.timeoutMs });
    const plan = svc.plan(rs([{ id: 'R-LIVE', priority: 1, text }]) as any);
    if (plan.state !== 'needs_llm') throw new Error(`expected the parser to hand this rule over, got ${plan.state}`);
    const t0 = Date.now();
    const out = await plan.run(Date.now() + 7500);
    return { out, ms: Date.now() - t0, svc };
  };

  it('translates wording the parser cannot read into a validated rule with the deterministic outcome', async () => {
    const { out, ms } = await compile('If the transfer amount exceeds 1000 Taka, hold it as mule activity, and keep checking the rest.');
    console.log(`live compile took ${ms} ms`);
    expect(out.ok).toBe(true);
    if (out.ok) {
      const r = out.ruleset.rules[0];
      expect(r.then).toEqual({ decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false });
      expect(r.stop).toBe(false);
      expect(JSON.stringify(r.when)).toContain('event.amount');
    }
    expect(ms).toBeLessThan(7500);
  }, 15000);

  it('refuses to invent a mapping for a quantity the table does not define', async () => {
    const { out } = await compile('If the customer is a premium member, hold it as mule activity, and keep checking the rest.');
    expect(out.ok).toBe(false);
  }, 15000);
});
