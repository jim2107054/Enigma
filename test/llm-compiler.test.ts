import { describe, expect, it } from 'vitest';
import { classifyText, compileText } from '../src/compiler';
import { RuleCompileService } from '../src/compile-service';
import { FEATURES, BUILTIN_NAMES } from '../src/features';
import { allowedFacts, EVENT_FIELD_ALLOWLIST } from '../src/llm/facts';
import { llmFromEnv, OpenAiRuleLlm } from '../src/llm/openai-client';
import { buildInput, buildInstructions, describeFeature, FILTER_NOTES, PROMPT_VERSION } from '../src/llm/prompt';
import { buildRuleSchema, MAX_NESTING } from '../src/llm/schema';
import { LlmRejection, validateModelRule } from '../src/llm/validate-output';
import { compiledOut, FakeLlm, gate, UNSUP_OUTCOME, UNSUP_TEXT, UNSUP_WHEN } from './llm-helpers';
import { rs } from './helpers';

const IF = (c: string) => `If ${c}, hold it as mule activity, and keep checking the rest.`;

describe('compiler classification: ok / undefined_quantity / unsupported_syntax / malformed', () => {
  it('ok: fully understood wording', () => {
    expect(classifyText(IF('the amount is 50000 Taka or more')).kind).toBe('ok');
  });
  it('undefined_quantity: risk score, a window the table lacks, a count on a non-numeric field', () => {
    for (const c of [
      "the customer's risk score is 80 or more",
      'the number of failed logins by the same customer in the 15 minutes before this one is 2 or more',
      "the customer's device was seen on 3 or more accounts",
    ]) {
      const r = classifyText(IF(c));
      expect(r.kind, c).toBe('undefined_quantity');
    }
  });
  it('unsupported_syntax: readable outcome, unreadable condition', () => {
    const r = classifyText(UNSUP_TEXT);
    expect(r.kind).toBe('unsupported_syntax');
    if (r.kind === 'unsupported_syntax') expect(r.outcome).toEqual(UNSUP_OUTCOME);
    expect(classifyText(IF('the customer is a premium member')).kind).toBe('unsupported_syntax');
  });
  it('malformed: no outcome statement, no decision, no reason, no condition', () => {
    for (const t of [
      'Blorp flurb wibble.',
      'If the amount is 5 Taka or more, hold it as mule activity.',
      'If the amount is 5 Taka or more, flag it as card testing, and keep checking the rest.',
      'If the amount is 5 Taka or more, hold it, and keep checking the rest.',
      'Decline it as card testing, and keep checking the rest.',
      '',
    ]) {
      expect(classifyText(t).kind, t).toBe('malformed');
    }
  });
  it('the legacy compileText is unchanged: undefined quantities still compile', () => {
    expect(() => compileText(IF("the customer's risk score is 80 or more"))).not.toThrow();
  });
});

