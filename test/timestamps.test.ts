/**
 * Timestamps are always YYYY-MM-DDTHH:MM:SS+06:00 (Problem Statement 7.2: "whole seconds, Bangladesh time"; a
 * malformed timestamp is INVALID_FIELD). The official Night 0 fixture uses exactly this format.
 */
import fs from 'fs';
import { describe, expect, it } from 'vitest';
import { parseTs } from '../src/time';
import { makeApp, rs, startEv } from './helpers';

const VALID = '2026-12-10T22:30:00+06:00';
const INVALID: [string, string][] = [
  ['Z', '2026-12-10T16:30:00Z'],
  ['+00:00 (same instant, other offset)', '2026-12-10T16:30:00+00:00'],
  ['+05:00', '2026-12-10T21:30:00+05:00'],
  ['missing offset', '2026-12-10T22:30:00'],
  ['offset without colon', '2026-12-10T22:30:00+0600'],
  ['fractional seconds', '2026-12-10T22:30:00.500+06:00'],
  ['T24:00:00', '2026-12-10T24:00:00+06:00'],
  ['minute 60', '2026-12-10T22:60:00+06:00'],
  ['second 60', '2026-12-10T22:30:60+06:00'],
  ['impossible calendar date (Feb 30)', '2026-02-30T22:30:00+06:00'],
  ['month 13', '2026-13-10T22:30:00+06:00'],
  ['date only', '2026-12-10'],
  ['empty string', ''],
];

describe('parseTs', () => {
  it('accepts the +06:00 format and reads it as Bangladesh time', () => {
    expect(parseTs(VALID)).toBe(Date.UTC(2026, 11, 10, 16, 30, 0) / 1000);
    expect(parseTs('2026-12-10T00:00:00+06:00')).toBe(Date.UTC(2026, 11, 9, 18, 0, 0) / 1000);
  });
  for (const [name, v] of INVALID) it(`rejects ${name}`, () => expect(parseTs(v)).toBeNull());
  it('rejects non-strings', () => {
    for (const v of [null, undefined, 12, {}, []]) expect(parseTs(v)).toBeNull();
  });
});

describe('POST /decide timestamp validation', () => {
  const start = () => startEv('S-TS', rs([]));
  it('accepts a valid +06:00 ts and received_at', async () => {
    const { post } = makeApp();
    const e = { ...start(), ts: VALID, received_at: '2026-12-10T22:30:02+06:00' };
    expect((await post(e)).status).toBe(200);
  });
  for (const [name, v] of INVALID) {
    it(`ts ${name} -> 400 INVALID_FIELD`, async () => {
      const { post } = makeApp();
      const r = await post({ ...start(), ts: v });
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ error: 'INVALID_FIELD' });
    });
  }
  it('received_at and config.night_start are validated the same way', async () => {
    const { post } = makeApp();
    expect((await post({ ...start(), received_at: '2026-12-10T16:30:00Z' })).body).toEqual({ error: 'INVALID_FIELD' });
    const e = start() as any;
    e.config = { ...e.config, night_start: '2026-12-10T16:30:00+00:00' };
    expect((await post(e)).body).toEqual({ error: 'INVALID_FIELD' });
  });
  it('an invalid-timestamp event does not take a seq turn: the same seq can be sent again correctly', async () => {
    const { post } = makeApp();
    expect((await post({ ...start(), ts: '2026-12-10T16:30:00Z' })).status).toBe(400);
    expect((await post(start())).status).toBe(200);
  });
});

describe('the official Night 0 fixture uses the accepted format on every delivery', () => {
  const fx = JSON.parse(fs.readFileSync('problem_set/Night_Watch_Night_0.json', 'utf8'));
  it('every ts and received_at is a valid +06:00 timestamp', () => {
    for (const d of fx.deliveries) {
      expect(d.event.ts).toMatch(/\+06:00$/);
      expect(parseTs(d.event.ts), d.event.ts).not.toBeNull();
      expect(parseTs(d.event.received_at), d.event.received_at).not.toBeNull();
    }
  });
});
