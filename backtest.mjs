// backtest.mjs (Node 20 ESM, zero dependencies): config, downloads, replay, gates, report.
// Raw history stays in memory and is never written (3.5). Manual and pasted values are never read.
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { CONFIG, validateValue, scoreSignal, computeVerdict } from './engine.js';
import { VENUES } from './sources.mjs';

const DAY = 864e5, HOUR = 36e5;
const iso = t => new Date(t).toISOString();
const ymd = t => iso(t).slice(0, 10);
const num = x => (x === null || x === undefined || x === '' || x === '.') ? NaN : Number(x);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Any change here alters the config hash. A-18 added the 1, 7 and 14-day gates.
export const PARAMS = {
  horizons: [1, 7, 14, 28], resamples: 2000, ci: 0.95, costPerSide: 0.001, randomRuns: 1000, seed: 20261226,
  executionLagDays: 1, subPeriods: 4, gate: { horizon: 28, minDays: 730, minPositive: 3 },
  badge: { minLog: 90, supportedLog: 180 }, shortBorrowAnnual: 0.10,
};
// One place for the horizon names and forward-log columns; fetcher.mjs imports it.
export const HORIZON_SET = [
  { h: 1, key: 'daily', title: 'Daily', composite: 'daily_composite', label: 'daily_label',
    outside: 'daily_outside_count', verdict: 'verdict_daily' },
  { h: 7, key: 'weekly', title: 'Weekly', composite: 'weekly_composite', label: 'weekly_label',
    outside: 'weekly_outside_count', verdict: 'verdict_weekly' },
  { h: 14, key: 'twoweek', title: '14-day', composite: '14d_composite', label: '14d_label',
    outside: '14d_outside_count', verdict: 'verdict_14d' },
  { h: 28, key: 'monthly', title: 'Monthly', composite: 'composite', label: 'label',
    outside: 'outside_count', verdict: 'verdict' },
];
export function configHash() {
  const text = JSON.stringify({ CONFIG, PARAMS, VENUES },
    (k, v) => typeof v === 'number' && !Number.isFinite(v) ? String(v) : v);
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

// ---------- transport ----------
async function http(url, { as = 'json', gap = 300, ...opt } = {}) {
  const host = new URL(url).hostname; // errors never include URL or key (R-02)
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...opt, signal: AbortSignal.timeout(45000),
      headers: { 'User-Agent': 'btc-terminal/3.2 (personal, non-commercial)', ...opt.headers },
    });
    if (res.status === 429 && attempt === 0) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) || 60, 90) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`${host}: HTTP ${res.status}`);
    const body = as === 'text' ? await res.text() : await res.json();
    await sleep(gap);
    return body;
  }
}

// ---------- row shapes: {d, t, v}, t = as-of time ----------
const bar = (day, v) => ({ d: ymd(day), t: day + DAY, v });
const obs = (d, v) => ({ d: d.slice(0, 10), t: Date.parse(d.slice(0, 10)), v });
const tidy = rows => [...new Map(rows.filter(r => Number.isFinite(r.v) && Number.isFinite(r.t))
  .map(r => [r.d, r])).values()].sort((a, b) => a.t - b.t);
const floor = t => Math.floor(t / DAY) * DAY;