describe('one registry: schema, prompt and validator share features.ts', () => {
  // transcribed independently from the keyword table of Night_Watch_Rule_Language.pdf
  const PDF_FEATURES = [
    'agents_90m', 'bills_20m', 'card_30m', 'card_cnt_5m', 'card_count_10m', 'card_max_120m', 'card_max_30m',
    'card_txn_15m', 'cash_count_60m', 'cash_max_45m', 'cashouts_10m', 'cp_senders_30m', 'cust_amt_60m', 'dev_big_60m',
    'dev_fail_30m', 'dev_people_60m', 'devices_60m', 'failed_25m', 'failed_logins_20m', 'failed_logins_30m',
    'failed_logins_45m', 'failed_logins_60m', 'last_memo', 'last_out_memo', 'last_reset_method',
    'mins_since_device_change', 'mins_since_fail', 'mins_since_login', 'mins_since_out', 'mins_since_reset',
    'mins_since_sim_swap', 'new_device', 'out_cnt_60m', 'out_count_10m', 'out_count_15m', 'out_count_20m',
    'out_count_25m', 'out_count_30m', 'out_new_sum_90m', 'out_sum_15m', 'out_sum_30m', 'out_sum_30m_inc',
    'out_sum_60m', 'out_sum_90m', 'payers_60m', 'senders_15m', 'senders_to_cp_60m', 'small_card_10m', 'tr_max_60m',
  ].map((n) => `f.${n}`);
  const PDF_BUILTINS = [
    'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg', 'counterparty.is_new',
    'counterparty.first_seen_days', 'counterparty.confirmed_fraud', 'counterparty.mins_since_beneficiary_add',
  ];
  const PDF_EVENT_FIELDS = [
    'type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band', 'customer.account_age_days',
    'customer.last_active_days', 'customer.avg_monthly_out', 'customer.home_geo', 'geo', 'device_id', 'rail', 'memo',
    'counterparty.account_id', 'counterparty.bank', 'counterparty.name', 'counterparty.first_seen', 'agent_id',
    'card_id', 'merchant.id', 'merchant.category', 'merchant.country', 'entry_mode', 'biller_category', 'source',
    'source_country', 'success', 'old_device_id', 'new_device_id', 'method', 'beneficiary.account_id',
    'beneficiary.bank', 'beneficiary.name', 'ref_seq', 'verdict',
  ].map((n) => `event.${n}`);

  it('the registry has exactly the features and built-in facts of the PDF table', () => {
    expect(Object.keys(FEATURES).sort()).toEqual([...PDF_FEATURES].sort());
    expect([...BUILTIN_NAMES].sort()).toEqual([...PDF_BUILTINS].sort());
    expect([...EVENT_FIELD_ALLOWLIST].sort()).toEqual([...PDF_EVENT_FIELDS].sort());
    expect(PDF_FEATURES.length).toBe(49);
  });
  it('the schema enumerates exactly the allowed facts and one missing-quantity sentinel', () => {
    const facts = (JSON.stringify(buildRuleSchema()).match(/"fact":\{"type":"string","enum":(\[[^\]]*\])/) ?? [])[1];
    expect(JSON.parse(facts).sort()).toEqual(allowedFacts());
    expect(allowedFacts().filter((f) => f.startsWith('undefined.'))).toEqual(['undefined.quantity']);
  });
  it('the schema is strict everywhere and allows exactly MAX_NESTING levels of groups', () => {
    const walk = (n: any): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n || typeof n !== 'object') return;
      if (n.type === 'object') {
        expect(n.additionalProperties).toBe(false);
        expect([...(n.required ?? [])].sort()).toEqual(Object.keys(n.properties ?? {}).sort());
      }
      Object.values(n).forEach(walk);
    };
    const schema: any = buildRuleSchema();
    walk(schema);
    expect(MAX_NESTING).toBe(5);
    expect(Object.keys(schema.$defs)).toHaveLength(MAX_NESTING + 1);
    expect(JSON.stringify(schema.$defs[`c${MAX_NESTING + 1}`])).not.toContain('"all"'); // deepest level: leaves only
  });
  it('every feature is documented in the prompt and every filtered feature has a filter note', () => {
    const doc = buildInstructions();
    for (const [n, d] of Object.entries(FEATURES)) {
      expect(doc, n).toContain(`${n}: ${describeFeature(n)}`);
      if (d.filter) expect(FILTER_NOTES[n], `${n} filter note`).toBeTruthy();
    }
    for (const n of Object.keys(FILTER_NOTES)) expect(FEATURES[n], n).toBeTruthy();
  });
  it('the prompt carries rule documentation only: no data placeholders, and the input is just the rule text', () => {
    expect(buildInput('hello rule')).toContain('hello rule');
    expect(buildInstructions()).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(PROMPT_VERSION).toBeTruthy();
  });
});

