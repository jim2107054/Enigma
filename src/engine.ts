import { createHash } from 'crypto';
import { RuleCompileService } from './compile-service';
import { buildRuleset, CombineMode, evaluate } from './evaluator';
import { exactInteger, stringifyExact } from './exact-json';
import { FactContext, getPath, HistEntry } from './features';
import { dhakaHourBucket, parseTs } from './time';
import { ApiResponse, CompiledRuleset, Decision, Json, JsonObject, MONEY_IN, MONEY_OUT, NwEvent } from './types';
import { cleanEvent, ErrorCode, validateEvent } from './validate';

export interface HttpResult {
  status: number;
  body: unknown;
}

interface Pending {
  event: NwEvent;
  hash: string;
  arrivedAt: number;
  promise: Promise<HttpResult>;
  resolve: (r: HttpResult) => void;
  /** The seq slot is reserved but the rules are still being compiled by the model: never skipped, never processed yet. */
  compiling: boolean;
  /** Result of compiling the event's ruleset (SESSION_START / RULES_UPDATE only). */
  pre?: Precompiled;
  /** The account check could not run on arrival (session not configured yet): repeat it when the turn comes. */
  recheckAccounts: boolean;
}

type Precompiled = { ruleset: CompiledRuleset } | { failed: true };

interface Hold {
  account: string;
  amount: bigint;
  internalTo: string | null;
  open: boolean;
}

interface Stored extends HttpResult {
  hash: string;
}

const err = (status: number, code: ErrorCode): HttpResult => ({ status, body: { error: code } });
const ACK = (): ApiResponse => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

/** Canonical JSON (sorted keys) of an event, excluding received_at (network delay differs per delivery). */
function eventHash(ev: NwEvent): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(v as object).sort()) {
        if (k === 'received_at' && v === ev) continue;
        o[k] = canon((v as Record<string, unknown>)[k]);
      }
      return o;
    }
    return v;
  };
  return createHash('sha256').update(JSON.stringify(canon(ev))).digest('hex');
}

const MAX_WAIT_MS = 6000;
const HTTP_TIMEOUT_MS = 8000;
/** Official limit is 8 s per /decide; keep about 500 ms for serialisation and safety. */
export const REQUEST_BUDGET_MS = 7500;

export class Session {
  accounts = new Map<string, { customerId: string; balance: bigint }>();
  frozen = new Set<string>();
  ruleset: CompiledRuleset | null = null;
  holdCapacity = 0;
  gapMs = 1500;
  configured = false;

  nextSeq = 1;
  pending = new Map<number, Pending>();
  stored = new Map<number, Stored>();
  history: HistEntry[] = [];
  bySeq = new Map<number, HistEntry>();
  holds = new Map<number, Hold>();
  holdUsed = new Map<number, number>();
  confirmedFraud = new Set<string>();
  timer: NodeJS.Timeout | null = null;
  timerSeq = -1;
  lastActive = Date.now();

  constructor(public id: string) {}
}

export class Engine {
  sessions = new Map<string, Session>();

  constructor(
    private combine: CombineMode = 'severity',
    readonly compiler: RuleCompileService = new RuleCompileService({ llm: null }),
  ) {}

