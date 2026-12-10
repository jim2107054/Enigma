/**
 * Hybrid rule compiler.
 *   deterministic parser first; the model only for rules the parser classifies as unsupported_syntax.
 *   ok / undefined_quantity use the parser's output, malformed never reaches the model.
 * A ruleset is compiled atomically: either every enabled rule compiles or the whole ruleset fails.
 * No transaction is ever decided here; the model only writes the `when` of a rule, and only after strict validation.
 */
import { createHash } from 'crypto';
import { ClassifiedRule, classifyText, collapseOutsideQuotes, OutcomeParts } from './compiler';
import { buildRuleset } from './evaluator';
import { DEFAULT_TIMEOUT_MS, RuleLlm } from './llm/openai-client';
import { PROMPT_VERSION } from './llm/prompt';
import { LlmRejection, validateModelRule } from './llm/validate-output';
import { CompiledRule, CompiledRuleset, Condition, Decision, JsonObject, Reason } from './types';

export type CompileOutcome = { ok: true; ruleset: CompiledRuleset } | { ok: false; reason: string; ruleId?: string };

export type RulesetPlan =
  | { state: 'ready'; ruleset: CompiledRuleset }
  | { state: 'failed'; reason: string; ruleId?: string }
  /** `run` settles by `deadlineAt` (epoch ms) at the latest and never rejects. */
  | { state: 'needs_llm'; ruleIds: string[]; run: (deadlineAt: number) => Promise<CompileOutcome> };

export interface CompileServiceOptions {
  llm: RuleLlm | null;
  /** Per-call cap in ms (OPENAI_TIMEOUT_MS); the remaining request budget can only lower it. */
  timeoutMs?: number;
  cacheMax?: number;
  now?: () => number;
  /**
   * Also send rules the parser read (ok / undefined_quantity) to the model. A validated model reading is used; if the
   * model refuses, fails or runs out of time, the parser's reading is kept, so this never causes a 422 by itself.
   */
  crossCheck?: boolean;
}

export interface CompileStats {
  llmCalls: number;
  cacheHits: number;
  cacheSize: number;
}

/** Whitespace inside quoted literals is significant ("a  b" differs from "a b"), so it is kept in the cache key. */
const normaliseText = (t: string): string => collapseOutsideQuotes(t.replace(/[“”„]/g, '"')).trim();

interface Item {
  id: string;
  priority: number;
  text: string;
  cls: ClassifiedRule;
}

export class RuleCompileService {
  private llm: RuleLlm | null;
  private timeoutMs: number;
  private cacheMax: number;
  private now: () => number;
  private crossCheck: boolean;
  private cache = new Map<string, Condition>();
  /** Cache keys of parser-readable rules the model deterministically refused (cross-check only). */
  private refused = new Set<string>();
  private inflight = new Map<string, Promise<Condition>>();
  llmCalls = 0;
  cacheHits = 0;

  constructor(opts: CompileServiceOptions = { llm: null }) {
    this.llm = opts.llm;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheMax = opts.cacheMax ?? 500;
    this.now = opts.now ?? Date.now;
    this.crossCheck = opts.crossCheck ?? false;
  }

  get llmEnabled(): boolean {
    return this.llm !== null;
  }

  stats(): CompileStats {
    return { llmCalls: this.llmCalls, cacheHits: this.cacheHits, cacheSize: this.cache.size };
  }

  cacheKey(text: string): string {
    return createHash('sha256')
      .update(`${this.llm ? (this.llm.cacheTag ?? this.llm.model) : ''}\u0000${PROMPT_VERSION}\u0000${normaliseText(text)}`)
      .digest('hex');
  }

  /** Synchronous part: classify every enabled rule. Never touches the network. */
  plan(rs: JsonObject): RulesetPlan {
    const rules = rs.rules as JsonObject[];
    const def = rs.default as { decision: Decision; reason: Reason };
    const items: Item[] = [];
    for (const r of rules) {
      if (r.enabled !== true) continue; // a disabled rule is skipped completely
      const text = String(r.text);
      let cls: ClassifiedRule;
      try {
        cls = classifyText(text);
      } catch (e) {
        cls = { kind: 'malformed', details: [(e as Error).message] };
      }
      const id = String(r.id);
      if (cls.kind === 'malformed') return { state: 'failed', reason: `rule ${id}: ${cls.details.join('; ')}`, ruleId: id };
      items.push({ id, priority: r.priority as number, text, cls });
    }
    const version = String(rs.version);
    const finish = (conds: Map<string, Condition>): CompiledRuleset => {
      const out: CompiledRule[] = items.map((it) => {
        if (it.cls.kind === 'ok' || it.cls.kind === 'undefined_quantity') {
          const c = it.cls.compiled;
          // cross-check: a validated model reading replaces the parser's; otherwise the parser's reading stands
          return { id: it.id, priority: it.priority, enabled: true, when: conds.get(it.id) ?? c.when, then: c.then, stop: c.stop };
        }
        if (it.cls.kind !== 'unsupported_syntax') throw new Error('malformed rule reached finish');
        const o = it.cls.outcome;
        return {
          id: it.id,
          priority: it.priority,
          enabled: true,
          when: conds.get(it.id)!,
          then: { decision: o.decision, reason: o.reason, freeze: o.freeze },
          stop: o.stop,
        };
      });
      return buildRuleset(version, { decision: def.decision, reason: def.reason }, out);
    };

    const unsupported = items.filter((it) => it.cls.kind === 'unsupported_syntax');
    if (!this.llm) {
      if (unsupported.length === 0) return { state: 'ready', ruleset: finish(new Map()) };
      const u = unsupported[0];
      return { state: 'failed', reason: `rule ${u.id}: unsupported wording and no model configured`, ruleId: u.id };
    }
    const todo = this.crossCheck ? items.filter((it) => it.cls.kind === 'unsupported_syntax' || !this.refused.has(this.cacheKey(it.text))) : unsupported;
    if (todo.length === 0) return { state: 'ready', ruleset: finish(new Map()) };
    return {
      state: 'needs_llm',
      ruleIds: todo.map((u) => u.id),
      run: (deadlineAt) => this.runLlm(todo, deadlineAt, finish),
    };
  }

