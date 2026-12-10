import { buildApp } from '../src/app';
import { RuleCompileService } from '../src/compile-service';
import { CompileCall, RuleLlm } from '../src/llm/openai-client';

/** A rule the deterministic parser cannot read ("exceeds") but a person can. */
export const UNSUP_TEXT = 'If the transfer amount exceeds 1000 Taka, hold it as mule activity, and keep checking the rest.';
export const UNSUP_WHEN = { fact: 'event.amount', op: 'gt', value: 1000 };
/** Outcome the deterministic extractor reads from UNSUP_TEXT. */
export const UNSUP_OUTCOME = { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false, stop: false };

export const compiledOut = (when: unknown = UNSUP_WHEN, outcome: Record<string, unknown> = {}) => ({
  status: 'compiled',
  explanation: '',
  rule: { when, ...UNSUP_OUTCOME, ...outcome },
});

export class FakeLlm implements RuleLlm {
  model = 'fake-model';
  calls: string[] = [];
  constructor(public impl: (text: string, call: CompileCall) => Promise<unknown> = async () => compiledOut()) {}
  compile(text: string, call: CompileCall): Promise<unknown> {
    this.calls.push(text);
    return this.impl(text, call);
  }
}

export function gate<T = void>() {
  let release!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    release = res;
    fail = rej;
  });
  return { promise, release, fail };
}

export function makeLlmApp(llm: RuleLlm, opts: { timeoutMs?: number } = {}) {
  const compiler = new RuleCompileService({ llm, timeoutMs: opts.timeoutMs });
  const { app, engine } = buildApp({ compiler });
  const post = async (body: unknown) => {
    const res = await app.inject({
      method: 'POST',
      url: '/decide',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
    let json: any = null;
    try {
      json = res.json();
    } catch {
      /* not json */
    }
    return { status: res.statusCode, body: json };
  };
  return { app, engine, compiler, post };
}

/** Resolve with 'pending' if the promise has not settled after `ms`. */
export async function settledWithin<T>(p: Promise<T>, ms: number): Promise<T | 'pending'> {
  return Promise.race([p, new Promise<'pending'>((r) => setTimeout(() => r('pending'), ms))]);
}