// ---------- loaders (3.2 order, one whole source per series, R-05) ----------
function loaders(env, now, dir) {
  const memo = new Map();
  const once = (k, f) => memo.get(k) ?? memo.set(k, f()).get(k);

  const cm = metric => once(metric, async () => {
    let url = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc' +
      `&metrics=${metric}&frequency=1d&page_size=10000&start_time=2010-07-01&paging_from=start`;
    const rows = [];
    while (url) {
      const j = await http(url, { gap: 700 });
      rows.push(...j.data.map(x => bar(Date.parse(x.time.slice(0, 10)), num(x[metric]))));
      url = j.next_page_url;
    }
    return tidy(rows);
  });
  const combine = (a, rest, fn) => {
    const maps = rest.map(l => new Map(l.map(r => [r.d, r.v])));
    return a.filter(r => maps.every(m => m.has(r.d))).map(r => ({ ...r, v: fn(r.v, ...maps.map(m => m.get(r.d))) }));
  };
  // FeeTotUSD is refused to the Community tier (HTTP 403): fees = FeeTotNtv x PriceUSD.
  const cmRevenue = async () => {
    const iss = await cm('IssTotUSD');
    return combine(iss, [await cm('FeeTotNtv'), await cm('PriceUSD')], (i, f, p) => i + f * p);
  };
  const coinbase = async () => {
    const rows = [];
    for (let start = Date.parse('2015-07-20'); start < floor(now); start += 300 * DAY) {
      const j = await http('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400' +
        `&start=${iso(start)}&end=${iso(Math.min(start + 299 * DAY, floor(now) - DAY))}`);
      rows.push(...j.map(c => bar(c[0] * 1000, num(c[4]))));
    }
    return tidy(rows);
  };
  const chain = async () => tidy((await http(
    'https://api.blockchain.info/charts/miners-revenue?timespan=all&format=json&sampled=false', { gap: 1000 }))
    .values.map(p => bar(floor(p.x * 1000), num(p.y))));

  // Same series by two routes: the keyed API, then the public CSV download.
  const fred = (id, isBar) => async () => {
    const row = (d, v) => isBar ? bar(Date.parse(d), num(v)) : obs(d, num(v));
    let first;
    try {
      if (!env.FRED_API_KEY) throw new Error('FRED: no API key');
      const j = await http('https://api.stlouisfed.org/fred/series/observations' +
        `?series_id=${id}&api_key=${env.FRED_API_KEY}&file_type=json&observation_start=2009-01-01`, { gap: 600 });
      return tidy(j.observations.map(o => row(o.date, o.value)));
    } catch (e) { first = e; }
    try {
      const text = await http(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=2009-01-01`,
        { as: 'text', gap: 600 });
      return tidy(text.trim().split('\n').slice(1).map(l => l.split(','))
        .filter(c => /^\d{4}-\d{2}-\d{2}$/.test(c[0])).map(([d, v]) => row(d, v)));
    } catch { throw first; }
  };
  const treasury = (kind, field) => async () => {
    const rows = [];
    for (let y = 2010; y <= new Date(now).getUTCFullYear(); y++) {
      const text = await once(`${kind}${y}`, () => http('https://home.treasury.gov/resource-center/data-chart-center/' +
        `interest-rates/pages/xml?data=${kind}&field_tdr_date_value=${y}`, { as: 'text' }));
      for (const e of text.split('<entry>').slice(1)) {
        const d = e.match(/<d:NEW_DATE[^>]*>([^<]+)</)?.[1];
        const v = e.match(new RegExp(`<d:${field}(?:\\s[^>]*)?>([^<]+)<`))?.[1];
        if (d) rows.push(obs(d, num(v)));
      }
    }
    return tidy(rows);
  };
  const fiscal = async () => {
    const f = encodeURIComponent('account_type:eq:Treasury General Account (TGA) Closing Balance');
    const j = await http('https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/' +
      `operating_cash_balance?filter=${f}&sort=-record_date&page%5Bsize%5D=10000`);
    return tidy(j.data.map(x => obs(x.record_date, num(x.open_today_bal))));
  };
  const nyfed = async () => {
    const j = await http('https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json' +
      `?startDate=2013-01-01&endDate=${ymd(now)}`);
    const sum = new Map();
    for (const o of j.repo.operations)
      sum.set(o.operationDate, (sum.get(o.operationDate) ?? 0) + num(o.totalAmtAccepted) / 1e9);
    return tidy([...sum].map(([d, v]) => obs(d, v)));
  };
  const yahoo = sym => async () => {
    const j = await http(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1d` +
      `&period1=${Date.parse('2009-01-01') / 1000}&period2=${floor(now) / 1000}`,
      { gap: 1000, headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36' } });
    const r = j.chart.result[0], off = r.meta.gmtoffset ?? 0;
    return tidy(r.timestamp.map((ts, i) => bar(floor((ts + off) * 1000), num(r.indicators.quote[0].close[i]))));
  };
  const cboe = file => async () => tidy((await http(
    `https://cdn.cboe.com/api/global/us_indices/daily_prices/${file}_History.csv`, { as: 'text' }))
    .trim().split('\n').slice(1).map(l => {
      const c = l.split(','), [m, d, y] = c[0].split('/').map(Number);
      return bar(Date.UTC(y, m - 1, d), num(c[4]));
    }));
  const llama = async () => tidy((await http('https://stablecoins.llama.fi/stablecoincharts/all'))
    .map(x => bar(floor(x.date * 1000), num(x.totalCirculatingUSD?.peggedUSD))));
  const fng = async () => tidy((await http('https://api.alternative.me/fng/?limit=0'))
    .data.map(x => bar(floor(x.timestamp * 1000), num(x.value))));

  const fundingFile = async () => {
    const rows = JSON.parse(await readFile(`${dir}/funding_daily.json`, 'utf8'));
    return tidy(rows.map(r => bar(Date.parse(r.d), num(r.v))));
  };
  const krakenFunding = async () => {
    const r = (await http('https://futures.kraken.com/derivatives/api/v3/historical-funding-rates?symbol=PF_XBTUSD')).rates;
    const byDay = new Map();
    for (const x of r) { // hourly, timestamp = period start; last 8 hours of each UTC day
      const t = Date.parse(x.timestamp), day = floor(t);
      if (t - day >= 16 * HOUR) byDay.set(day, [...(byDay.get(day) ?? []), x.relativeFundingRate]);
    }
    return tidy([...byDay].filter(([, a]) => a.length === 8)
      .map(([day, a]) => bar(day, a.reduce((s, v) => s + v, 0) * 100)));
  };
  // Daily OI per venue; a day-on-day change uses only venues present on both days (D-04).
  const oi = async () => {
    if (!env.COINALYZE_API_KEY) throw new Error('Coinalyze: no API key');
    const q = new URLSearchParams({ symbols: VENUES.join(','), interval: 'daily', convert_to_usd: true,
      from: Date.parse('2019-01-01') / 1000, to: floor(now) / 1000 - 1 });
    const j = await http(`https://api.coinalyze.net/v1/open-interest-history?${q}`,
      { headers: { api_key: env.COINALYZE_API_KEY }, gap: 1600 * VENUES.length });
    const days = new Map();
    for (const venue of j) for (const p of venue.history) {
      const day = p.t * 1000;
      if (!days.has(day)) days.set(day, bar(day, 0));
      (days.get(day).venues ??= {})[venue.symbol] = p.c;
    }
    return [...days.values()].sort((a, b) => a.t - b.t);
  };

  // [series, minimum rows, [[source, loader], ...]]
  return [
    ['btc_close', 1420, [['Coin Metrics', () => cm('PriceUSD')], ['Coinbase', coinbase]]],
    ['mvrv', 2, [['Coin Metrics', () => cm('CapMVRVCur')]]],
    ['revenue', 365, [['Coin Metrics', cmRevenue], ['Blockchain.com', chain],
      ['Coin Metrics (issuance only, fees excluded)', () => cm('IssTotUSD')]]],
    ['walcl', 169, [['FRED', fred('WALCL')]]],
    ['wdtgal', 169, [['FRED', fred('WDTGAL')], ['FiscalData', fiscal]]],
    ['rrp', 169, [['FRED', fred('RRPONTSYD')], ['New York Fed', nyfed]]],
    ['stablecoins', 31, [['DefiLlama', llama]]],
    ['dgs2', 21, [['FRED', fred('DGS2')], ['US Treasury', treasury('daily_treasury_yield_curve', 'BC_2YEAR')]]],
    ['dfii10', 21, [['FRED', fred('DFII10')], ['US Treasury', treasury('daily_treasury_real_yield_curve', 'TC_10YEAR')]]],
    ['dxy', 21, [['Yahoo', yahoo('DX-Y.NYB')]]],
    ['hy_oas', 21, [['FRED', fred('BAMLH0A0HYM2')]]],
    ['vix', 1, [['Yahoo', yahoo('%5EVIX')], ['FRED', fred('VIXCLS', true)], ['Cboe', cboe('VIX')]]],
    ['vix3m', 1, [['Yahoo', yahoo('%5EVIX3M')], ['Cboe', cboe('VIX3M')], ['FRED', fred('VXVCLS', true)]]],
    ['sp500', 200, [['Yahoo', yahoo('%5EGSPC')], ['FRED', fred('SP500', true)]]],
    ['nasdaq', 200, [['Yahoo', yahoo('%5EIXIC')], ['FRED', fred('NASDAQCOM', true)]]],
    ['funding', 90, [['Coinalyze OI-weighted (file)', fundingFile], ['Kraken Futures', krakenFunding]]],
    ['oi', 2, [['Coinalyze', oi]]],
    ['fng', 1, [['alternative.me', fng]]],
  ];
}

export async function loadData(env, now, dir = 'data') {
  const notes = [], series = {}, sources = {};
  for (const [id, min, chain] of loaders(env, now, dir)) {
    for (const [name, load] of chain) {
      try {
        const rows = (await load()).filter(r => r.t <= now);
        if (rows.length < min) throw new Error(`only ${rows.length} rows, needs ${min}`);
        series[id] = rows;
        sources[id] = name;
        break;
      } catch (e) { notes.push(`${id} / ${name}: ${e.message}`); }
    }
    if (!series[id]) notes.push(`${id}: unread for the whole backtest`);
  }
  notes.push('basis: no free history of expired quarterlies; unread on every date');
  notes.push('Binance Futures and Bybit are not requested (often blocked on GitHub runners)');
  return { series, sources, notes };
}

// ---------- replay ----------
// Publication lags stay in engine.js (R-03): find the first day it accepts each row.
const PROBE = { none: ['funding', 0], day: ['hashrate', 1], bday: ['dgs2', 1],
  friday: ['netliq', 5e6], monday: ['dtwexbgs', 1] };
const LAG_OF = { walcl: 'friday', wdtgal: 'friday', rrp: 'bday', funding: 'none', oi: 'none' };
function usableTime(id, t) {
  const [probe, v] = PROBE[LAG_OF[id] ?? CONFIG.series[id]?.lag ?? 'day'];
  for (let k = 0; k <= 7; k++) {
    const u = k ? floor(t) + k * DAY : t;
    if (!validateValue(probe, v, iso(t), iso(u)).reason?.includes('not yet')) return u;
  }
  throw new Error(`no publication time for ${id}`);
}

export const VOTING = Object.values(CONFIG.layers).flatMap(c => Object.values(c).flat());
const INPUTS = {
  mvrv: ['mvrv'], mayer: ['btc_close'], regime: ['btc_close'], puell: ['revenue'],
  netliq: ['walcl', 'wdtgal', 'rrp'], stablecoins: ['stablecoins'], dgs2: ['dgs2'], dfii10: ['dfii10'],
  dxy: ['dxy'], hy_oas: ['hy_oas'], vix: ['vix', 'vix3m'], equity_trend: ['sp500', 'nasdaq'],
  funding: ['funding'], oi_price: ['btc_close', 'oi', 'funding'], basis: ['basis'], fng: ['fng'],
};
// Holiday Wednesdays: the last value published at most 6 days earlier (same rule as sources.mjs).
function weekValue(map, d) {
  for (let k = 0; k <= 6; k++) {
    const v = map.get(ymd(Date.parse(d) - k * DAY));
    if (v !== undefined) return v;
  }
  return undefined;
}

// One record per day D, using only what was published by the close of D.
// Note: mayer rescans its history daily inside engine.js, so this takes a while.
export function replay({ series }) {
  const state = Object.fromEntries(Object.entries(series).map(([id, rows]) =>
    [id, { rows, ready: rows.map(r => usableTime(id, r.t)), n: 0 }]));
  const prices = series.btc_close ?? [];
  const priceOn = new Map(prices.map(r => [r.d, r.v]));
  const days = [];

  for (const { d } of prices) {
    const now = Date.parse(d) + DAY, nowIso = iso(now);
    for (const s of Object.values(state)) while (s.n < s.rows.length && s.ready[s.n] <= now) s.n++;
    const rows = (id, k) => {
      const s = state[id];
      return s ? s.rows.slice(k ? Math.max(0, s.n - k) : 0, s.n) : [];
    };
    const vals = (id, k) => rows(id, k).map(r => r.v);
    const last = id => rows(id, 1)[0];
    const at = id => last(id) && iso(last(id).t);
    const one = (id, extra) => ({ now: nowIso, asOf: at(id), ...extra });
    const many = (ids, extra) => ({ now: nowIso, asOf: Object.fromEntries(ids.map(i => [i, at(i)])), ...extra });

    const closes = vals('btc_close');
    const tga = new Map(rows('wdtgal', 1200).map(r => [r.d, r.v]));
    const rrp = new Map(rows('rrp', 1600).map(r => [r.d, r.v]));
    const weeks = rows('walcl', 169)
      .map(r => ({ walcl: r.v, wdtgal: weekValue(tga, r.d), rrp: weekValue(rrp, r.d) }));

    // Close-of-day inputs: price, open interest and funding are observed at the close.
    const today = priceOn.get(d), before = priceOn.get(ymd(now - 2 * DAY));
    const oiNow = state.oi?.rows.find(r => r.t === now), oiPrev = state.oi?.rows.find(r => r.t === now - DAY);
    const shared = Object.keys(oiNow?.venues ?? {}).filter(s => oiPrev?.venues?.[s] > 0);
    const total = r => shared.length ? shared.reduce((a, s) => a + r.venues[s], 0) : undefined;

    const inputs = {
      mvrv: one('mvrv', { value: last('mvrv')?.v, history: vals('mvrv') }),
      mayer: one('btc_close', { closes }),
      regime: one('btc_close', { closes }),
      puell: one('revenue', { revenue: vals('revenue', 365) }),
      netliq: { now: nowIso, asOf: at('walcl'), weeks },
      stablecoins: one('stablecoins', { series: vals('stablecoins', 31) }),
      dgs2: one('dgs2', { series: vals('dgs2', 21) }),
      dfii10: one('dfii10', { series: vals('dfii10', 21) }),
      dxy: one('dxy', { series: vals('dxy', 21) }),
      hy_oas: one('hy_oas', { series: vals('hy_oas', 21) }),
      vix: many(['vix', 'vix3m'], { vix: last('vix')?.v, vix3m: last('vix3m')?.v }),
      equity_trend: many(['sp500', 'nasdaq'], { sp500: vals('sp500', 200), nasdaq: vals('nasdaq', 200) }),
      funding: one('funding', { value: last('funding')?.v, history: vals('funding', 90) }),
      oi_price: {
        now: nowIso, asOf: { price: nowIso, oi: oiNow && nowIso, funding: at('funding') },
        price: today, price24hAgo: before, funding: last('funding')?.v,
        oi: oiNow && total(oiNow), oi24hAgo: oiPrev && total(oiPrev),
      },
      basis: { now: nowIso },
      fng: one('fng', { value: last('fng')?.v }),
    };
    days.push({ d, scores: Object.fromEntries(VOTING.map(id => [id, scoreSignal(id, inputs[id])])) });
  }
  // D-04: dates where open interest could not be read.
  const oiUnread = days.filter(x => x.scores.oi_price.status !== 'ok').map(x => x.d);
  return { days, priceOn, oiUnread };
}
// ---------- PART 2: append below Part 1, replacing "// PART 2 NEXT" ----------
function rng(seed) { // mulberry32: same data gives the same report
  return () => {
    let t = seed += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const total = a => a.reduce((x, y) => x + y, 0);
const avg = a => a.length ? total(a) / a.length : null;
const round = x => Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null;
const addDays = (d, k) => ymd(Date.parse(d) + k * DAY);

function ranks(a) {
  const order = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const out = new Array(a.length);
  for (let i = 0, j; i < order.length; i = j) {
    for (j = i; j < order.length && order[j][0] === order[i][0];) j++;
    for (let k = i; k < j; k++) out[order[k][1]] = (i + j - 1) / 2;
  }
  return out;
}
const icCols = (x, y) => {
  const a = ranks(x), b = ranks(y);
  return [a, b, a.map(v => v * v), b.map(v => v * v), a.map((v, i) => v * b[i])];
};
const corr = ([x, y, xx, yy, xy], n) => {
  const den = Math.sqrt((n * xx - x * x) * (n * yy - y * y));
  return den > 0 ? (n * xy - x * y) / den : NaN;
};
const spearman = (x, y) => x.length > 2 ? corr(icCols(x, y).map(total), x.length) : NaN;

// Moving block bootstrap on column sums. Ranks are fixed from the full sample.
function bootstrap(cols, block, stat) {
  const n = cols[0]?.length ?? 0;
  if (n < 2 * block) return null;
  const pre = cols.map(c => {
    const p = new Float64Array(n + 1);
    c.forEach((v, i) => { p[i + 1] = p[i] + v; });
    return p;
  });
  const rand = rng(PARAMS.seed), out = [];
  for (let b = 0; b < PARAMS.resamples; b++) {
    const sums = cols.map(() => 0);
    for (let left = n; left > 0; left -= block) {
      const len = Math.min(block, left), s = Math.floor(rand() * (n - len + 1));
      for (let k = 0; k < cols.length; k++) sums[k] += pre[k][s + len] - pre[k][s];
    }
    const v = stat(sums, n);
    if (Number.isFinite(v)) out.push(v);
  }
  if (out.length < PARAMS.resamples / 2) return null;
  out.sort((a, b) => a - b);
  const q = p => out[Math.min(out.length - 1, Math.floor(p * out.length))];
  const m = avg(out);
  return { lo: q((1 - PARAMS.ci) / 2), hi: q(1 - (1 - PARAMS.ci) / 2), variance: avg(out.map(v => (v - m) ** 2)) };
}
// Block is at least the horizon (A-18).
const blockFor = (h, n) => Math.max(h, Math.ceil(Math.cbrt(n)));

// obs: [{d, s}] = date and score. Return: trade at close D+1, exit h days later.
// Sub-periods are four equal spans of the whole scored history, so they match on every horizon.
export function evaluate(obsList, priceOn, h) {
  const rows = [];
  for (const { d, s } of obsList) {
    const entry = priceOn.get(addDays(d, PARAMS.executionLagDays));
    const exit = priceOn.get(addDays(d, PARAMS.executionLagDays + h));
    if (Number.isFinite(s) && entry > 0 && exit > 0) rows.push({ d, s, r: Math.log(exit / entry) });
  }
  const n = rows.length, block = blockFor(h, n);
  const x = rows.map(v => v.s), y = rows.map(v => v.r);
  const ic = spearman(x, y);
  const boot = Number.isFinite(ic) ? bootstrap(icCols(x, y), block, corr) : null;
  const dir = rows.filter(v => v.s !== 0);
  const hits = dir.map(v => Number(Math.sign(v.r) === Math.sign(v.s)));
  const signedReturns = dir.map(v => Math.sign(v.s) * v.r);
  const up = avg(rows.map(v => Number(v.r > 0))), long = avg(dir.map(v => Number(v.s > 0)));
  const mean = ([a], k) => a / k, range = b => b && [round(b.lo), round(b.hi)];
  const sub = [];
  const scored = obsList.filter(o => Number.isFinite(o.s));
  if (n) {
    const first = Date.parse(scored[0].d), span = Date.parse(scored.at(-1).d) - first + DAY;
    for (let k = 0; k < PARAMS.subPeriods; k++) {
      const part = rows.filter(v => Math.floor((Date.parse(v.d) - first) * PARAMS.subPeriods / span) === k);
      sub.push(round(spearman(part.map(v => v.s), part.map(v => v.r))));
    }
  }
  return {
    n, historyDays: scored.length, nEffective: boot?.variance > 0 ? Math.min(n, Math.round(1 + 1 / boot.variance)) : null,
    ic: round(ic), ci: range(boot), subPeriods: sub,
    hitRate: round(avg(hits)), hitCi: range(bootstrap([hits], block, mean)),
    baseRate: dir.length ? round(up * long + (1 - up) * (1 - long)) : null,
    signedReturn: round(avg(signedReturns)), returnCi: range(bootstrap([signedReturns], block, mean)),
  };
}

export function evaluateGate(result) {
  const g = PARAMS.gate, reasons = [];
  const days = result?.historyDays ?? result?.n ?? 0;
  const positive = (result?.subPeriods ?? []).filter(v => v > 0).length;
  if (days < g.minDays) return { votes: false, reason: `history ${days} days, needs ${g.minDays}` };
  if (positive < g.minPositive) reasons.push(`IC positive in ${positive} of ${PARAMS.subPeriods} sub-periods`);
  if (!(result?.ci?.[0] > 0)) reasons.push('95% interval not entirely above 0');
  return { votes: !reasons.length, reason: reasons.join('; ') || 'passes' };
}
// historyDays = days the signal was read (same on every horizon); pairs = days with a forward return.
const gateEntry = r => ({
  ...evaluateGate(r), ic: r.ic, ciLow: r.ci?.[0] ?? null, ciHigh: r.ci?.[1] ?? null,
  subperiods: r.subPeriods, effN: r.nEffective, historyDays: r.historyDays, pairs: r.n,
});
const horizons = (list, priceOn) => Object.fromEntries(PARAMS.horizons.map(h => [h, evaluate(list, priceOn, h)]));

// Verdict path through engine.js, with its hysteresis. `allowed` = signals that may vote.
function verdicts(days, allowed) {
  let prevLabel = null, prevOutsideCount = 0;
  return days.map(({ d, scores }) => {
    const use = Object.fromEntries(Object.entries(scores)
      .map(([id, s]) => [id, allowed.has(id) ? s : { score: null, status: 'context' }]));
    const v = computeVerdict({ scores: use, prevLabel, prevOutsideCount, snapshot: true });
    prevLabel = v.label; prevOutsideCount = v.outsideCount;
    return { d, label: v.label, composite: v.composite, layers: v.layers };
  });
}
const active = path => path.slice(Math.max(0, path.findIndex(x => x.label !== 'No read')));

// ---------- strategies ----------
function simulate(dates, pos, priceOn, cost) {
  let prev = 0, equity = 0, peak = 0, drawdown = 0, trades = 0;
  const daily = dates.map((d, i) => {
    const a = priceOn.get(addDays(d, 1)), b = priceOn.get(addDays(d, 2));
    if (!(a > 0 && b > 0)) return 0;
    const p = pos[i], turn = Math.abs(p - prev);
    prev = p;
    if (turn) trades++;
    const borrow = p < 0 ? PARAMS.shortBorrowAnnual / 365 : 0;
    const r = Math.log(Math.max(1e-9, 1 + p * (b / a - 1) - turn * cost - borrow));
    equity += r; peak = Math.max(peak, equity); drawdown = Math.max(drawdown, 1 - Math.exp(equity - peak));
    return r;
  });
  const n = daily.length, m = avg(daily) ?? 0;
  const sd = Math.sqrt(avg(daily.map(v => (v - m) ** 2)) ?? 0);
  const annual = x => Math.exp(x * 365) - 1;
  const boot = bootstrap([daily], PARAMS.gate.horizon, ([s], k) => s / k);
  return {
    days: n, logReturn: round(equity), annual: round(annual(m)),
    annualCi: boot && [round(annual(boot.lo)), round(annual(boot.hi))],
    sharpe: sd ? round(m / sd * Math.sqrt(365)) : null, maxDrawdown: round(drawdown),
    exposure: round(avg(pos.map(Math.abs))), trades,
  };
}
function strategies(path, priceOn) {
  if (path.length < 2) return null;
  const dates = path.map(x => x.d), c = PARAMS.costPerSide, n = CONFIG.windows.sma;
  const long = path.map(x => Number(x.label.includes('ullish')));
  const short = path.map((x, i) => x.label.includes('earish') ? -1 : long[i]);
  const trend = dates.map(d => { // closes published by D: up to D-1
    const a = [];
    for (let k = n; k >= 1; k--) a.push(priceOn.get(addDays(d, -k)));
    return a.every(v => v > 0) ? Number(a.at(-1) > avg(a)) : 0;
  });
  const run = pos => ({ gross: simulate(dates, pos, priceOn, 0), net: simulate(dates, pos, priceOn, c) });
  const out = {
    strategy: run(long), shortSensitivity: run(short),
    buyAndHold: run(dates.map(() => 1)), sma200: run(trend),
  };
  // Random baseline: circular shifts keep exposure and turnover.
  const rand = rng(PARAMS.seed), mine = out.strategy.net.logReturn;
  const rets = dates.map(d => {
    const a = priceOn.get(addDays(d, 1)), b = priceOn.get(addDays(d, 2));
    return a > 0 && b > 0 ? b / a - 1 : 0;
  });
  let beat = 0;
  const results = [];
  for (let k = 0; k < PARAMS.randomRuns; k++) {
    const shift = 1 + Math.floor(rand() * (long.length - 1));
    let prev = 0, sum = 0;
    for (let i = 0; i < long.length; i++) {
      const p = long[(i + shift) % long.length];
      sum += Math.log(1 + p * rets[i] - Math.abs(p - prev) * c);
      prev = p;
    }
    results.push(sum);
    if (sum >= mine) beat++;
  }
  out.random = { runs: PARAMS.randomRuns, meanLogReturn: round(avg(results)),
    pValue: round((1 + beat) / (1 + PARAMS.randomRuns)) };
  return out;
}

// ---------- forward log and badge ----------
export async function readLog(dir) {
  let lines = [];
  try { lines = (await readFile(`${dir}/forward_log.csv`, 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const head = lines.shift()?.split(',').map(x => x.trim()) ?? [];
  return lines.map(l => {
    const c = l.split(',');
    return Object.fromEntries(head.map((h, i) => [h, (c[i] ?? '').trim()]));
  });
}
const filled = v => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
// Also used by fetcher.mjs, so live and report share one calculation.
// days = snapshots with this horizon's label; matured = those with a return; scored = also a composite.
export function forwardLogStats(rows, hz, extraDays = 0) {
  const logged = rows.filter(r => r[hz.label]);
  const matured = logged.filter(r => filled(r[`ret_${hz.h}d`]));
  const done = matured.filter(r => filled(r[hz.composite]));
  const days = logged.length + extraDays;
  const x = done.map(r => Number(r[hz.composite])), y = done.map(r => Number(r[`ret_${hz.h}d`]));
  const ic = days >= PARAMS.badge.minLog ? spearman(x, y) : NaN;
  const boot = Number.isFinite(ic) ? bootstrap(icCols(x, y), blockFor(hz.h, x.length), corr) : null;
  return { days, matured: matured.length, scored: done.length, ic: round(ic), ci: boot && [round(boot.lo), round(boot.hi)] };
}
// Whole-log summary. A return for date D over h days fills once the close of D+h is published,
// which is the first run on or after D+h+2 (close, then the one-day publication lag).
export function forwardLogSummary(rows) {
  const dated = rows.filter(r => r.date);
  const count = h => dated.filter(r => filled(r[`ret_${h}d`])).length;
  const due = h => {
    const next = dated.find(r => !filled(r[`ret_${h}d`]));
    return next ? ymd(Date.parse(next.date) + (h + 2) * DAY) : null;
  };
  return {
    days: dated.length, rows: dated.length,
    first_date: dated[0]?.date ?? null, last_date: dated.at(-1)?.date ?? null,
    matured: Object.fromEntries(PARAMS.horizons.map(h => [`${h}d`, count(h)])),
    next_due: Object.fromEntries(PARAMS.horizons.map(h => [`${h}d`, due(h)])),
    by_horizon: Object.fromEntries(HORIZON_SET.map(z => [z.key, forwardLogStats(dated, z)])),
  };
}
export function evidenceBadge(gate, log) {
  if (!gate.votes || log.days < PARAMS.badge.minLog || log.ci?.[1] < 0) return 'Unvalidated';
  return log.days >= PARAMS.badge.supportedLog && log.ci?.[0] > 0 ? 'Supported' : 'Weak';
}

// ---------- report ----------
const ranges = dates => dates.reduce((out, d) => {
  const last = out.at(-1);
  if (last && addDays(last[1], 1) === d) last[1] = d; else out.push([d, d]);
  return out;
}, []).map(([a, b]) => a === b ? a : `${a} to ${b}`);
const table = (head, rows) => [head, head.map(() => '---'), ...rows]
  .map(r => `| ${r.map(v => v ?? '–').join(' | ')} |`).join('\n');
const span = a => a ? `${a[0]} to ${a[1]}` : null;

function markdown(r) {
  const icRows = group => Object.entries(group).flatMap(([id, byH]) => PARAMS.horizons.map(h => {
    const x = byH[h];
    return [id, h, x.n, x.nEffective, x.ic, span(x.ci), x.subPeriods.map(v => v ?? '–').join(' / '),
      x.hitRate, span(x.hitCi), x.baseRate, x.signedReturn, span(x.returnCi)];
  }));
  const icHead = ['Name', 'Days ahead', 'n', 'Eff. n', 'IC', 'IC 95%', 'Sub-period IC', 'Hit', 'Hit 95%', 'Base',
    'Signed return', 'Return 95%'];
  const sim = s => !s ? 'Too few days.' : table(
    ['Run', 'Costs', 'Days', 'Annual', 'Annual 95%', 'Sharpe', 'Max drawdown', 'Exposure', 'Trades'],
    Object.entries(s).filter(([k]) => k !== 'random').flatMap(([k, v]) => ['gross', 'net'].map(c => {
      const m = v[c];
      return [k, c === 'net' ? '10 bp per side' : 'none', m.days, m.annual, span(m.annualCi), m.sharpe,
        m.maxDrawdown, m.exposure, m.trades];
    }))) + `\n\nRandom signals (${s.random.runs}): p-value ${s.random.pValue}.`;
  const d = r.disclosure;
  return [
    '# BTC terminal backtest', '**About 3 cycles.** This cannot prove an edge.',
    `Evidence badge (monthly): **${r.badge}**. Config hash: \`${r.configHash}\`. Generated ${r.generatedAt}.`,
    '## Read this first',
    'The 1, 7 and 14-day horizons were added after the 28-day gate returned zero passes (amendment A-18). ' +
    'No thresholds or weights were changed. The config hash is new.',
    `There are ${d.gates} gates (${d.signals} signals × ${d.horizons} horizons). At 5%, about ${d.at5} would be ` +
    `expected to pass by chance. The gate needs the whole 95% interval above 0, a one-sided 2.5% test, ` +
    `so the figure for that test alone is about ${d.at2_5}. These assume no real relationship. The other two ` +
    'conditions should lower it, and related signals and horizons can pass or fail together. ' +
    `Gates passed in this run: ${d.passed}.`,
    'Gates are chosen and measured on the same history, so gated results are in-sample. ' +
    'Only the forward log is out of sample. FRED figures are revised, not as first published.',
    '## Inputs', table(['Series', 'Source', 'First', 'Last', 'Rows'], r.inputs),
    '## Gates by horizon', table(['Signal', ...HORIZON_SET.map(z => z.title)],
      Object.entries(r.signals).map(([id, s]) =>
        [id, ...HORIZON_SET.map(z => s.gates[z.key].votes ? 'votes' : s.gates[z.key].reason)])),
    '## Signals: start and score counts', table(
      ['Signal', 'First read', '-2', '-1', '0', '+1', '+2'],
      Object.entries(r.signals).map(([id, s]) => [id, s.first, ...s.histogram])),
    '## History', 'History is the number of days a signal could be read, the same on every horizon. ' +
    'Daily forward returns do not overlap; the bootstrap block is at least the horizon.',
    table(['Signal', 'Scored days', 'Input rows'], Object.entries(r.signals).map(([id, s]) =>
      [id, s.gates.daily.historyDays, Object.entries(s.gates.daily.inputRows).map(([k, n]) => `${k} ${n}`).join(', ')])),
    'Manual values, pasted ETF flows and netflow: context only, Unvalidated, never used here.',
    '## Signal results', table(icHead, icRows(Object.fromEntries(
      Object.entries(r.signals).map(([id, s]) => [id, s.results])))),
    '## Layers (all signals, before any gate)', table(icHead, icRows(r.layers)),
    '## Composite (monthly gate for "gated")', table(icHead, icRows({ 'all signals': r.composite.all, gated: r.composite.gated })),
    ...HORIZON_SET.flatMap(z => {
      const x = r.byHorizon[z.key];
      return [`## ${z.title} verdict (${z.h}-day)`,
        `Voting: ${x.voting.join(', ') || 'none'}. Composite gate: ${x.compositeGate.reason}. Badge: ${x.badge}. ` +
        `Forward log: ${x.forward.days} days, ${x.forward.matured} matured, IC ${x.forward.ic ?? '–'}, ` +
        `interval ${span(x.forward.ci) ?? '–'}.`,
        sim(x.strategies)];
    }),
    '## Strategy, all signals (reference)', sim(r.strategies.all),
    `## Full-signal period\n\n${r.fullPeriod.days} days, ${r.fullPeriod.first ?? '–'} to ${r.fullPeriod.last ?? '–'}. ` +
    `Never readable and left out: ${r.fullPeriod.neverRead.join(', ') || 'none'}.`, sim(r.fullPeriod.strategies),
    `## Open interest unread dates\n\n${ranges(r.oiUnread).join('; ') || 'none'}`,
    '## Notes', r.notes.map(n => `- ${n}`).join('\n'),
  ].join('\n\n') + '\n';
}

// ---------- run ----------
export async function runBacktest({
  env = process.env, now = Date.now(), fixture = null, dryRun = false, dir = 'data',
} = {}) {
  let data;
  if (fixture) {
    const f = typeof fixture === 'string' ? JSON.parse(await readFile(fixture, 'utf8')) : fixture;
    const series = Object.fromEntries(Object.entries(f.series).map(([id, rows]) =>
      [id, rows.map(x => ({ ...x, t: x.t ?? Date.parse(x.d) + DAY }))]));
    data = { series, sources: {}, notes: ['fixture run'], expect: f.expect };
    now = f.now ? Date.parse(f.now) : now;
  } else data = await loadData(env, now, dir);

  const { days, priceOn, oiUnread } = replay(data);
  if (!days.length) throw new Error('no BTC price history: nothing to replay');
  const signals = {};
  for (const id of VOTING) {
    const ok = days.filter(x => x.scores[id].status === 'ok').map(x => ({ d: x.d, s: x.scores[id].score }));
    const results = horizons(ok, priceOn);
    const inputRows = Object.fromEntries((INPUTS[id] ?? []).map(k => [k, data.series[k]?.length ?? 0]));
    const gates = Object.fromEntries(HORIZON_SET.map(z => {
      const g = gateEntry(results[z.h]);
      // Say which input is short: a 90-day warm-up turns 95 funding rows into about 6 scored days.
      if (g.historyDays < PARAMS.gate.minDays)
        g.reason += ` (input rows: ${Object.entries(inputRows).map(([k, n]) => `${k} ${n}`).join(', ')})`;
      return [z.key, { ...g, inputRows }];
    }));
    signals[id] = {
      first: ok[0]?.d ?? null, histogram: [-2, -1, 0, 1, 2].map(k => ok.filter(o => o.s === k).length),
      results, gates, votes: gates.monthly.votes, reason: gates.monthly.reason,
    };
  }

  const log = await readLog(dir);
  const composite = path => horizons(path.map(x => ({ d: x.d, s: x.composite ?? NaN })), priceOn);
  const all = verdicts(days, new Set(VOTING));
  const byHorizon = {};
  let monthlyGated;
  for (const z of HORIZON_SET) {
    const voting = VOTING.filter(id => signals[id].gates[z.key].votes);
    const path = verdicts(days, new Set(voting));
    const results = composite(path);
    const compositeGate = gateEntry(results[z.h]);
    if (!compositeGate.historyDays) compositeGate.reason = voting.length
      ? `no composite history: ${voting.join(', ')} never give 2 readable layers`
      : 'no composite history: no signal passed this horizon';
    const forward = forwardLogStats(log, z);
    byHorizon[z.key] = {
      horizon: z.h, voting, compositeGate, forward,
      badge: evidenceBadge(compositeGate, forward), strategies: strategies(active(path), priceOn),
    };
    if (z.key === 'monthly') monthlyGated = results;
  }
  const monthly = byHorizon.monthly;

  const layers = Object.fromEntries(Object.keys(CONFIG.layers).map(l =>
    [l, horizons(all.map(x => ({ d: x.d, s: x.layers[l].score ?? NaN })), priceOn)]));
  const readable = VOTING.filter(id => signals[id].first);
  const full = new Set(days.filter(x => readable.every(id => x.scores[id].status === 'ok')).map(x => x.d));
  const fullPath = all.filter(x => full.has(x.d));
  const gateCount = VOTING.length * HORIZON_SET.length;

  const report = {
    generatedAt: iso(now), configHash: configHash(), cycles: 'about 3 cycles', badge: monthly.badge,
    disclosure: {
      signals: VOTING.length, horizons: HORIZON_SET.length, gates: gateCount,
      at5: round(gateCount * 0.05), at2_5: round(gateCount * (1 - PARAMS.ci) / 2),
      passed: HORIZON_SET.reduce((n, z) => n + byHorizon[z.key].voting.length, 0),
    },
    inputs: Object.entries(data.series).map(([id, a]) =>
      [id, data.sources[id] ?? 'fixture', a[0]?.d, a.at(-1)?.d, a.length]),
    signals, layers, byHorizon, composite: { all: composite(all), gated: monthlyGated },
    compositeGate: monthly.compositeGate, forward: monthly.forward, oiUnread,
    strategies: { gated: monthly.strategies, all: strategies(active(all), priceOn) },
    // Gaps inside this period are skipped, so positions carry across them.
    fullPeriod: { days: fullPath.length, first: fullPath[0]?.d, last: fullPath.at(-1)?.d,
      neverRead: VOTING.filter(id => !signals[id].first), strategies: strategies(fullPath, priceOn) },
    notes: data.notes,
  };

  // V-08 / B-01: one fixture day must give the same verdict as live.
  if (data.expect) {
    const day = days.find(x => x.d === data.expect.d);
    const got = day && computeVerdict({ scores: day.scores, snapshot: true });
    if (!got || got.label !== data.expect.label || got.composite !== data.expect.composite)
      throw new Error(`fixture mismatch on ${data.expect.d}`);
  }

  // Top-level signals, composite_gate and badge stay as the monthly (28-day) entry.
  const block = key => ({
    horizon: byHorizon[key].horizon, badge: byHorizon[key].badge,
    signals: Object.fromEntries(VOTING.map(id => [id, signals[id].gates[key]])),
    composite_gate: byHorizon[key].compositeGate, forward: byHorizon[key].forward,
  });
  const validation = {
    generated_at: report.generatedAt, config_hash: report.configHash, ...block('monthly'),
    ...Object.fromEntries(HORIZON_SET.map(z => [z.key, block(z.key)])),
  };
  if (!dryRun) {
    const out = fixture ? `${dir}/fixture-out` : dir; // a fixture never overwrites real results
    await mkdir(out, { recursive: true });
    await writeFile(`${out}/validation.json`, JSON.stringify(validation, null, 1) + '\n');
    await writeFile(`${out}/backtest-report.md`, markdown(report));
    await writeFile(`${out}/backtest-report.json`, JSON.stringify(report) + '\n');
  }
  return { report, validation };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  try {
    const { report } = await runBacktest({
      fixture: args.includes('--fixture') ? 'fixtures/backtest.json' : null,
      dryRun: args.includes('--dry-run'),
    });
    console.log(JSON.stringify({
      config_hash: report.configHash, cycles: report.cycles, disclosure: report.disclosure,
      voting: Object.fromEntries(HORIZON_SET.map(z => [z.key, report.byHorizon[z.key].voting])),
      badges: Object.fromEntries(HORIZON_SET.map(z => [z.key, report.byHorizon[z.key].badge])),
    }, null, 2));
  } catch (e) {
    console.error(`backtest failed: ${e.message}`);
    process.exit(1);
  }
}
