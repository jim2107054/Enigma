/**
 * Live comparison of reasoning efforts on representative rules the parser cannot read.
 *   npx tsx scripts/compare-effort.ts [reps=2] [effort,effort...=low,medium]
 * Uses OPENAI_API_KEY / OPENAI_MODEL from .env.local / .env / the environment. Only rule wording is sent; nothing is printed
 * but ids, verdicts and timings.
 */
import { classifyText } from '../src/compiler';
import { loadLocalEnv } from '../src/config';
import { createOpenAiClient, OpenAiRuleLlm, ReasoningEffort } from '../src/llm/openai-client';
import { validateModelRule } from '../src/llm/validate-output';

loadLocalEnv();
const T = (c: string, o = 'hold it as mule activity, and keep checking the rest') => `If ${c}, ${o}.`;
const amt = (op: string, value: number) => ({ fact: 'event.amount', op, value });
const CASES: { id: string; text: string; expect: unknown }[] = [
  { id: 'exceeds', text: T('the transfer amount exceeds 1000 Taka'), expect: amt('gt', 1000) },
  { id: 'new-payee+amount', text: T('the payee has never been paid before and the amount surpasses 20000 Taka', 'decline it as an account takeover, and keep checking the rest'), expect: { all: [{ fact: 'counterparty.is_new', op: 'eq', value: true }, amt('gt', 20000)] } },
  { id: 'sim+amount', text: T("the customer's latest SIM swap was 30 minutes ago or less and the amount surpasses 40000 Taka", "decline it as an account takeover, freeze the account, and don't check any further rules"), expect: { all: [{ fact: 'f.mins_since_sim_swap', op: 'lte', value: 30 }, amt('gt', 40000)] } },
  { id: 'either-or', text: T('either the amount surpasses 90000 Taka or the account has sent 3 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 15 minutes before this one'), expect: { any: [amt('gt', 90000), { fact: 'f.out_count_15m', op: 'gte', value: 3 }] } },
  { id: 'not', text: T('it is not the case that the amount surpasses 500 Taka'), expect: { not: amt('gt', 500) } },
  { id: 'memo', text: T('the memo contains any of these, ignoring case: "loan", "urgent" and the amount surpasses 2000 Taka'), expect: { all: [{ fact: 'event.memo', op: 'contains_any', value: ['loan', 'urgent'] }, amt('gt', 2000)] } },
  { id: 'failed-logins', text: T('the customer failed to log in 3 or more times in the 30 minutes before this event and the amount surpasses 100 Taka'), expect: { all: [{ fact: 'f.failed_logins_30m', op: 'gte', value: 3 }, amt('gt', 100)] } },
  { id: 'rail', text: T('both the amount surpasses 5000 Taka and the transfer went over the RTGS rail'), expect: { all: [amt('gt', 5000), { fact: 'event.rail', op: 'eq', value: 'RTGS' }] } },
  { id: 'said-type', text: T("it's a transfer and the amount surpasses 3000 Taka"), expect: { all: [{ fact: 'event.type', op: 'eq', value: 'TRANSFER' }, amt('gt', 3000)] } },
  { id: 'NEG premium (must refuse)', text: T('the amount surpasses 1000 Taka and the customer is a premium member'), expect: 'cannot_compile' },
];

const canon = (c: any): string => {
  if (c.all || c.any) {
    const k = c.all ? 'all' : 'any';
    return `${k}[${(c[k] as any[]).map(canon).sort().join(',')}]`;
  }
  if (c.not) return `not(${canon(c.not)})`;
  return JSON.stringify([c.fact, c.op, c.value ?? null]);
};

(async () => {
  const model = process.env.OPENAI_MODEL;
  const key = process.env.OPENAI_API_KEY;
  if (!model || !key) throw new Error('OPENAI_API_KEY / OPENAI_MODEL not configured');
  const reps = Number(process.argv[2] ?? 2);
  const efforts = (process.argv[3] ?? 'low,medium').split(',') as ReasoningEffort[];
  const timeoutMs = Number(process.env.OPENAI_TIMEOUT_MS) || 4000;
  console.log(`model=${model} timeout=${timeoutMs}ms reps=${reps}`);
  for (const effort of efforts) {
    const llm = new OpenAiRuleLlm(model, createOpenAiClient(key, timeoutMs), effort);
    let correct = 0, total = 0, timeouts = 0;
    const lat: number[] = [];
    for (const c of CASES) {
      const cls = classifyText(c.text);
      if (cls.kind !== 'unsupported_syntax') { console.log(`  [skip] ${c.id}: parser classified it as ${cls.kind}`); continue; }
      for (let r = 0; r < reps; r++) {
        total++;
        const t0 = Date.now();
        let verdict: string;
        try {
          const raw = await llm.compile(c.text, { signal: AbortSignal.timeout(timeoutMs), timeoutMs });
          const when = validateModelRule(raw, c.text, cls.outcome);
          verdict = c.expect === 'cannot_compile' ? 'WRONG(compiled)' : canon(when) === canon(c.expect) ? 'ok' : `WRONG ${JSON.stringify(when)}`;
        } catch (e: any) {
          const code = e.code ?? 'error';
          if (code === 'timeout') timeouts++;
          verdict = c.expect === 'cannot_compile' && code === 'cannot_compile' ? 'ok' : `FAIL(${code}: ${e.message})`;
        }
        const ms = Date.now() - t0;
        lat.push(ms);
        if (verdict === 'ok') correct++;
        console.log(`  ${effort.padEnd(7)} ${c.id.padEnd(26)} ${String(ms).padStart(5)} ms  ${verdict}`);
      }
    }
    lat.sort((a, b) => a - b);
    const q = (p: number) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))];
    console.log(`== ${effort}: accuracy ${correct}/${total}, timeouts ${timeouts}, latency median ${q(0.5)} ms, p90 ${q(0.9)} ms, max ${lat[lat.length - 1]} ms\n`);
  }
})();