describe('local validation of model output', () => {
  const ok = (when: unknown, text = UNSUP_TEXT, out: Record<string, unknown> = {}) =>
    validateModelRule(compiledOut(when, out), text, UNSUP_OUTCOME as any);
  const rejects = (fn: () => unknown, code?: string) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(LlmRejection);
      if (code) expect((e as LlmRejection).code).toBe(code);
      return;
    }
    throw new Error('expected a rejection');
  };

  it('accepts a valid rule and rebuilds it', () => {
    expect(ok(UNSUP_WHEN)).toEqual(UNSUP_WHEN);
    // the text must support what the rule says (grounding): these texts talk about a missing memo / a negated group
    const memoText = 'If the memo is missing or null, hold it as mule activity, and keep checking the rest.';
    expect(ok({ fact: 'event.memo', op: 'is_missing', value: null }, memoText)).toEqual({ fact: 'event.memo', op: 'is_missing' });
    const notText = 'If the transfer amount exceeds 1000 Taka, and it is not the case that any one of an empty list of conditions is true, hold it as mule activity, and keep checking the rest.';
    expect(ok({ all: [UNSUP_WHEN, { not: { any: [] } }] }, notText)).toEqual({ all: [UNSUP_WHEN, { not: { any: [] } }] });
  });

  it('preserves an undefined quantity next to a supported predicate and rejects a reversed boundary', () => {
    const text = "If both the transfer amount exceeds 1000 Taka and the customer's risk score is missing or null, hold it as mule activity, and keep checking the rest.";
    const missing = { fact: 'undefined.quantity', op: 'is_missing' };
    expect(ok({ all: [UNSUP_WHEN, { ...missing, value: null }] }, text)).toEqual({ all: [UNSUP_WHEN, missing] });
    rejects(() => ok({ ...UNSUP_WHEN, op: 'lt' }), 'invalid_rule');
    rejects(() => ok({ ...UNSUP_WHEN, op: 'eq' }), 'invalid_rule');
    rejects(() => ok({ ...UNSUP_WHEN, fact: 'undefined.quantity' }), 'invalid_rule');
  });
  it('rejects invented facts, undefined.* facts and unknown operators', () => {
    rejects(() => ok({ fact: 'f.risk_score', op: 'gt', value: 1000 }), 'invalid_rule');
    rejects(() => ok({ fact: 'undefined.llm', op: 'gt', value: 1000 }), 'invalid_rule');
    rejects(() => ok({ fact: 'event.amount', op: 'greater_than', value: 1000 }), 'invalid_rule');
    rejects(() => ok({ fact: 'f.failed_logins_15m', op: 'gte', value: 1000 }), 'invalid_rule'); // a window the table lacks
  });
  it('rejects wrong shapes, extra keys and wrong value types', () => {
    rejects(() => ok({ ...UNSUP_WHEN, extra: 1 }));
    rejects(() => ok({ fact: 'event.amount', op: 'gt', value: '1000' }));
    rejects(() => ok({ fact: 'event.amount', op: 'gt', value: 1000.5 }));
    rejects(() => ok({ fact: 'event.amount', op: 'in', value: 1000 }));
    rejects(() => ok({ fact: 'event.memo', op: 'contains_any', value: [1000] }));
    rejects(() => ok({ fact: 'event.memo', op: 'is_missing', value: 5 }));
    rejects(() => ok({ all: UNSUP_WHEN }));
    rejects(() => ok({ all: [], any: [] }));
    rejects(() => ok('x'));
  });
  it('rejects literals that are not in the rule text (no invented numbers or words)', () => {
    rejects(() => ok({ fact: 'event.amount', op: 'gt', value: 5000 }));
    rejects(() => ok({ fact: 'event.memo', op: 'eq', value: 'Cash' }));
    rejects(() => ok({ fact: 'event.rail', op: 'eq', value: 'SWIFT' }));
    // published enum values may be said in plain words, so they are checked against the enum instead
    expect(ok({ fact: 'event.rail', op: 'eq', value: 'RTGS' }, 'If the transfer was sent by RTGS, hold it as mule activity, and keep checking the rest.')).toBeTruthy();
    // quoted words from the text are fine
    const t = 'If the memo contains any of these, ignoring case: "Cash", hold it as mule activity, and keep checking the rest.';
    expect(validateModelRule(compiledOut({ fact: 'event.memo', op: 'contains_any', value: ['Cash'] }), t, UNSUP_OUTCOME as any)).toBeTruthy();
  });
  it('rejects an event.type condition the text does not say ("transfer amount" is only a modifier)', () => {
    const type = { fact: 'event.type', op: 'eq', value: 'TRANSFER' };
    rejects(() => ok({ all: [type, UNSUP_WHEN] }), 'invalid_rule');
    const said = "If it's a transfer and the amount exceeds 1000 Taka, hold it as mule activity, and keep checking the rest.";
    expect(ok({ all: [type, UNSUP_WHEN] }, said)).toBeTruthy();
  });
  it('limits nesting to 5 levels', () => {
    const text = 'If it is not the case that the transfer amount exceeds 1000 Taka, hold it as mule activity, and keep checking the rest.';
    let c: any = UNSUP_WHEN;
    for (let i = 0; i < MAX_NESTING; i++) c = { not: c };
    expect(ok(c, text)).toBeTruthy();
    rejects(() => ok({ not: c }, text));
  });
  it('strictly rejects any outcome that differs from the deterministic one', () => {
    rejects(() => ok(UNSUP_WHEN, UNSUP_TEXT, { decision: 'DECLINE' }), 'outcome_mismatch');
    rejects(() => ok(UNSUP_WHEN, UNSUP_TEXT, { reason: 'CARD_TESTING' }), 'outcome_mismatch');
    rejects(() => ok(UNSUP_WHEN, UNSUP_TEXT, { freeze: true }), 'outcome_mismatch');
    rejects(() => ok(UNSUP_WHEN, UNSUP_TEXT, { stop: true }), 'outcome_mismatch');
  });
  it('rejects cannot_compile and malformed output', () => {
    rejects(() => validateModelRule({ status: 'cannot_compile', explanation: '', rule: null }, UNSUP_TEXT, UNSUP_OUTCOME as any), 'cannot_compile');
    rejects(() => validateModelRule(null, UNSUP_TEXT, UNSUP_OUTCOME as any), 'malformed_output');
    rejects(() => validateModelRule({ status: 'compiled', explanation: '', rule: null }, UNSUP_TEXT, UNSUP_OUTCOME as any), 'malformed_output');
    rejects(() => validateModelRule({ status: 'compiled' }, UNSUP_TEXT, UNSUP_OUTCOME as any));
  });
});

