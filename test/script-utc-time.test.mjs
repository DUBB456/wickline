// UTC script API and the actual chart/range/editor call sites, without a DOM or network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRangeBars } from '../public/js/range-test.js';
import { usesUtcTime } from '../public/js/script-time.js';
// Storage installs one browser event listener; packing itself has no page dependency.
globalThis.window = { addEventListener() {} };
const { packBars } = await import('../public/js/scripts.js');
delete globalThis.window;
let count = 0;
const check = (name, fn) => { fn(); count++; console.log(`  ok ${name}`); };
const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
let reply;
globalThis.self = { postMessage: m => { reply = m; } };
await import('../public/js/script-worker.js');
const execute = (code, ctx = {}, utcTime) => {
  const data = { time: [1700000000, 1700003600], open: [1, 2], high: [3, 4], low: [0, 1], close: [2, 3], volume: [10, 20] };
  if (utcTime) data.utcTime = utcTime;
  self.onmessage({ data: { id: 1, code, data, ctx: { tfSec: 3600, ...ctx } } });
  assert.equal(reply.ok, true, reply.error);
  return reply.result;
};
for (const offset of [28800, -18000, -14400, 19800, 0, undefined, NaN, Infinity, '28800']) {
  check(`worker UTC fallback offset ${offset}`, () => {
    const r = execute(`plot(time); plot(time_utc); marker([true, false]);`, { tzOffset: offset });
    const valid = Number.isFinite(offset) ? offset : 0;
    assert.deepEqual([...r.plots[0].values], [1700000000, 1700003600]);
    assert.deepEqual([...r.plots[1].values], [1700000000 - valid, 1700003600 - valid]);
    assert.equal(r.markers[0].i, 0); // caller still maps indexes to unchanged chart times
  });
}
check('per-bar UTC wins over current offset, missing entries fall back', () => {
  const r = execute('plot(time_utc);', { tzOffset: -18000 }, [1700014400, NaN]);
  assert.deepEqual([...r.plots[0].values], [1700014400, 1700021600]);
});
check('time_utc is an ordinary frozen array, isolated from legacy time', () => {
  const r = execute(`if (!Array.isArray(time_utc) || !Object.isFrozen(time_utc)) throw Error('not frozen');
    let denied = false; try { time_utc[0] = 0; } catch { denied = true; }
    if (!denied) throw Error('mutation allowed'); time[0] = 7; plot(time_utc);`, { tzOffset: 28800 });
  assert.equal(r.plots[0].values[0], 1700000000 - 28800);
});
check('legacy strategy report and plots are identical regardless of UTC context', () => {
  const code = `strategy('legacy'); strategy.entry('L', 'long', [true, false]); strategy.closeAll([false, true]); plot(time);`;
  assert.deepEqual(execute(code), execute(code, { tzOffset: 28800 }, [1, 2]));
});
// Extract real class methods, supplying just their external collaborators. This tests execution,
// not a regex assertion about whether a particular spelling exists in the production source.
const method = (file, name, end, env) => {
  const text = source(file);
  const start = text.indexOf(`  ${name}(`) >= 0 ? text.indexOf(`  ${name}(`) : text.indexOf(`  async ${name}(`);
  assert.ok(start >= 0, name);
  const code = text.slice(start, text.indexOf(end, start));
  return new Function(...Object.keys(env), `return {${code}}`)(...Object.values(env))[name];
};
const scriptStore = { get: () => ({ code: 'plot(time_utc)', name: 'UTC' }) };
let call;
const engine = () => ({ run: (...args) => { call = args; return Promise.resolve({ plots: [], markers: [], inputs: [], logs: [], meta: {}, ms: 0 }); } });
const env = { engine, scriptStore, canRunCommunity: () => true, t: k => k, SCRIPT_MIN_MS: 0 };
const bars = [{ time: 28800, open: 1, high: 1, low: 1, close: 1, volume: 1 }];
const entry = { inst: { id: 'i', scriptId: 's', params: {} } };
const view = { bars, meta: { tzOffset: 28800 }, state: { symbol: 'BTC' }, tf: { sec: 60 }, live: new Map([['i', entry]]), applyScriptResult() {} };
check('ordinary chart run forwards its bars and metadata', () => {
  method('public/js/chart-view.js', 'runScript', '\n  applyScriptResult(', env).call(view, entry, true);
  assert.equal(call[1], bars); assert.equal(call[3].tzOffset, 28800);
});
await Promise.resolve(); await Promise.resolve();
check('external range bars use their metadata, never the current chart offset', () => {
  const backtest = method('public/js/chart-view.js', 'backtestBars', '\n  // --- rebuild', env);
  backtest.call(view, 'i', bars, { meta: { tzOffset: -14400 } });
  assert.equal(call[3].tzOffset, -14400); assert.equal(call[3].noPlots, true);
  backtest.call(view, 'i', bars); assert.equal(call[3].tzOffset, undefined);
});
const compile = method('public/js/script-editor.js', 'compile', '\n  async save(', { engine, sampleBars: () => bars, t: k => k });
for (const active of [view, { ...view, bars: [] }, null]) {
  await compile.call({ getView: () => active, text: { value: '' }, print() {}, current: 's' });
  check(`editor preview ${active?.bars?.length ? 'chart' : 'sample'} metadata`, () => assert.equal(call[3].tzOffset, active?.bars?.length ? 28800 : 0));
}
const handle = {};
await loadRangeBars('BTC', { id: '1m', sec: 60 }, 0, 30000, { run: handle, deps: {
  createFeed: () => ({ loadInitial: async () => ({ bars, meta: { tzOffset: -14400 } }), canLoadMore: false, close() {} }), historyReady: async () => false,
} });
check('range loader returns metadata for the bars it actually fetched', () => assert.equal(handle.meta.tzOffset, -14400));
check('worker packing preserves requested UTC and marks missing UTC as NaN', () => {
  const packed = packBars([{ ...bars[0], utcTime: 0 }, bars[0]], true);
  assert.deepEqual([...packed.time], [28800, 28800]);
  assert.equal(packed.utcTime[0], 0);
  assert.ok(Number.isNaN(packed.utcTime[1]));
});
check('million-bar legacy packing neither allocates nor reads UTC', () => {
  const bar = { ...bars[0], get utcTime() { throw Error('unused UTC read'); } };
  const packed = packBars(new Array(1000000).fill(bar));
  assert.equal(packed.time.length, 1000000);
  assert.equal(Object.hasOwn(packed, 'utcTime'), false);
});
check('legacy worker and noPlots backtests do not read UTC data', () => {
  const unused = new Proxy([], { get() { throw Error('unused UTC read'); } });
  execute('plot(close);', {}, unused);
  execute("strategy('legacy'); strategy.entry('L', 'long', [true, false]);", { noPlots: true }, unused);
});
check('UTC identifier detection covers aliases and Unicode escapes', () => {
  assert.equal(usesUtcTime('plot(close);'), false);
  assert.equal(usesUtcTime('const not_time_utc = 1; plot(close);'), false);
  assert.equal(usesUtcTime('const utc = time_utc; plot(utc);'), true);
  for (const code of [String.raw`plot(time_\u0075tc);`, String.raw`plot(\u{74}ime_utc);`, "plot(eval('time_' + 'utc'));"]) {
    assert.equal(usesUtcTime(code), true);
    assert.equal(execute(code, { tzOffset: 28800 }).plots[0].values[0], 1700000000 - 28800);
  }
});
for (const lang of ['en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'de', 'es', 'fr', 'it', 'pt-BR']) {
  const dict = (await import(`../public/js/lang/${lang}.js`)).default;
  check(`short UTC help in ${lang}`, () => {
    const help = dict['ed.doc.dataText'];
    assert.equal(help.match(/<code>time_utc<\/code>/g)?.length, 1);
    assert.equal(help.match(/<code>time<\/code>/g)?.length, 1);
    assert.ok(help.includes('{series}'));
  });
}
const tester = { current: () => ({ entry }), view: { ...view, backtestBars: async (...args) => { call = args; return { strategy: {} }; } },
  fromInput: { value: '2026-01-01' }, toInput: { value: '2026-01-02' }, viewKey: () => 'BTC',
  range: { mode: 'range', results: new Map(), errors: new Map() }, render() {} };
let loads = 0;
const runRange = method('public/js/strategy-tester.js', 'runRange', '\n  /** The Alpaca', {
  store: { set() {} }, rangeTimeout: () => 10000, RangeCancelled: class extends Error {}, t: k => k,
  loadRangeBars: async (symbol, tf, from, to, { run }) => { loads++; run.meta = { tzOffset: -14400 }; return [bars[0], { ...bars[0], time: 28860 }]; },
});
await runRange.call(tester);
check('range tester forwards fresh feed metadata', () => { assert.equal(call[2].meta.tzOffset, -14400); assert.equal(loads, 1); });
await runRange.call(tester);
check('range cache retains bars metadata on rerun', () => { assert.equal(call[2].meta.tzOffset, -14400); assert.equal(loads, 1); });
const tick = method('public/js/chart-view.js', 'applyTick', '\n  /** Official bars', {});
check('live tick UTC is retained at the actual new bar bucket', () => {
  const v = { bars: [{ ...bars[0], time: 100 }], tf: { sec: 60 }, meta: { tzOffset: 28800 }, bucketFor: () => 160, markDirty() {} };
  tick.call(v, { time: 170, utcTime: 1000, price: 2 });
  assert.equal(v.bars[1].time, 160); assert.equal(v.bars[1].utcTime, 990);
});
console.log(`\n${count} UTC API / call-chain checks passed`);