  private async runLlm(
    todo: Item[],
    deadlineAt: number,
    finish: (c: Map<string, Condition>) => CompiledRuleset,
  ): Promise<CompileOutcome> {
    const ctl = new AbortController();
    const conds = new Map<string, Condition>();
    let failure: CompileOutcome | null = null;
    const fail = (it: Item, e: unknown): void => {
      if (failure) return;
      const msg = e instanceof LlmRejection ? `${e.code}: ${e.message}` : `unexpected: ${(e as Error)?.message ?? e}`;
      failure = { ok: false, reason: `rule ${it.id}: ${msg}`, ruleId: it.id };
      ctl.abort(); // atomic: one failure ends the others
    };
    // the whole ruleset gives up at the deadline whatever the network does
    const timer = setTimeout(() => ctl.abort(), Math.max(0, deadlineAt - this.now()));
    try {
      await Promise.all(
        todo.map(async (it) => {
          try {
            conds.set(it.id, await this.conditionFor(it, deadlineAt, ctl.signal));
          } catch (e) {
            if (it.cls.kind === 'ok' || it.cls.kind === 'undefined_quantity') {
              // the parser's reading is the fallback; remember a deterministic refusal so it is not asked again
              if (e instanceof LlmRejection && !['timeout', 'budget_exhausted'].includes(e.code)) this.refused.add(this.cacheKey(it.text));
              return;
            }
            fail(it, ctl.signal.aborted && !failure ? new LlmRejection('timeout', 'deadline reached') : e);
          }
        }),
      );
    } finally {
      clearTimeout(timer);
    }
    if (failure) return failure;
    return { ok: true, ruleset: finish(conds) };
  }

  private async conditionFor(it: Item, deadlineAt: number, signal: AbortSignal): Promise<Condition> {
    const cls = it.cls;
    let outcome: OutcomeParts;
    let confirmed: Condition[] = [];
    if (cls.kind === 'unsupported_syntax') {
      outcome = cls.outcome;
      confirmed = cls.confirmed ?? [];
    } else if (cls.kind === 'ok' || cls.kind === 'undefined_quantity') {
      // cross-check: the parser's leaves are not forced on the model (they may be the very mistake being checked)
      outcome = { decision: cls.compiled.then.decision, reason: cls.compiled.then.reason, freeze: !!cls.compiled.then.freeze, stop: cls.compiled.stop };
    } else throw new Error('malformed rule reached the model');
    const key = this.cacheKey(it.text);
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit); // LRU touch
      this.cacheHits++;
      return hit;
    }
    let p = this.inflight.get(key);
    if (!p) {
      p = this.callModel(it.text, outcome, deadlineAt, key, confirmed);
      this.inflight.set(key, p);
      const clear = (): void => {
        this.inflight.delete(key);
      };
      p.then(clear, clear);
    }
    // a waiter never waits past its own cancellation
    return await new Promise<Condition>((resolve, reject) => {
      const onAbort = (): void => reject(new LlmRejection('timeout', 'cancelled'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      p!.then(
        (c) => {
          signal.removeEventListener('abort', onAbort);
          resolve(c);
        },
        (e) => {
          signal.removeEventListener('abort', onAbort);
          reject(e);
        },
      );
    });
  }

  private async callModel(text: string, outcome: OutcomeParts, deadlineAt: number, key: string, confirmed: readonly Condition[] = []): Promise<Condition> {
    const remaining = deadlineAt - this.now();
    if (remaining <= 50) throw new LlmRejection('budget_exhausted', 'no request time left for the model');
    const timeoutMs = Math.min(this.timeoutMs, remaining);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    this.llmCalls++;
    let raw: unknown;
    try {
      raw = await Promise.race([
        this.llm!.compile(text, { signal: ctl.signal, timeoutMs }),
        new Promise<never>((_, rej) => ctl.signal.addEventListener('abort', () => rej(new LlmRejection('timeout', 'model call timed out')), { once: true })),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const when = validateModelRule(raw, text, outcome, text.replace(/[‘’ʼ]/g, "'").replace(/[“”„]/g, '"'), confirmed);
    // only fully validated results are cached
    this.cache.set(key, when);
    while (this.cache.size > this.cacheMax) this.cache.delete(this.cache.keys().next().value as string);
    return when;
  }
}