describe('OpenAI Responses client wrapper (SDK faked)', () => {
  const call = () => ({ signal: new AbortController().signal, timeoutMs: 1000 });
  const fake = (impl: (body: any, opts: any) => Promise<any>) => {
    const seen: { body: any; opts: any }[] = [];
    return {
      seen,
      client: {
        responses: {
          create: async (body: any, opts: any) => {
            seen.push({ body, opts });
            return impl(body, opts);
          },
        },
      },
    };
  };
  const okRes = (obj: unknown) => ({ status: 'completed', output_text: JSON.stringify(obj), output: [] });

  it('sends a strict json_schema request with the rule text only, no retries, no storage', async () => {
    const f = fake(async () => okRes(compiledOut()));
    const out = await new OpenAiRuleLlm('m-1', f.client).compile(UNSUP_TEXT, call());
    expect(out).toEqual(compiledOut());
    const { body, opts } = f.seen[0];
    expect(body.model).toBe('m-1');
    expect(body.store).toBe(false);
    expect(body.text.format).toMatchObject({ type: 'json_schema', strict: true, name: 'night_watch_rule' });
    expect(body.input).toContain(UNSUP_TEXT);
    expect(opts.maxRetries).toBe(0);
    expect(opts.timeout).toBe(1000);
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });
  const code = async (impl: (b: any, o: any) => Promise<any>) => {
    try {
      await new OpenAiRuleLlm('m', fake(impl).client).compile(UNSUP_TEXT, call());
    } catch (e) {
      return (e as LlmRejection).code;
    }
    return 'no error';
  };
  it('maps refusal, incomplete, empty, non-JSON, API errors and timeouts to rejections', async () => {
    expect(await code(async () => ({ status: 'completed', output: [{ content: [{ type: 'refusal', refusal: 'no' }] }] }))).toBe('refusal');
    expect(await code(async () => ({ status: 'incomplete', output_text: '{"sta' }))).toBe('incomplete');
    expect(await code(async () => ({ status: 'completed', output_text: '' }))).toBe('malformed_output');
    expect(await code(async () => ({ status: 'completed', output_text: '{"status": ' }))).toBe('malformed_output');
    expect(await code(async () => { throw Object.assign(new Error('500'), { name: 'InternalServerError' }); })).toBe('api_error');
    expect(await code(async () => { throw Object.assign(new Error('t'), { name: 'APIConnectionTimeoutError' }); })).toBe('timeout');
  });
});