  /** Handle one parsed request body. */
  async handle(body: unknown): Promise<HttpResult> {
    const arrivedAt = Date.now();
    const code = validateEvent(body);
    if (code) return err(400, code);
    // fields the documents do not list for this event type are ignored everywhere (identity, features, facts)
    const ev = cleanEvent(body as JsonObject);

    let s = this.sessions.get(ev.session_id);
    if (!s) {
      if (ev.type !== 'SESSION_START') return err(400, 'UNKNOWN_SESSION');
      s = new Session(ev.session_id);
      this.sessions.set(ev.session_id, s);
    }
    s.lastActive = Date.now();

    const acctErr = this.checkAccounts(s, ev);
    if (acctErr) return err(400, acctErr);

    const hash = eventHash(ev);
    const done = s.stored.get(ev.seq);
    if (done) return done.hash === hash ? { status: done.status, body: done.body } : err(409, 'PAYLOAD_MISMATCH');
    const waiting = s.pending.get(ev.seq);
    if (waiting) return waiting.hash === hash ? waiting.promise : err(409, 'PAYLOAD_MISMATCH');
    if (ev.seq < s.nextSeq) return err(409, 'STALE_SEQ');

    let resolve!: (r: HttpResult) => void;
    const promise = new Promise<HttpResult>((r) => (resolve = r));
    const p: Pending = {
      event: ev,
      hash,
      arrivedAt,
      promise,
      resolve,
      compiling: false,
      recheckAccounts: !s.configured && (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)),
    };
    // reserve the seq slot first; compilation (possibly a network call) happens outside the ordered, synchronous path
    s.pending.set(ev.seq, p);
    if (ev.type === 'SESSION_START' || ev.type === 'RULES_UPDATE') this.prepareRules(s, p);
    this.drain(s);
    return promise;
  }

  /** Classify the ruleset; if the model is needed, mark the slot as compiling and finish in the background. */
  private prepareRules(s: Session, p: Pending): void {
    const ev = p.event;
    const rules = (ev.type === 'SESSION_START' ? (ev.config as JsonObject).rules : ev.rules) as JsonObject;
    let plan;
    try {
      plan = this.compiler.plan(rules);
    } catch (e) {
      p.pre = { failed: true };
      return;
    }
    if (plan.state === 'ready') p.pre = { ruleset: plan.ruleset };
    else if (plan.state === 'failed') p.pre = { failed: true };
    else {
      p.compiling = true;
      // never later than 7.5 s after the oldest request still waiting in this night
      let oldest = p.arrivedAt;
      for (const q of s.pending.values()) oldest = Math.min(oldest, q.arrivedAt);
      void plan.run(oldest + REQUEST_BUDGET_MS).then((out) => {
        p.pre = out.ok ? { ruleset: out.ruleset } : { failed: true };
        p.compiling = false;
        this.drain(s);
      });
    }
  }

  private checkAccounts(s: Session, ev: NwEvent): ErrorCode | null {
    if (!s.configured) return null;
    if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) {
      if (!s.accounts.has(ev.account_id as string)) return 'UNKNOWN_ACCOUNT';
      if (ev.type === 'TRANSFER' && ev.rail === 'INTERNAL') {
        const cp = getPath(ev, 'counterparty.account_id');
        if (typeof cp !== 'string' || !s.accounts.has(cp)) return 'UNKNOWN_ACCOUNT';
      }
    }
    return null;
  }

  /** Process every contiguous buffered event, then arm the gap timer if something is still waiting. */
  private drain(s: Session): void {
    for (;;) {
      const p = s.pending.get(s.nextSeq);
      if (!p || p.compiling) break; // a reserved slot waiting for compilation is never skipped
      s.pending.delete(s.nextSeq);
      const late = p.recheckAccounts ? this.checkAccounts(s, p.event) : null;
      if (late) {
        // a 400 changes nothing and does not take its seq's turn: not stored, next_seq not advanced
        p.resolve(err(400, late));
        continue;
      }
      if ((MONEY_IN.has(p.event.type) || MONEY_OUT.has(p.event.type)) && Date.now() - p.arrivedAt >= HTTP_TIMEOUT_MS) {
        // A timed-out money event cannot affect the night's money or history.
        s.nextSeq++;
        p.resolve(err(504, 'INTERNAL'));
        continue;
      }
      let result: HttpResult;
      try {
        result = this.process(s, p.event, p.pre);
      } catch (e) {
        console.error('process error', e);
        p.resolve(err(500, 'INTERNAL'));
        continue;
      }
      s.stored.set(p.event.seq, { ...result, hash: p.hash });
      s.nextSeq = p.event.seq + 1;
      p.resolve(result);
    }
    this.armTimer(s);
  }

  private armTimer(s: Session): void {
    // the head of the queue waiting for compilation is not a missing seq: no gap timer until it is done
    if (s.pending.size === 0 || s.pending.has(s.nextSeq)) {
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      s.timerSeq = -1;
      return;
    }
    if (s.timer && s.timerSeq === s.nextSeq) return;
    if (s.timer) clearTimeout(s.timer);
    s.timerSeq = s.nextSeq;
    // the official gap timeout, shortened only when the oldest waiting request would otherwise pass the 8 s budget
    let oldest = Infinity;
    for (const q of s.pending.values()) oldest = Math.min(oldest, q.arrivedAt);
    const left = Math.max(0, oldest + REQUEST_BUDGET_MS - Date.now());
    s.timer = setTimeout(() => this.onGap(s), Math.min(s.gapMs, MAX_WAIT_MS, left));
  }

  /** The gap timeout elapsed: give up the missing seq(s) and carry on. */
  private onGap(s: Session): void {
    s.timer = null;
    if (s.pending.size === 0 || s.pending.has(s.nextSeq)) {
      this.drain(s);
      return;
    }
    // One gap timeout per run of missing seqs: give up every missing seq below the earliest waiting event at once.
    s.nextSeq = Math.min(...s.pending.keys());
    this.drain(s);
  }

  // ---------------------------------------------------------------- event processing

  private process(s: Session, ev: NwEvent, pre?: Precompiled): HttpResult {
    const t = parseTs(ev.ts) as number;
    let result: HttpResult;
    switch (ev.type) {
      case 'SESSION_START':
        result = this.onSessionStart(s, ev, pre);
        break;
      case 'RULES_UPDATE':
        result = this.onRulesUpdate(s, ev, pre);
        break;
      case 'ANALYST_VERDICT':
        this.onVerdict(s, ev);
        result = { status: 200, body: ACK() };
        break;
      default:
        if (MONEY_IN.has(ev.type)) result = { status: 200, body: this.onMoneyIn(s, ev) };
        else if (MONEY_OUT.has(ev.type)) result = { status: 200, body: this.onMoneyOut(s, ev, t) };
        else result = { status: 200, body: ACK() };
    }
    const h: HistEntry = { seq: ev.seq, type: ev.type, t, ev };
    s.history.push(h);
    s.bySeq.set(ev.seq, h);
    return result;
  }

  private onSessionStart(s: Session, ev: NwEvent, pre?: Precompiled): HttpResult {
    const cfg = ev.config as JsonObject;
    for (const a of cfg.accounts as JsonObject[]) {
      s.accounts.set(a.account_id as string, {
        customerId: a.customer_id as string,
        balance: BigInt(a.balance as number),
      });
    }
    s.holdCapacity = cfg.hold_capacity_per_hour as number;
    s.gapMs = Math.max(0, cfg.gap_timeout_ms as number);
    s.configured = true;
    const rules = cfg.rules as JsonObject;
    if (pre && 'ruleset' in pre) {
      s.ruleset = pre.ruleset;
      return { status: 200, body: ACK() };
    }
    const d = rules.default as { decision: Decision; reason: never };
    s.ruleset = buildRuleset(String(rules.version), { decision: d.decision, reason: d.reason }, []);
    return err(422, 'COMPILATION_FAILED');
  }

  private onRulesUpdate(s: Session, ev: NwEvent, pre?: Precompiled): HttpResult {
    if (pre && 'ruleset' in pre) {
      s.ruleset = pre.ruleset; // a failed update leaves the previous ruleset in force
      return { status: 200, body: ACK() };
    }
    return err(422, 'COMPILATION_FAILED');
  }

  private onMoneyIn(s: Session, ev: NwEvent): ApiResponse {
    const acct = s.accounts.get(ev.account_id as string)!;
    const balance = acct.balance + BigInt(ev.amount as number);
    const response: ApiResponse = {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: exactInteger(balance),
      explanation: `APPROVE: ${ev.type} of ${ev.amount} credited to ${ev.account_id}; no rules apply to money coming in.`,
    };
    acct.balance = balance;
    return response;
  }

  private onMoneyOut(s: Session, ev: NwEvent, t: number): ApiResponse {
    const accountId = ev.account_id as string;
    const amount = BigInt(ev.amount as number);
    const acct = s.accounts.get(accountId)!;

    const system = (reason: string, why: string): ApiResponse => ({
      decision: 'DECLINE',
      reason_codes: [reason],
      matched_rules: [],
      actions: [],
      balance_after: exactInteger(acct.balance),
      explanation: `DECLINE (${reason}): ${why}`,
    });

    if (s.frozen.has(accountId)) return system('ACCOUNT_FROZEN', `account ${accountId} is frozen.`);
    if (acct.balance < amount) {
      return system('INSUFFICIENT_FUNDS', `available balance ${acct.balance} is lower than the amount ${amount}.`);
    }

    const rs = s.ruleset ?? buildRuleset('none', { decision: 'APPROVE', reason: 'NONE' }, []);
    const ctx: FactContext = {
      ev,
      type: ev.type,
      t,
      history: s.history,
      balanceBefore: exactInteger(acct.balance),
      confirmedFraud: s.confirmedFraud,
      isMoneyOut: true,
    };
    const r = evaluate(rs, ctx, this.combine);

    let decision: Decision = r.decision;
    let reasons = r.reasons;
    const bucket = dhakaHourBucket(t);
    const used = s.holdUsed.get(bucket) ?? 0;
    if (decision === 'HOLD') {
      if (used >= s.holdCapacity) {
        decision = 'APPROVE';
        reasons = ['HOLD_CAPACITY_EXCEEDED'];
      }
    }

    const actions: ApiResponse['actions'] = [];
    if (decision === 'DECLINE' && r.freeze) actions.push({ type: 'FREEZE', account_id: accountId });

    const isInternal = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL';
    const receiver = isInternal ? (getPath(ev, 'counterparty.account_id') as string) : null;
    const recipient = receiver === null ? undefined : s.accounts.get(receiver);
    if (receiver !== null && !recipient) throw new Error('validated INTERNAL receiver missing from ledger');
    const balance = decision === 'DECLINE' || (decision === 'APPROVE' && acct === recipient)
      ? acct.balance : acct.balance - amount;

    const factText = Object.entries(r.facts)
      .map(([k, v]) => `${k}=${stringifyExact(v)}`)
      .join(', ');
    const by = r.matched.length ? r.matched.join(', ') : 'default';
    const response: ApiResponse = {
      decision,
      reason_codes: reasons,
      matched_rules: r.matched,
      actions,
      balance_after: exactInteger(balance),
      facts: r.facts,
      explanation: `${decision} by ${by} (${reasons.join(', ')}); facts: ${factText || 'none'}.`,
    };
    // Commit only after calculating the full response and resolving all account references.
    acct.balance = balance;
    if (decision === 'APPROVE' && recipient && recipient !== acct) recipient.balance += amount;
    if (decision === 'HOLD') {
      s.holdUsed.set(bucket, used + 1);
      s.holds.set(ev.seq, { account: accountId, amount, internalTo: receiver, open: true });
    }
    if (actions.length > 0) s.frozen.add(accountId);
    return response;
  }

  private onVerdict(s: Session, ev: NwEvent): void {
    const ref = ev.ref_seq as number;
    const target = s.bySeq.get(ref);
    if (!target) return; // never processed, given up, in the future: no effect
    const fraud = ev.verdict === 'FRAUD';
    const payee = fraud && target.type === 'TRANSFER' ? getPath(target.ev, 'counterparty.account_id') : undefined;
    const hold = s.holds.get(ref);
    if (hold?.open) {
      const creditTo = fraud ? hold.account : hold.internalTo;
      if (creditTo !== null) {
        const account = s.accounts.get(creditTo);
        if (!account) throw new Error('open hold account missing from ledger');
        account.balance += hold.amount;
      }
      hold.open = false;
    }
    if (typeof payee === 'string') s.confirmedFraud.add(payee);
  }

  /** Drop sessions idle for a long time (nights are short; keeps memory bounded). */
  purgeIdle(maxIdleMs: number): number {
    const now = Date.now();
    let n = 0;
    for (const [id, s] of this.sessions) {
      if (s.pending.size === 0 && now - s.lastActive > maxIdleMs) {
        if (s.timer) clearTimeout(s.timer);
        this.sessions.delete(id);
        n++;
      }
    }
    return n;
  }
}

export type { Json };
