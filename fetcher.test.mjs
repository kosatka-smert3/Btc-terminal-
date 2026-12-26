// fetcher.test.mjs (run: node --test). No live network.
// S-09, D-13, S-03 and call limits run the real fetchAllSources against a
// stubbed global fetch. Request pacing makes them slow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, LOG_HEAD } from './fetcher.mjs';
import { fetchAllSources } from './sources.mjs';
import { HORIZON_SET, configHash } from './backtest.mjs';

const DAY = 864e5;
const NOW = '2026-12-25T12:00:00.000Z';
const TODAY = Date.parse('2026-12-25T00:00:00Z');
const ENV = { FRED_API_KEY: 'k-fred', COINALYZE_API_KEY: 'k-cz', COINGECKO_API_KEY: 'k-cg' }; // fake
const day = ms => new Date(ms).toISOString().slice(0, 10);
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const temp = () => mkdtemp(join(tmpdir(), 'btc-'));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} is not ${b}`);
const OLD_HEAD = 'date,composite,label,layer_a,layer_b,layer_c,coverage,badge,btc_close,manual_inputs,' +
  'ret_7d,ret_14d,ret_28d,outside_count';

// Offline for the whole file. Per-test mocks restore to this, never to real fetch.
globalThis.fetch = async () => reply({ error: 'offline test' }, 503);

const fixture = (raw = {}, quality = {}, series = {}) => async () => {
  const out = { series: structuredClone(series), history: {}, screensRaw: {}, quality, crosscheck_log: [] };
  return Object.defineProperty(out, 'raw', { value: raw });
};

// Four signals: stablecoins +1, dgs2 +1, funding +2, Fear and Greed +1.
const rows = values => values.map((v, i) => {
  const t = TODAY - (values.length - 1 - i) * DAY;
  return { d: day(t), t, v };
});
const scored = () => {
  const ok = as_of => ({ status: 'ok', as_of, source: 'test' });
  return fixture({
    stablecoins: rows([...Array(30).fill(100e9), 103e9]),
    dgs2: rows([...Array(20).fill(4), 3.7]),
    funding: rows([...Array(89).fill(0.01), -0.04]),
    fng: rows([10]),
  }, {}, {
    stablecoins: ok('2026-12-24T00:00:00.000Z'), dgs2: ok('2026-12-22T00:00:00.000Z'),
    funding: ok('2026-12-25T08:00:00.000Z'), fng: ok('2026-12-24T00:00:00.000Z'),
  });
};
const FOUR = ['stablecoins', 'dgs2', 'funding', 'fng'];
async function writeValidation(dir, passing, hash = configHash()) {
  const block = ids => ({
    signals: Object.fromEntries(FOUR.map(id => [id, { votes: ids.includes(id), reason: 'fixture gate' }])),
    composite_gate: { votes: false, reason: 'fixture' },
  });
  await writeFile(join(dir, 'validation.json'), JSON.stringify({
    generated_at: NOW, config_hash: hash,
    ...Object.fromEntries(HORIZON_SET.map(z => [z.key, block(passing[z.key] ?? [])])),
  }));
}
const ALL_PASS = Object.fromEntries(HORIZON_SET.map(z => [z.key, FOUR]));
const readLog = async dir => {
  const [head, ...lines] = (await readFile(join(dir, 'forward_log.csv'), 'utf8')).trim().split('\n');
  const names = head.split(',');
  return { head, lines, rows: lines.map(l => Object.fromEntries(l.split(',').map((v, i) => [names[i], v]))) };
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
  near(res.raw?.funding?.at(-1)?.v ?? res.series.funding?.value, HAND_RESULT);
});

test('S-08: call limits, attribution in latest.json, no keys published', async t => {
  const { res, calls } = await coinalyzeRun(t);
  const count = re => calls.filter(u => re.test(u.hostname)).length;
  assert.ok(count(/coinalyze/) <= 37);
  assert.ok(count(/bitcoin-data/) <= 1);
  const { latest } = await run({ now: NOW, dryRun: true, dir: await temp(), fetchAll: async () => res });
  const quality = JSON.stringify(latest.quality);
  for (const text of ['CC BY-NC', 'Data provided by CoinGecko', 'CoinPaprika', 'Source: Coinalyze'])
    assert.ok(quality.includes(text), `missing attribution: ${text}`);
  for (const key of Object.values(ENV)) assert.ok(!JSON.stringify(latest).includes(key));
});

test('A-18: four verdicts, each with its own gate', async () => {
  const dir = await temp();
  await writeValidation(dir, {
    daily: ['stablecoins', 'dgs2', 'funding'], weekly: ['stablecoins', 'dgs2', 'fng'], twoweek: FOUR,
  });
  const { latest } = await run({ now: NOW, dir, fetchAll: scored() });
  for (const z of HORIZON_SET) {
    for (const key of ['label', 'composite', 'coverage', 'confidence', 'agreement', 'invalidation',
      'badge', 'unread', 'validation_note']) assert.ok(key in latest[z.verdict], `${z.verdict}.${key}`);
    assert.equal(latest[z.verdict].badge, 'Unvalidated');
  }
  near(latest.verdict_daily.composite, 0.75);
  assert.equal(latest.verdict_weekly.label, 'No read'); // only one readable layer
  near(latest.verdict_14d.composite, 2 / 3);
  assert.equal(latest.verdict.label, 'No read');
  assert.equal(latest.verdict.coverage, 0);
  assert.equal(latest.signals_by_horizon.weekly.funding.status, 'context');
  assert.match(latest.signals_by_horizon.weekly.funding.reason, /^validation gate:/);
});

test('A-18: hysteresis counts are separate per horizon', async () => {
  const dir = await temp();
  await writeValidation(dir, ALL_PASS);
  const prev = {
    date: '2026-12-24', composite: 0, label: 'Neutral', outside_count: 0,
    daily_label: 'Neutral', daily_outside_count: 1, weekly_label: 'Neutral', weekly_outside_count: 0,
    '14d_label': 'Bullish bias', '14d_outside_count': 1,
  };
  await writeFile(join(dir, 'forward_log.csv'),
    `${LOG_HEAD.join(',')}\n${LOG_HEAD.map(h => prev[h] ?? '').join(',')}\n`);
  const check = latest => {
    assert.equal(latest.verdict_daily.label, 'Bullish bias'); // second snapshot outside
    assert.equal(latest.verdict_weekly.label, 'Neutral'); // first
    assert.equal(latest.verdict_14d.label, 'Bullish bias');
    assert.equal(latest.verdict.label, 'Neutral');
    assert.deepEqual(HORIZON_SET.map(z => latest[z.verdict].outsideCount), [0, 1, 0, 1]);
  };
  check((await run({ now: NOW, dir, fetchAll: scored() })).latest);
  const row = (await readLog(dir)).rows.at(-1);
  assert.deepEqual(HORIZON_SET.map(z => row[z.outside]), ['0', '1', '0', '1']);
  // A later run the same day moves nothing.
  check((await run({ now: '2026-12-25T13:00:00Z', dir, fetchAll: scored() })).latest);
  assert.equal((await readLog(dir)).rows.length, 2);
});

test('A-18: the CSV header is migrated once and old rows are preserved', async () => {
  const dir = await temp();
  const old = '2026-12-20,0.2,Bullish bias,1,0,0,0.9,Unvalidated,1000,,,,,1';
  await writeFile(join(dir, 'forward_log.csv'), `${OLD_HEAD}\n${old}\n`);
  const at = () => run({ now: '2026-12-25T00:10:00Z', dir, fetchAll: fixture() });
  await at();
  const first = await readLog(dir);
  assert.equal(first.head, LOG_HEAD.join(','));
  assert.equal(first.lines[0], old + ','.repeat(10));
  await at();
  assert.deepEqual(await readLog(dir), first);
});

test('B-10 / A-18: matures 1, 7, 14 and 28 day returns without altering other fields', async () => {
  const dir = await temp();
  const old = '2026-11-01,0.2,Bullish bias,1,0,0,0.9,Unvalidated,1000,,,,,1';
  const recent = '2026-12-22,0.1,Neutral,0,0,0,0.9,Unvalidated,1051,,,,,0';
  await writeFile(join(dir, 'forward_log.csv'), `${OLD_HEAD}\n${old}\n${recent}\n`);
  const first = Date.parse('2026-11-01T00:00:00Z');
  const closes = Array.from({ length: 54 }, (_, i) => ({ d: day(first + i * DAY), v: 1000 + i }));
  await run({ now: '2026-12-25T00:10:00Z', dir, fetchAll: fixture({ btc_close: closes }) });

  const { rows: out } = await readLog(dir);
  assert.equal(out.length, 2);
  for (const h of [1, 7, 14, 28]) assert.equal(out[0][`ret_${h}d`], Math.log((1000 + h) / 1000).toFixed(6));
  assert.equal(out[1].ret_1d, Math.log(1052 / 1051).toFixed(6));
  for (const h of [7, 14, 28]) assert.equal(out[1][`ret_${h}d`], '');
  [old, recent].forEach((line, n) => line.split(',').forEach((value, i) => {
    const name = OLD_HEAD.split(',')[i];
    if (!name.startsWith('ret_')) assert.equal(out[n][name], value, name);
  }));
});

test('A-18 / A-15: one manual value is shared and flagged on every verdict', async () => {
  const dir = await temp();
  await writeValidation(dir, { daily: ['stablecoins', 'dgs2', 'funding'], twoweek: FOUR });
  const { latest } = await run({ now: NOW, dir, fetchAll: scored(), manual: { fng: -1 } });
  for (const z of HORIZON_SET) assert.deepEqual(latest[z.verdict].manual_inputs, ['fng'], z.key);
  near(latest.verdict_daily.composite, 0.5); // votes although it failed the daily gate
  near(latest.verdict_14d.composite, 0.5);
  assert.equal((await readLog(dir)).rows.at(-1).manual_inputs, 'fng');
});

test('A-17: missing or outdated validation.json keeps all signals provisional', async () => {
  const dir = await temp();
  const check = async pattern => {
    const { latest } = await run({ now: NOW, dryRun: true, dir, fetchAll: scored() });
    for (const z of HORIZON_SET) {
      assert.equal(latest[z.verdict].badge, 'Unvalidated');
      assert.match(latest[z.verdict].validation_note, pattern);
      near(latest[z.verdict].composite, 2 / 3);
    }
    assert.equal(latest.signals.fng.provisional, true);
  };
  await check(/No validation\.json/);
  await writeValidation(dir, {}, 'old-hash');
  await check(/another config/);
});

test('snapshot: waits for 00:30 UTC, appends once per day', async () => {
  const dir = await temp();
  const at = time => run({ now: `2026-12-25T${time}Z`, dir, fetchAll: fixture() });
  const count = async name => (await readFile(join(dir, name), 'utf8')).trim().split('\n').length - 1;

  assert.equal((await at('00:29:59')).appended, false);
  assert.equal(await count('forward_log.csv'), 0);
  assert.equal((await at('00:30:00')).appended, true);
  assert.equal((await at('12:00:00')).appended, false);
  assert.equal(await count('forward_log.csv'), 1);
  assert.equal(await count('history.csv'), 1);
});

test('A-17: a throwing source layer still produces output and a snapshot', async () => {
  const { latest, appended } = await run({
    now: NOW, dir: await temp(), fetchAll: async () => { throw new Error('boom'); },
  });
  assert.equal(appended, true);
  for (const z of HORIZON_SET) assert.equal(latest[z.verdict].label, 'No read');
});