describe('hybrid compile service', () => {
  const rules = (...texts: string[]) => rs(texts.map((text, i) => ({ id: `R-${i}`, priority: (i + 1) * 10, text }))) as any;
  const run = async (svc: RuleCompileService, rulesetJson: any, ms = 2000) => {
    const plan = svc.plan(rulesetJson);
    if (plan.state === 'ready') return { ok: true as const, ruleset: plan.ruleset };
    if (plan.state === 'failed') return { ok: false as const, reason: plan.reason };
    return plan.run(Date.now() + ms);
  };

  it('uses the model only for unsupported wording and keeps the deterministic outcome', async () => {
    const llm = new FakeLlm();
    const svc = new RuleCompileService({ llm });
    const r = await run(svc, rules(UNSUP_TEXT));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.ruleset.rules[0]).toMatchObject({ id: 'R-0', when: UNSUP_WHEN, then: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false }, stop: false });
    }
    expect(llm.calls).toEqual([UNSUP_TEXT]);
  });
  it('never calls the model for ok, undefined_quantity or malformed rules', async () => {
    const llm = new FakeLlm();
    const svc = new RuleCompileService({ llm });
    const okText = IF('the amount is 50000 Taka or more');
    const undef = IF("the customer's risk score is 80 or more");
    expect((await run(svc, rules(okText, undef))).ok).toBe(true);
    expect((await run(svc, rules(okText, 'Blorp flurb wibble.'))).ok).toBe(false);
    expect(llm.calls).toEqual([]);
  });
  it('keeps undefined quantities as missing facts', async () => {
    const svc = new RuleCompileService({ llm: new FakeLlm() });
    const r = await run(svc, rules(IF("the customer's risk score is 80 or more")));
    expect(r.ok && (r.ruleset.rules[0].when as any).fact.startsWith('undefined.')).toBe(true);
  });
  it('fails without a model: unsupported wording is a compilation failure', async () => {
    const r = await run(new RuleCompileService({ llm: null }), rules(UNSUP_TEXT));
    expect(r.ok).toBe(false);
  });
  it('skips disabled rules entirely', async () => {
    const llm = new FakeLlm();
    const r = await run(new RuleCompileService({ llm }), rs([{ id: 'X', priority: 1, enabled: false, text: UNSUP_TEXT }]) as any);
    expect(r.ok).toBe(true);
    expect(llm.calls).toEqual([]);
  });
  it('rejects the whole ruleset on outcome mismatch', async () => {
    const llm = new FakeLlm(async () => compiledOut(UNSUP_WHEN, { decision: 'DECLINE' }));
    const r = await run(new RuleCompileService({ llm }), rules(IF('the amount is 5 Taka or more'), UNSUP_TEXT));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain('outcome_mismatch');
  });
  it('compiles atomically: one failing rule leaves no partial ruleset', async () => {
    const llm = new FakeLlm(async (t) => (t === UNSUP_TEXT ? compiledOut() : { status: 'cannot_compile', explanation: '', rule: null }));
    const other = IF('the customer is a premium member');
    const r = await run(new RuleCompileService({ llm }), rules(UNSUP_TEXT, other));
    expect(r.ok).toBe(false);
    expect('ruleset' in r).toBe(false);
  });
  it('fails on malformed output, refusal and API errors, and caches none of them', async () => {
    for (const impl of [
      async () => ({ nonsense: true }),
      async () => { throw new LlmRejection('refusal', 'no'); },
      async () => { throw new LlmRejection('api_error', 'boom'); },
      async () => { throw new Error('socket'); },
    ]) {
      const llm = new FakeLlm(impl);
      const svc = new RuleCompileService({ llm });
      expect((await run(svc, rules(UNSUP_TEXT))).ok).toBe(false);
      expect(svc.stats().cacheSize).toBe(0);
      expect((await run(svc, rules(UNSUP_TEXT))).ok).toBe(false);
      expect(llm.calls.length).toBe(2); // the failure was not cached
    }
  });
  it('times out at the per-call cap without inventing a rule', async () => {
    const llm = new FakeLlm(() => new Promise(() => {}));
    const svc = new RuleCompileService({ llm, timeoutMs: 80 });
    const t0 = Date.now();
    const r = await run(svc, rules(UNSUP_TEXT), 5000);
    expect(r.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(!r.ok && r.reason).toContain('timeout');
  });
  it('shrinks the call timeout to the remaining request budget, and makes no call when none is left', async () => {
    let seen = 0;
    const llm = new FakeLlm(async (_t, c) => {
      seen = c.timeoutMs;
      return compiledOut();
    });
    const svc = new RuleCompileService({ llm, timeoutMs: 4000 });
    await run(svc, rules(UNSUP_TEXT), 1000);
    expect(seen).toBeLessThanOrEqual(1000);
    expect(seen).toBeGreaterThan(0);
    const none = new FakeLlm();
    const r = await run(new RuleCompileService({ llm: none }), rules(UNSUP_TEXT), 0);
    expect(r.ok).toBe(false);
    expect(none.calls).toEqual([]);
  });
  it('caches successful compilations; the key depends on model and prompt version', async () => {
    const llm = new FakeLlm();
    const svc = new RuleCompileService({ llm });
    await run(svc, rules(UNSUP_TEXT));
    const second = await run(svc, rules(UNSUP_TEXT, ));
    expect(second.ok).toBe(true);
    // whitespace-only differences hit the same entry
    await run(svc, rules(`  ${UNSUP_TEXT.replace(' ', '   ')} `));
    expect(llm.calls.length).toBe(1);
    expect(svc.stats()).toMatchObject({ llmCalls: 1, cacheHits: 2, cacheSize: 1 });
    const other = new RuleCompileService({ llm: Object.assign(new FakeLlm(), { model: 'other-model' }) });
    expect(other.cacheKey(UNSUP_TEXT)).not.toBe(svc.cacheKey(UNSUP_TEXT));
    expect(svc.cacheKey(UNSUP_TEXT)).toMatch(/^[0-9a-f]{64}$/);
    expect(svc.cacheKey(UNSUP_TEXT)).not.toBe(svc.cacheKey(UNSUP_TEXT.toUpperCase()));
    expect(svc.cacheKey('memo is "rent  O’Neil"')).not.toBe(svc.cacheKey('memo is "rent O\'Neil"'));
  });
  it('shares one in-flight call between identical concurrent rulesets', async () => {
    const g = gate();
    const llm = new FakeLlm(async () => {
      await g.promise;
      return compiledOut();
    });
    const svc = new RuleCompileService({ llm });
    const a = run(svc, rules(UNSUP_TEXT));
    const b = run(svc, rules(UNSUP_TEXT));
    g.release();
    expect((await a).ok && (await b).ok).toBe(true);
    expect(llm.calls.length).toBe(1);
  });
  it('bounds the cache', async () => {
    const llm = new FakeLlm(async (t) => compiledOut({ fact: 'event.amount', op: 'gt', value: Number(/\d{4}/.exec(t)![0]) }));
    const svc = new RuleCompileService({ llm, cacheMax: 2 });
    for (const n of [1001, 1002, 1003]) {
      expect((await run(svc, rules(UNSUP_TEXT.replace('1000', String(n))))).ok).toBe(true);
    }
    expect(svc.stats().cacheSize).toBe(2);
  });
});

