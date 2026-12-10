import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { makeApp, sleep } from './helpers';

const fx = JSON.parse(readFileSync(join(__dirname, '..', 'problem_set', 'Night_Watch_Night_0.json'), 'utf8'));

describe('Night 0 replay', () => {
  it.each([false, true])('matches every expected delivery (reverse wave: %s)', async (reverse) => {
    const { app, post } = makeApp();
    const deliveries: any[] = fx.deliveries;
    const order: number[] = [...fx.waves[0].order];
    if (reverse) order.reverse();
    let i = 0;
    while (i < deliveries.length) {
      const d = deliveries[i];
      if (d.wave === 'ooo') {
        // gather the block, then deliver it in the wave order, concurrently, staggered
        const block: any[] = [];
        while (i < deliveries.length && deliveries[i].wave === 'ooo' && deliveries[i].block === d.block) block.push(deliveries[i++]);
        const ordered = order.map((s) => block.find((b) => b.event.seq === s)!);
        const results = await Promise.all(
          ordered.map(async (b, k) => {
            await sleep(k * 30);
            return { b, r: await post(b.event) };
          }),
        );
        for (const { b, r } of results) check(b, r);
      } else {
        check(d, await post(d.event));
        i++;
      }
    }
    await app.close();
  });
});

function check(d: any, r: { status: number; body: any }) {
  const label = `seq ${d.event.seq} ${d.event.type}`;
  expect(r.status, label).toBe(d.status);
  for (const k of ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after']) {
    if (k in d.body) expect(r.body[k], `${label} ${k}`).toEqual(d.body[k]);
  }
  if (d.body.facts) expect(r.body.facts, `${label} facts`).toEqual(d.body.facts);
}
