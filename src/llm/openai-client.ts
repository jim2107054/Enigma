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
  compile(ruleText: string, call: CompileCall): Promise<unknown>;
}

/** The slice of the OpenAI SDK used here (so tests can inject a fake). */
export interface ResponsesClient {
  responses: {
    create(body: Record<string, unknown>, options?: Record<string, unknown>): Promise<any>;
  };
}

export interface OpenAiConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export function createOpenAiClient(apiKey: string, timeoutMs: number): ResponsesClient {
  return new OpenAI({ apiKey, maxRetries: 0, timeout: timeoutMs }) as unknown as ResponsesClient;
}

const INSTRUCTIONS = buildInstructions();
const SCHEMA = buildRuleSchema();

export class OpenAiRuleLlm implements RuleLlm {
  constructor(
    readonly model: string,
    private client: ResponsesClient,
  ) {}

  async compile(ruleText: string, call: CompileCall): Promise<unknown> {
    let res: any;
    try {
      res = await this.client.responses.create(
        {
          model: this.model,
          instructions: INSTRUCTIONS,
          input: buildInput(ruleText),
          text: { format: { type: 'json_schema', name: 'night_watch_rule', strict: true, schema: SCHEMA } },
          store: false,
          max_output_tokens: 8000,
        },
        { signal: call.signal, timeout: call.timeoutMs, maxRetries: 0 },
      );
    } catch (e) {
      const name = (e as { name?: string }).name ?? '';
      if (call.signal.aborted || /Timeout|Abort/i.test(name)) throw new LlmRejection('timeout', 'OpenAI call timed out or was cancelled');
      throw new LlmRejection('api_error', `OpenAI call failed (${name || 'error'})`);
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
  const t = Number(env.OPENAI_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(t) && t > 0 ? t : 4000;
  return { llm: new OpenAiRuleLlm(model, createOpenAiClient(apiKey, timeoutMs)), timeoutMs };
}
