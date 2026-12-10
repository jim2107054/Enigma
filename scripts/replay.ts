/**
 * Replays problem_set/Night_Watch_Night_0.json against a running service and diffs every delivery.
 *   npx tsx scripts/replay.ts http://localhost:8080
 *   npx tsx scripts/replay.ts https://your-service.example.com
 * The night's session id is rewritten per run so the script can be repeated against a live deployment.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const base = (process.argv[2] ?? 'http://localhost:8080').replace(/\/$/, '');
const fx = JSON.parse(readFileSync(join(__dirname, '..', 'problem_set', 'Night_Watch_Night_0.json'), 'utf8'));
const sid = `REPLAY-${Date.now()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(event: any) {
  const res = await fetch(`${base}/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...event, session_id: sid }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

let failures = 0;
function check(d: any, r: { status: number; body: any }) {
  const errs: string[] = [];
  if (r.status !== d.status) errs.push(`status ${r.status} != ${d.status}`);
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'facts']) {
    if (k in d.body && JSON.stringify(r.body[k]) !== JSON.stringify(d.body[k])) {
      errs.push(`${k}: got ${JSON.stringify(r.body[k])} expected ${JSON.stringify(d.body[k])}`);
    }
  }
  console.log(`${errs.length ? 'FAIL' : 'ok  '} seq ${d.event.seq} ${d.event.type}${errs.length ? '\n     ' + errs.join('\n     ') : ''}`);
  failures += errs.length ? 1 : 0;
}

(async () => {
  const h = await fetch(`${base}/health`);
  console.log('health', h.status, await h.text());
  const order: number[] = fx.waves[0].order;
  const ds: any[] = fx.deliveries;
  for (let i = 0; i < ds.length; ) {
    if (ds[i].wave === 'ooo') {
      const block: any[] = [];
      const b = ds[i].block;
      while (i < ds.length && ds[i].wave === 'ooo' && ds[i].block === b) block.push(ds[i++]);
      const ordered = order.map((s) => block.find((x) => x.event.seq === s)!);
      const out = await Promise.all(ordered.map(async (d, k) => (await sleep(k * 30), { d, r: await post(d.event) })));
      out.forEach(({ d, r }) => check(d, r));
    } else {
      check(ds[i], await post(ds[i].event));
      i++;
    }
  }
  console.log(failures ? `${failures} delivery(ies) differ` : 'Night 0: every delivery matches');
  process.exitCode = failures ? 1 : 0;
})();
