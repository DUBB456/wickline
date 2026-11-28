// Twelve Data's exchange-local strings need historical IANA resolution, not today's offset.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { aggregateSessions, basePlan, guessSessionOpen, sessionStart, tfById } from '../public/js/timeframes.js';
const text = readFileSync(new URL('../public/js/twelvedata.js', import.meta.url), 'utf8');
const code = text.slice(text.indexOf('function localUtcResolver('), text.indexOf('\nconst CATEGORY')).replace('export async function tdBars', 'async function tdBars');
let answer;
const api = new Function('toTd', 'tdGet', 't', 'basePlan', 'aggregateSessions', 'guessSessionOpen', 'sessionStart', 'tzOffset', `${code}; return {localUtcResolver, tdBars};`)(
  symbol => ({ symbol }), async () => answer, k => k, basePlan, aggregateSessions, guessSessionOpen, sessionStart, () => -18000);
const sec = s => Date.parse(s) / 1000;
const val = datetime => ({ datetime, open: '100', high: '102', low: '99', close: '101', volume: '10' });
test('static stocks keep exchange-axis time but winter and summer UTC differ correctly', async () => {
  answer = { meta: { exchange_timezone: 'America/New_York' }, values: [val('2026-07-01 09:30:00'), val('2026-11-02 09:30:00')] };
  const out = await api.tdBars('AAPL', tfById('1m'));
  assert.deepEqual(out.bars.map(b => b.time % 86400), [34200, 34200]);
  assert.deepEqual(out.bars.map(b => b.utcTime), [sec('2026-07-01T13:30:00Z'), sec('2026-11-02T14:30:00Z')]);
  assert.equal(out.meta.tzOffset, -18000);
});
test('static grouped stocks resolve the bucket start, not the first trade', async () => {
  answer = { meta: { exchange_timezone: 'America/New_York' }, values: [val('2026-07-01 09:31:00'), val('2026-07-01 09:32:00')] };
  const out = await api.tdBars('AAPL', tfById('10m'), { open: 34200 });
  assert.equal(out.bars[0].time, sec('2026-07-01T09:30:00Z'));
  assert.equal(out.bars[0].utcTime, sec('2026-07-01T13:30:00Z'));
  assert.equal(out.bars[0].volume, 20);
});
test('pairs already requested in UTC never receive a stock timezone correction', async () => {
  answer = { meta: { exchange_timezone: 'America/New_York' }, values: [val('2026-07-01 09:30:00')] };
  const out = await api.tdBars('EUR/USD', tfById('1m'));
  assert.equal(out.bars[0].utcTime, out.bars[0].time); assert.equal(out.meta.tzOffset, 0);
});
test('ambiguous fall-back wall hour chooses earlier UTC deterministically', () => {
  const resolve = api.localUtcResolver('America/New_York', -18000);
  assert.equal(resolve(sec('2026-11-01T01:30:00Z')), sec('2026-11-01T05:30:00Z'));
});
test('spring gap, invalid and missing zones have explicit deterministic fallbacks', () => {
  assert.equal(api.localUtcResolver('America/New_York')(sec('2026-03-08T02:30:00Z')), sec('2026-03-08T07:30:00Z'));
  assert.equal(api.localUtcResolver('Invalid/Zone', 3600)(10000), 6400);
  assert.equal(api.localUtcResolver(null, 0)(10000), 10000);
});