describe('model configuration from the environment', () => {
  it('sends the configured model and reasoning effort, medium by default, and keys the cache by both', async () => {
    const seen: any[] = [];
    const client = { responses: { create: async (b: any) => (seen.push(b), { status: 'completed', output_text: JSON.stringify(compiledOut()), output: [] }) } };
    const call = { signal: new AbortController().signal, timeoutMs: 1000 };
    await new OpenAiRuleLlm('any-model-id', client).compile(UNSUP_TEXT, call);
    await new OpenAiRuleLlm('any-model-id', client, 'low').compile(UNSUP_TEXT, call);
    expect(seen.map((b) => [b.model, b.reasoning])).toEqual([['any-model-id', { effort: 'medium' }], ['any-model-id', { effort: 'low' }]]);
    const a = new RuleCompileService({ llm: new OpenAiRuleLlm('m', client, 'low') });
    const b = new RuleCompileService({ llm: new OpenAiRuleLlm('m', client, 'medium') });
    expect(a.cacheKey(UNSUP_TEXT)).not.toBe(b.cacheKey(UNSUP_TEXT));
  });
  it('reads OPENAI_* variables; no key, no model or a bad effort turns the model path off (never another model)', () => {
    const base = { OPENAI_API_KEY: 'k', OPENAI_MODEL: 'm', OPENAI_TIMEOUT_MS: '4000' };
    expect(llmFromEnv(base)?.llm.model).toBe('m');
    expect(llmFromEnv(base)?.timeoutMs).toBe(4000);
    expect((llmFromEnv({ ...base, OPENAI_REASONING_EFFORT: 'low' })?.llm as any).cacheTag).toContain('effort=low');
    expect(llmFromEnv({ ...base, OPENAI_MODEL: '' })).toBeNull();
    expect(llmFromEnv({ ...base, OPENAI_API_KEY: '' })).toBeNull();
    expect(llmFromEnv({ ...base, OPENAI_REASONING_EFFORT: 'turbo' })).toBeNull();
  });
  it('model access, rate-limit and server errors fail safely without retry or fallback', async () => {
    for (const [status, text] of [[404, 'model_unavailable'], [403, 'access_denied'], [429, 'rate_limited'], [500, 'error']] as const) {
      let calls = 0;
      const client = { responses: { create: async () => { calls++; throw Object.assign(new Error('x'), { status, name: 'APIError' }); } } };
      await expect(new OpenAiRuleLlm('m', client).compile(UNSUP_TEXT, { signal: new AbortController().signal, timeoutMs: 100 })).rejects.toThrow(text);
      expect(calls).toBe(1);
    }
  });
});
