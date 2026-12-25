// fetcher.test.mjs (run: node --test). No live network.
// S-09, D-13, S-03 and call limits run the real fetchAllSources against a
// stubbed global fetch. Request pacing makes them slow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './fetcher.mjs';
import { fetchAllSources } from './sources.mjs';

const DAY = 864e5;
const NOW = '2026-12-25T12:00:00.000Z';
const TODAY = Date.parse('2026-12-25T00:00:00Z');
const ENV = { FRED_API_KEY: 'k-fred', COINALYZE_API_KEY: 'k-cz', COINGECKO_API_KEY: 'k-cg' }; // fake
const day = ms => new Date(ms).toISOString().slice(0, 10);
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const temp = () => mkdtemp(join(tmpdir(), 'btc-'));

// Offline for the whole file. Per-test mocks restore to this, never to real fetch.
globalThis.fetch = async () => reply({ error: 'offline test' }, 503);

const fixture = (raw = {}, quality = {}) => async () => {
  const out = { series: {}, history: {}, screensRaw: {}, quality, crosscheck_log: [] };
  return Object.defineProperty(out, 'raw', { value: raw });
};

function stubFetch(t, route) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, opt) => {
    const url = new URL(String(input));
    calls.push(url);
    return route(url, opt) ?? reply({ error: 'stubbed outage' }, 503);
  });
  return calls;
}

// Coin Metrics: `n` days ending `endAgo` days before today.
const cmRows = (url, n, endAgo, value) => Array.from({ length: n }, (_, i) => ({
  asset: 'btc',
  time: `${day(TODAY - (endAgo + n - 1 - i) * DAY)}T00:00:00.000000000Z`,
  ...Object.fromEntries(url.searchParams.get('metrics').split(',').map(m => [m, String(value)])),
}));
const nextPage = url => {
  const u = new URL(url);
  u.searchParams.set('next_page_token', 'p2');
  return { next_page_token: 'p2', next_page_url: u.href };
};
const isCm = url => url.hostname.endsWith('coinmetrics.io');

test('S-09: failed primary picks the fallback, flags it, never splices', async t => {
  stubFetch(t, url => {
    if (isCm(url)) {
      // Page 1 succeeds and page 2 fails: partial primary data must be discarded.
      return url.searchParams.has('next_page_token')
        ? reply({}, 403) : reply({ data: cmRows(url, 100, 1800, 90000), ...nextPage(url) });
    }
    if (url.hostname === 'api.exchange.coinbase.com') {
      const start = Date.parse(url.searchParams.get('start'));
      const end = Date.parse(url.searchParams.get('end'));
      const out = [];
      for (let d = start; d <= end; d += DAY) out.push([d / 1000, 1, 1, 1, 50000, 1]);
      return reply(out);
    }
  });
  const res = await fetchAllSources(ENV, NOW);
  assert.equal(res.series.btc_close.status, 'fallback');
  assert.match(res.series.btc_close.source, /coinbase/i);
  assert.ok(res.raw?.btc_close?.length >= 1420, 'raw history is required for the regime signal');
  assert.ok(res.raw.btc_close.every(r => r.v === 50000), 'primary rows were spliced in');
});

test('D-13: follows Coin Metrics next_page_token to the end', async t => {
  const calls = stubFetch(t, url => {
    if (!isCm(url)) return;
    return url.searchParams.has('next_page_token')
      ? reply({ data: cmRows(url, 2500, 1, 90000) })
      : reply({ data: cmRows(url, 2500, 2501, 90000), ...nextPage(url) });
  });
  const res = await fetchAllSources(ENV, NOW);
  assert.ok(calls.some(u => isCm(u) && u.searchParams.has('next_page_token')));
  // 5,000 served; yesterday's bar is not yet published (one-day lag).
  assert.equal(res.raw?.btc_close?.length, 4999);
});

