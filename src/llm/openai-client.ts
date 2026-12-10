/**
 * OpenAI Responses API as a language-to-rule translator. One call per unsupported rule text; the model sees the
 * static documentation and the rule text only. It never sees events, accounts, balances or customers.
 */
import OpenAI from 'openai';
import { buildInstructions, buildInput } from './prompt';
import { buildRuleSchema } from './schema';
import { LlmRejection } from './validate-output';

export interface CompileCall {
  signal: AbortSignal;
  /** Hard cap for this call in ms (already reduced to the remaining request budget). */
  timeoutMs: number;
}

/** What the compile service needs from a model: raw structured output for a rule text. */
export interface RuleLlm {
  readonly model: string;
  /** Everything besides the rule text that changes the output (model, reasoning effort): part of the cache key. */
  readonly cacheTag?: string;
  compile(ruleText: string, call: CompileCall): Promise<unknown>;
}

/** The slice of the OpenAI SDK used here (so tests can inject a fake). */
export interface ResponsesClient {
  responses: {
    create(body: Record<string, unknown>, options?: Record<string, unknown>): Promise<any>;
  };
}

export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
/** Per-call cap in ms (OPENAI_TIMEOUT_MS); the remaining request budget can only lower it. */
export const DEFAULT_TIMEOUT_MS = 6000;
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'medium';

export function createOpenAiClient(apiKey: string, timeoutMs: number): ResponsesClient {
  return new OpenAI({ apiKey, maxRetries: 0, timeout: timeoutMs }) as unknown as ResponsesClient;
}

const INSTRUCTIONS = buildInstructions();
const SCHEMA = buildRuleSchema();

export class OpenAiRuleLlm implements RuleLlm {
  readonly cacheTag: string;
  constructor(
    readonly model: string,
    private client: ResponsesClient,
    private effort: ReasoningEffort = DEFAULT_REASONING_EFFORT,
  ) {
    this.cacheTag = `${model}|effort=${effort}`;
  }

  async compile(ruleText: string, call: CompileCall): Promise<unknown> {
    let res: any;
    try {
      res = await this.client.responses.create(
        {
          model: this.model,
          instructions: INSTRUCTIONS,
          input: buildInput(ruleText),
          text: { format: { type: 'json_schema', name: 'night_watch_rule', strict: true, schema: SCHEMA } },
          reasoning: { effort: this.effort },
          store: false,
          max_output_tokens: 8000,
        },
        { signal: call.signal, timeout: call.timeoutMs, maxRetries: 0 },
      );
    } catch (e) {
      const err = e as { name?: string; status?: number; code?: string };
      const name = err.name ?? '';
      if (call.signal.aborted || /Timeout|Abort/i.test(name)) throw new LlmRejection('timeout', 'OpenAI call timed out or was cancelled');
      // access (401/403/404 model_not_found), rate limit (429) and server errors fail the ruleset: never another model, never a retry
      const kind = err.status === 429 ? 'rate_limited' : err.status === 404 || err.code === 'model_not_found' ? 'model_unavailable' : err.status === 401 || err.status === 403 ? 'access_denied' : 'error';
      throw new LlmRejection('api_error', `OpenAI call failed (${kind}${err.status ? ` ${err.status}` : ''})`);
    }
    if (res?.status === 'incomplete') throw new LlmRejection('incomplete', 'response incomplete');
    if (res?.status === 'failed' || res?.error) throw new LlmRejection('api_error', 'response failed');
    for (const item of res?.output ?? []) {
      for (const c of item?.content ?? []) {
        if (c?.type === 'refusal') throw new LlmRejection('refusal', 'model refused');
      }
    }
    const text: unknown = res?.output_text;
    if (typeof text !== 'string' || text.trim() === '') throw new LlmRejection('malformed_output', 'empty output');
    try {
      return JSON.parse(text);
    } catch {
      throw new LlmRejection('malformed_output', 'output is not JSON');
    }
  }
}

/** Build the model from the environment, or null when no key / model is configured (the LLM path is then off). */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): { llm: RuleLlm; timeoutMs: number } | null {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const model = env.OPENAI_MODEL?.trim();
  if (!apiKey || !model) return null;
  const effort = (env.OPENAI_REASONING_EFFORT?.trim() || DEFAULT_REASONING_EFFORT) as ReasoningEffort;
  if (!REASONING_EFFORTS.includes(effort)) {
    console.error(`OPENAI_REASONING_EFFORT must be one of ${REASONING_EFFORTS.join(', ')}; model path disabled`);
    return null;
  }
  const t = Number(env.OPENAI_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(t) && t > 0 ? t : DEFAULT_TIMEOUT_MS;
  return { llm: new OpenAiRuleLlm(model, createOpenAiClient(apiKey, timeoutMs), effort), timeoutMs };
}
