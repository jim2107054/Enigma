import { RuleCompileService } from './compile-service';
import { llmFromEnv } from './llm/openai-client';

/** Load `.env.local`, then `.env` (both git- and docker-ignored); variables that are already set are never overridden. */
export function loadLocalEnv(paths: string[] = ['.env.local', '.env']): void {
  for (const path of paths) {
    try {
      (process as unknown as { loadEnvFile?: (p: string) => void }).loadEnvFile?.(path);
    } catch {
      /* file absent: the environment alone decides */
    }
  }
}

/** The hybrid compiler from OPENAI_API_KEY / OPENAI_MODEL / OPENAI_TIMEOUT_MS; model path off when unset. */
export function compilerFromEnv(env: NodeJS.ProcessEnv = process.env): RuleCompileService {
  const cfg = llmFromEnv(env);
  return new RuleCompileService({ llm: cfg?.llm ?? null, timeoutMs: cfg?.timeoutMs, crossCheck: env.NW_CROSS_CHECK === '1' });
}