// One shared Coinalyze run for S-03 and S-08. Assumes funding is returned in percent.
const HAND = [[0.01, 5e9], [0.02, 3e9], [-0.01, 2e9]];
const HAND_RESULT = (0.01 * 5 + 0.02 * 3 - 0.01 * 2) / 10; // 0.009
let shared;
const coinalyzeRun = t => shared ??= (async () => {
  const slot = new Map();
  const pick = s => {
    if (!slot.has(s)) slot.set(s, slot.size);
    return HAND[slot.get(s)];
  };
  const markets = ['BTCUSDT_PERP.A', 'BTCUSD_PERP.A', 'BTCUSDT.6', 'BTCUSD.6', 'BTCUSDT_PERP.3', 'BTCUSD_PERP.3'];
  const calls = stubFetch(t, url => {
    if (!url.hostname.endsWith('coinalyze.net')) return;
    if (url.pathname.endsWith('future-markets')) {
      return reply(markets.map(symbol => ({
        symbol, base_asset: 'BTC', quote_asset: symbol.includes('USDT') ? 'USDT' : 'USD', is_perpetual: true,
      })));
    }
    const col = { 'funding-rate': 0, 'open-interest': 1 }[url.pathname.split('/').at(-1)];
    if (col === undefined) return reply([]);
    const symbols = (url.searchParams.get('symbols') ?? '').split(',');
    return reply(symbols.flatMap(symbol => {
      const v = pick(symbol);
      return v ? [{ symbol, value: v[col], update: Date.parse(NOW) }] : [];
    }));
  });
  const res = await fetchAllSources(ENV, NOW);
  return { res, calls: [...calls] };
})();

test('S-03: OI-weighted funding matches a three-venue hand calculation', async t => {
  const { res } = await coinalyzeRun(t);
  const got = res.raw?.funding?.at(-1)?.v ?? res.series.funding?.value;
  assert.ok(Math.abs(got - HAND_RESULT) < 1e-9, `got ${got}`);
});

test('S-08: call limits, attribution in latest.json, no keys published', async t => {
  const { res, calls } = await coinalyzeRun(t);
  const count = re => calls.filter(u => re.test(u.hostname)).length;
  assert.ok(count(/coinalyze/) <= 37);
  assert.ok(count(/bitcoin-data/) <= 1);
  const { latest } = await run({
    now: NOW, dryRun: true, dir: await temp(), fetchAll: async () => res,
  });
  const quality = JSON.stringify(latest.quality);
  for (const text of ['CC BY-NC', 'Data provided by CoinGecko', 'CoinPaprika', 'Source: Coinalyze'])
    assert.ok(quality.includes(text), `missing attribution: ${text}`);
  for (const key of Object.values(ENV)) assert.ok(!JSON.stringify(latest).includes(key));
});

test('B-10: matures 7/14/28 day returns without altering other fields', async () => {
  const dir = await temp();
  const head = 'date,composite,label,layer_a,layer_b,layer_c,coverage,badge,btc_close,manual_inputs,' +
    'ret_7d,ret_14d,ret_28d,outside_count';
  const old = '2026-11-01,0.2,Bullish bias,1,0,0,0.9,Unvalidated,1000,,,,,1';
  const recent = '2026-12-22,0.1,Neutral,0,0,0,0.9,Unvalidated,1051,,,,,0';
  await writeFile(join(dir, 'forward_log.csv'), `${head}\n${old}\n${recent}\n`);
  const first = Date.parse('2026-11-01T00:00:00Z');
  const closes = Array.from({ length: 54 }, (_, i) => ({ d: day(first + i * DAY), v: 1000 + i }));
  await run({ now: '2026-12-25T00:10:00Z', dir, fetchAll: fixture({ btc_close: closes }) });

  const lines = (await readFile(join(dir, 'forward_log.csv'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 3);
  const cells = lines[1].split(',');
  [7, 14, 28].forEach((h, k) => assert.equal(cells[10 + k], Math.log((1000 + h) / 1000).toFixed(6)));
  const before = old.split(',');
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 13]) assert.equal(cells[i], before[i]);
  assert.equal(lines[2], recent);
});

test('snapshot: waits for 00:30 UTC, appends once per day', async () => {
  const dir = await temp();
  const at = time => run({ now: `2026-12-25T${time}Z`, dir, fetchAll: fixture() });
  const rows = async name => (await readFile(join(dir, name), 'utf8')).trim().split('\n').length - 1;

  assert.equal((await at('00:29:59')).appended, false);
  assert.equal(await rows('forward_log.csv'), 0);
  assert.equal((await at('00:30:00')).appended, true);
  assert.equal((await at('12:00:00')).appended, false);
  assert.equal(await rows('forward_log.csv'), 1);
  assert.equal(await rows('history.csv'), 1);
});

test('A-17: a throwing source layer still produces output and a snapshot', async () => {
  const { latest, appended } = await run({
    now: NOW, dir: await temp(), fetchAll: async () => { throw new Error('boom'); },
  });
  assert.equal(appended, true);
  assert.equal(latest.verdict.label, 'No read');
});
