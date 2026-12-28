// sources.mjs (Node 20 ESM, zero dependencies)
// Exports: VENUES, SOURCES_CONFIG, fetchAllSources(env, nowIso).
// result.raw (non-enumerable): raw[id] = [{d,t,v}] oldest first, closed/published, one source per series;
// raw.basis = {future, index, days}. Stale series keep raw (fetcher.mjs never scores them).
// history[id] of a licence-restricted series holds percentiles, not levels.
import { readFile } from 'node:fs/promises';
import { CONFIG, validateValue } from './engine.js';

// PLACEHOLDER: freeze the six largest-OI markets at M1 and verify these codes.
// Coinalyze codes: .A = Binance, .6 = Bybit, .3 = OKX.
export const VENUES = ['BTCUSDT_PERP.A', 'BTCUSD_PERP.A', 'BTCUSDT.6', 'BTCUSD.6', 'BTCUSDT_PERP.3', 'BTCUSD_PERP.3'];

const DAY = 864e5, HOUR = 36e5;
const iso = t => new Date(t).toISOString();
const ymd = t => iso(t).slice(0, 10);
const LIVE_SKEW = 15 * 6e4; // a live quote may be stamped just after the run started
const YAHOO_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const today = now => Math.floor(now / DAY) * DAY;
const num = x => (x === null || x === undefined || x === '' || x === '.') ? NaN : Number(x);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- sources ----------
const src = (name, page, restricted = false, gap = 250) => ({ name, page, restricted, gap });
const SRC = {
  cm: src('Coin Metrics Community', 'https://charts.coinmetrics.io/crypto-data/', false, 700),
  coinbase: src('Coinbase Exchange', 'https://www.coinbase.com/price/bitcoin', true),
  kraken: src('Kraken', 'https://www.kraken.com/prices/bitcoin', true, 1100),
  kfut: src('Kraken Futures', 'https://futures.kraken.com/trade/futures/PF_XBTUSD', true),
  hyper: src('Hyperliquid', 'https://app.hyperliquid.xyz/trade/BTC', true),
  mempool: src('mempool.space', 'https://mempool.space/graphs/mining/hashrate-difficulty', true),
  bchain: src('Blockchain.com', 'https://www.blockchain.com/explorer/charts', true, 1000),
  bgeo: src('BGeometrics', 'https://bitcoin-data.com', true),
  coingecko: src('CoinGecko', 'https://www.coingecko.com/en/global-charts', true, 700),
  paprika: src('CoinPaprika', 'https://coinpaprika.com/coin/btc-bitcoin/'),
  fng: src('alternative.me', 'https://alternative.me/crypto/fear-and-greed-index/'),
  coinalyze: src('Coinalyze', 'https://coinalyze.net/bitcoin/', true, 1600),
  okx: src('OKX', 'https://www.okx.com/trade-swap/btc-usdt-swap'),
  deribit: src('Deribit', 'https://www.deribit.com/statistics/BTC/volatility-index'),
  llama: src('DefiLlama', 'https://defillama.com/stablecoins'),
  fred: src('FRED', 'https://fred.stlouisfed.org', false, 600),
  treasury: src('US Treasury', 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates'),
  fiscal: src('FiscalData', 'https://fiscaldata.treasury.gov/datasets/daily-treasury-statement/'),
  nyfed: src('New York Fed', 'https://www.newyorkfed.org/markets/data-hub'),
  yahoo: src('Yahoo Finance', 'https://finance.yahoo.com', true, 1000),
  cboe: src('Cboe', 'https://www.cboe.com/tradable_products/vix/', true),
  frankfurter: src('Frankfurter', 'https://frankfurter.dev'),
  cmiss: src('Coin Metrics Community (issuance only, fees excluded)', 'https://charts.coinmetrics.io/crypto-data/'),
  binance: src('Binance', 'https://www.binance.com/en/trade/BTC_USDT'),
  pasted: src('Coinglass (read by hand)', 'https://www.coinglass.com/bitcoin-etf'),
};

// ---------- variables (section 3.2) ----------
const LAG = { bday: 'bday', fri: 'friday', mon: 'monday', day: 'day', obs: 'none' };
const PAGE = {
  dxy: { yahoo: 'DX-Y.NYB' }, vix: { yahoo: '%5EVIX', fred: 'VIXCLS' },
  vix3m: { yahoo: '%5EVIX3M', fred: 'VXVCLS' }, sp500: { yahoo: '%5EGSPC', fred: 'SP500' },
  nasdaq: { yahoo: '%5EIXIC', fred: 'NASDAQCOM' }, ndx: { yahoo: '%5ENDX', fred: 'NASDAQ100' },
  move: { yahoo: '%5EMOVE' }, eurusd: { yahoo: 'EURUSD=X' }, usdjpy: { yahoo: 'JPY=X' },
  gbpusd: { yahoo: 'GBPUSD=X' }, dtwexbgs: { fred: 'DTWEXBGS' },
};
const FRED_ID = {
  walcl: 'WALCL', wdtgal: 'WDTGAL', rrp: 'RRPONTSYD', effr: 'EFFR', dgs3mo: 'DGS3MO', dgs2: 'DGS2',
  dgs5: 'DGS5', dgs10: 'DGS10', dgs30: 'DGS30', dfii10: 'DFII10', t10y2y: 'T10Y2Y', t10y3m: 'T10Y3M',
  t10yie: 'T10YIE', threefytp10: 'THREEFYTP10', hy_oas: 'BAMLH0A0HYM2', ig_oas: 'BAMLC0A0CM',
};

const pageUrl = (key, id) => {
  if (id === 'fred') return `https://fred.stlouisfed.org/series/${PAGE[key]?.fred ?? FRED_ID[key]}`;
  if (id === 'yahoo') return `https://finance.yahoo.com/quote/${PAGE[key].yahoo}`;
  return SRC[id].page;
};
const RESTRICTED_KEYS = new Set(['hy_oas', 'ig_oas', 'sp500', 'nasdaq', 'ndx', 'vix', 'vix3m']);

// A-16: a second human page for rows with a single source. Reference only, never fetched.
const ref = (name, url) => ({ name, url });
const REF = {
  mvrv: [], fng: [ref('CoinMarketCap', 'https://coinmarketcap.com/charts/fear-and-greed-index/')],
  liquidations: [ref('Coinglass', 'https://www.coinglass.com/LiquidationData')],
  long_short: [ref('Coinglass', 'https://www.coinglass.com/LongShortRatio')],
  basis: [ref('Coinglass', 'https://www.coinglass.com/Basis')],
  dvol: [ref('TradingView', 'https://www.tradingview.com/symbols/DERIBIT-DVOL/')],
  skew: [ref('Laevitas', 'https://app.laevitas.ch/assets/options/btc/deribit')],
  stablecoins: [ref('CoinGecko', 'https://www.coingecko.com/en/categories/stablecoins')],
  etf_flows: [ref('Farside', 'https://farside.co.uk/btc/')],
  netflow: [ref('CryptoQuant', 'https://cryptoquant.com/asset/btc/chart/exchange-flows')],
  hy_oas: [ref('TradingView', 'https://www.tradingview.com/symbols/FRED-BAMLH0A0HYM2/')],
  ig_oas: [ref('TradingView', 'https://www.tradingview.com/symbols/FRED-BAMLC0A0CM/')],
  walcl: [ref('Federal Reserve H.4.1', 'https://www.federalreserve.gov/releases/h41/')],
  threefytp10: [ref('New York Fed', 'https://www.newyorkfed.org/research/data_indicators/term-premia-tabs')],
  dtwexbgs: [ref('Federal Reserve H.10', 'https://www.federalreserve.gov/releases/h10/summary/')],
  dxy: [ref('TradingView', 'https://www.tradingview.com/symbols/TVC-DXY/')],
  move: [ref('TradingView', 'https://www.tradingview.com/symbols/TVC-MOVE/')],
};
// A spec: [key, [primary, ...fallbacks], crossChecks, lag, unit, staleDays, [min, max]]
// Limits come from engine CONFIG when the engine knows the key; null = unbounded.
const def = ([key, chain, cross, lag, unit, staleDays = 5, range = [null, null]]) => {
  const e = CONFIG.series[key];
  const fin = x => Number.isFinite(x) ? x : null;
  return {
    key, unit, primary: chain[0], fallbacks: chain.slice(1), crossChecks: cross,
    // A-16: primary, fallbacks and cross-checks; single-source rows add a reference page.
    human_url: [...new Map([
      ...[...chain, ...cross].filter(id => id !== 'cmiss').map(id => ({ name: SRC[id].name, url: pageUrl(key, id) })),
      ...(REF[key] ?? []),
    ].map(l => [l.url, l])).values()],
    licenceRestricted: RESTRICTED_KEYS.has(key) || chain.some(id => SRC[id].restricted),
    staleHours: e ? e.stale / HOUR : staleDays * 24,
    validRange: e ? [fin(e.min), fin(e.max)] : range,
    lagRule: e?.lag ?? LAG[lag],
  };
};
const Y = [-1, 12], P = [0, null];
const A20_KEYS = new Set(['vix', 'vix3m', 'sp500', 'nasdaq', 'ndx', 'eurusd', 'usdjpy', 'gbpusd', 'btc_ohlcv']);

export const SOURCES_CONFIG = [
  ['btc_close', ['cm', 'coinbase', 'kraken'], [], 'day', 'USD'],
  ['btc', ['binance', 'coinbase', 'kraken'], [], 'obs', 'USD'],
  ['mvrv', ['cm'], ['bgeo'], 'day', 'ratio'],
  ['hashrate', ['cm', 'mempool', 'bchain'], [], 'day', 'TH/s'],
  ['revenue', ['cm', 'bchain', 'cmiss'], [], 'day', 'USD/day'],
  ['market', ['coingecko', 'paprika'], [], 'obs', 'USD', 1, P],
  ['fng', ['fng'], [], 'day', 'index'],
  ['funding', ['coinalyze', 'okx', 'kfut'], ['hyper', 'deribit'], 'obs', '%/8h'],
  ['oi', ['coinalyze', 'okx', 'kfut'], [], 'obs', 'USD'],
  ['liquidations', ['coinalyze'], [], 'obs', 'USD', 1, P],
  ['long_short', ['coinalyze'], [], 'obs', 'ratio', 1, P],
  ['basis', ['deribit'], [], 'obs', 'annualised fraction'],
  ['dvol', ['deribit'], [], 'obs', 'index', 1, P],
  ['skew', ['deribit'], [], 'obs', 'vol points', 1],
  ['stablecoins', ['llama'], [], 'day', 'USD'],
  ['etf_flows', ['pasted'], [], 'bday', 'USD'],
  ['netflow', ['pasted'], [], 'obs', 'BTC'],
  ['walcl', ['fred'], [], 'fri', 'USD millions', 10, P],
  ['wdtgal', ['fred', 'fiscal'], [], 'fri', 'USD millions', 10, P],
  ['rrp', ['fred', 'nyfed'], [], 'bday', 'USD billions', 10, P],
  ['effr', ['fred', 'nyfed'], [], 'bday', '%', 5, Y],
  ['dgs3mo', ['fred', 'treasury'], [], 'bday', '%', 5, Y],
  ['dgs2', ['fred', 'treasury'], [], 'bday', '%'],
  ['dgs5', ['fred', 'treasury'], [], 'bday', '%', 5, Y],
  ['dgs10', ['fred', 'treasury'], [], 'bday', '%', 5, Y],
  ['dgs30', ['fred', 'treasury'], [], 'bday', '%', 5, Y],
  ['dfii10', ['fred', 'treasury'], [], 'bday', '%'],
  ['t10y2y', ['fred', 'treasury'], [], 'bday', '%', 5, [-5, 12]],
  ['t10y3m', ['fred', 'treasury'], [], 'bday', '%', 5, [-5, 12]],
  ['t10yie', ['fred', 'treasury'], [], 'bday', '%', 5, [-3, 12]],
  ['threefytp10', ['fred'], [], 'bday', '%', 10, [-5, 12]],
  ['hy_oas', ['fred'], [], 'bday', '%'],
  ['ig_oas', ['fred'], [], 'bday', '%', 5, [0, 25]],
  ['dxy', ['yahoo'], [], 'day', 'index'],
  ['dtwexbgs', ['fred'], [], 'mon', 'index'],
  // A-20: Yahoo is the last fallback for these (HTTP 429 on GitHub runners).
  ['vix', ['fred', 'cboe', 'yahoo'], [], 'day', 'index'],
  ['vix3m', ['cboe', 'fred', 'yahoo'], [], 'day', 'index'],
  ['sp500', ['fred', 'yahoo'], [], 'day', 'index'],
  ['nasdaq', ['fred', 'yahoo'], [], 'day', 'index'],
  ['ndx', ['fred', 'yahoo'], [], 'day', 'index', 5, P],
  ['eurusd', ['frankfurter', 'yahoo'], [], 'day', 'rate'],
  ['usdjpy', ['frankfurter', 'yahoo'], [], 'day', 'rate'],
  ['gbpusd', ['frankfurter', 'yahoo'], [], 'day', 'rate'],
  ['move', ['yahoo'], [], 'day', 'index'],
  // A-20: daily candles for true-range ATR. 'obs': a candle is published when it closes.
  ['btc_ohlcv', ['coinbase', 'kraken'], [], 'obs', 'USD', 2, P],
].map(def);

// ---------- transport ----------
function makeHttp(quality) {
  const queue = {};
  const q = id => quality[SRC[id].name] ??= {
    last_success: null, errors_24h: 0, latency_ms: null, fallback_used: false, calls: 0, notes: [],
  };
  async function once(id, url, opt) {
    const stat = q(id);
    // Hard cap, retries included (section 3.3).
    if (id === 'coinalyze' && stat.calls >= 37) throw new Error('Coinalyze: 37-call run budget used');
    stat.calls++;
    const t0 = Date.now();
    const res = await fetch(url, {
      ...opt, signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': 'btc-terminal/3.2 (personal, non-commercial)', ...opt.headers },
    });
    stat.latency_ms = Date.now() - t0;
    return res;
  }
  async function run(id, url, { as = 'json', ...opt } = {}) {
    try {
      let res = await once(id, url, opt);
      if (res.status === 429) {
        const h = Number(res.headers.get('retry-after'));
        let wait = Math.min(Number.isFinite(h) && h > 0 ? h : 60, 90);
        if (id === 'coinalyze') wait = Math.max(wait, 60);
        await sleep(wait * 1000);
        res = await once(id, url, opt);
      }
      // Never put the URL in an error: it can contain a key (R-02).
      if (!res.ok) throw new Error(`${SRC[id].name}: HTTP ${res.status}`);
      const body = as === 'text' ? await res.text() : await res.json();
      q(id).last_success = iso(Date.now());
      return body;
    } catch (e) {
      q(id).errors_24h++; // this run only; merge with earlier runs when persisting
      const msg = e.message?.startsWith(SRC[id].name.split(' ')[0])
        ? e.message : `${SRC[id].name}: ${e.name === 'TimeoutError' ? 'timeout' : 'network or parse error'}`;
      if (!q(id).notes.includes(msg)) q(id).notes.push(msg);
      throw new Error(msg);
    }
  }
  // One request at a time per provider, with its pacing gap.
  const get = (id, url, opt) => {
    const p = (queue[id] ?? Promise.resolve()).then(() => run(id, url, opt));
    queue[id] = p.catch(() => {}).then(() => sleep(SRC[id].gap));
    return p;
  };
  return { get, stat: q };
}

// ---------- adapters: each returns [{d, t, v}], oldest first ----------
// bar: as_of is the close (R-06). obs: a dated observation.
const bar = (dayMs, v) => ({ d: ymd(dayMs), t: dayMs + DAY, v });
const obs = (date, v) => ({ d: date.slice(0, 10), t: Date.parse(date.slice(0, 10)), v });
const tidy = rows => {
  const m = new Map(rows.filter(r => Number.isFinite(r.v) && Number.isFinite(r.t)).map(r => [r.d, r]));
  const out = [...m.values()].sort((a, b) => a.t - b.t);
  if (!out.length) throw new Error('empty response');
  return out;
};

function makeAdapters({ get }, env, now) {
  const memo = new Map();
  const once = (k, f) => memo.get(k) ?? memo.set(k, f()).get(k);

  const cm = metric => once(`cm:${metric}`, async () => {
    let url = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc' +
      `&metrics=${metric}&frequency=1d&page_size=10000&start_time=2010-07-01&paging_from=start`;
    const rows = [];
    for (let page = 0; url && page < 10; page++) {
      const j = await get('cm', url);
      rows.push(...j.data.map(x => bar(Date.parse(x.time.slice(0, 10)), num(x[metric]))));
      url = j.next_page_url;
    }
    return tidy(rows);
  });
  const join = (lists, fn) => {
    const maps = lists.slice(1).map(l => new Map(l.map(r => [r.d, r.v])));
    return tidy(lists[0].filter(r => maps.every(m => m.has(r.d)))
      .map(r => ({ ...r, v: fn(r.v, ...maps.map(m => m.get(r.d))) })));
  };
  // FeeTotUSD is not in the Community tier (HTTP 403): fees = FeeTotNtv x PriceUSD.
  // One metric per query, so a refused metric never takes an allowed one with it.
  const cmRevenue = async () => {
    const iss = await cm('IssTotUSD');
    return join([iss, await cm('FeeTotNtv'), await cm('PriceUSD')], (i, f, p) => i + f * p);
  };

  const coinbase = () => once('coinbase', async () => {
    const rows = [];
    for (let k = 0; k < 7; k++) {
      const end = today(now) - k * 300 * DAY;
      const j = await get('coinbase', 'https://api.exchange.coinbase.com/products/BTC-USD/candles' +
        `?granularity=86400&start=${iso(end - 300 * DAY)}&end=${iso(end - DAY)}`);
      rows.push(...j.map(c => bar(c[0] * 1000, num(c[4]))));
    }
    return tidy(rows.filter(r => r.t <= today(now)));
  });
  const kraken = () => once('kraken', async () => {
    const j = await get('kraken', 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440');
    if (j.error?.length) throw new Error('Kraken: API error');
    const k = Object.keys(j.result).find(x => x !== 'last');
    return tidy(j.result[k].slice(0, -1).map(c => bar(c[0] * 1000, num(c[4]))));
  });

  // Same series by two routes: the keyed API, then the public CSV download.
  const fred = key => once(`fred:${key}`, async () => {
    const id = PAGE[key]?.fred ?? FRED_ID[key];
    const isBar = key in PAGE && key !== 'dtwexbgs';
    const row = (d, v) => isBar ? bar(Date.parse(d), num(v)) : obs(d, num(v));
    let first;
    try {
      if (!env.FRED_API_KEY) throw new Error('FRED: no API key');
      const j = await get('fred', 'https://api.stlouisfed.org/fred/series/observations' +
        `?series_id=${id}&api_key=${env.FRED_API_KEY}&file_type=json&observation_start=2010-01-01`);
      return tidy(j.observations.map(o => row(o.date, o.value)));
    } catch (e) { first = e; }
    try {
      const text = await get('fred',
        `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=2010-01-01`, { as: 'text' });
      return tidy(text.trim().split('\n').slice(1).map(l => l.split(','))
        .filter(c => /^\d{4}-\d{2}-\d{2}$/.test(c[0])).map(([d, v]) => row(d, v)));
    } catch { throw first; }
  });

  const yahoo = async key => {
    const j = await get('yahoo', 'https://query1.finance.yahoo.com/v8/finance/chart/' +
      `${PAGE[key].yahoo}?range=5y&interval=1d`, { headers: { 'User-Agent': YAHOO_UA, Accept: 'application/json' } });
    const r = j.chart.result[0], off = r.meta.gmtoffset ?? 0;
    const close = r.indicators.quote[0].close;
    const running = today(now + off * 1000);
    return tidy(r.timestamp.map((ts, i) => bar(today((ts + off) * 1000), num(close[i])))
      .filter(x => Date.parse(x.d) < running));
  };

  const cboe = async key => {
    const file = key === 'vix3m' ? 'VIX3M' : 'VIX';
    const text = await get('cboe',
      `https://cdn.cboe.com/api/global/us_indices/daily_prices/${file}_History.csv`, { as: 'text' });
    return tidy(text.trim().split('\n').slice(1).map(line => {
      const c = line.split(',');
      const [m, d, y] = c[0].split('/').map(Number);
      return bar(Date.UTC(y, m - 1, d), num(c[4]));
    }));
  };

  // 90-day chunks: long Frankfurter ranges can come back down-sampled.
  const frankfurter = async key => {
    const [from, to] = [key.slice(0, 3).toUpperCase(), key.slice(3).toUpperCase()];
    const rows = [];
    for (let k = 6; k >= 0; k--) {
      const end = now - k * 90 * DAY;
      const j = await get('frankfurter',
        `https://api.frankfurter.dev/v1/${ymd(end - 89 * DAY)}..${ymd(end)}?from=${from}&to=${to}`);
      rows.push(...Object.entries(j.rates).map(([d, x]) => bar(Date.parse(d), num(x[to]))));
    }
    return tidy(rows);
  };

  const chart = name => get('bchain',
    `https://api.blockchain.info/charts/${name}?timespan=all&format=json&sampled=false`);
  const bchain = async key => tidy((await chart(key === 'revenue' ? 'miners-revenue' : 'hash-rate'))
    .values.map(p => bar(today(p.x * 1000), num(p.y)))); // revenue already includes fees

  const mempool = async () => {
    const j = await get('mempool', 'https://mempool.space/api/v1/mining/hashrate/3y');
    return tidy(j.hashrates.map(h => bar(today(h.timestamp * 1000), num(h.avgHashrate) / 1e12)));
  };

  const xml = (kind, year) => once(`xml:${kind}:${year}`, () => get('treasury',
    'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml' +
    `?data=${kind}&field_tdr_date_value=${year}`, { as: 'text' }));
  const curve = async (kind, field) => {
    const y = new Date(now).getUTCFullYear(), rows = [];
    for (let year = y - 4; year <= y; year++) {
      const text = await xml(kind, year);
      for (const entry of text.split('<entry>').slice(1)) {
        const d = entry.match(/<d:NEW_DATE[^>]*>([^<]+)</)?.[1];
        const v = entry.match(new RegExp(`<d:${field}(?:\\s[^>]*)?>([^<]+)<`))?.[1];
        if (d) rows.push(obs(d, num(v)));
      }
    }
    return tidy(rows);
  };
  const NOM = 'daily_treasury_yield_curve', REAL = 'daily_treasury_real_yield_curve';
  const nom = f => curve(NOM, f);
  // Promise.all attaches a handler to both, so one failure leaves no unhandled rejection.
  const spread = async (a, b) => join(await Promise.all([a, b]), (x, z) => Math.round((x - z) * 1e4) / 1e4);
  const TSY = {
    dgs3mo: () => nom('BC_3MONTH'), dgs2: () => nom('BC_2YEAR'), dgs5: () => nom('BC_5YEAR'),
    dgs10: () => nom('BC_10YEAR'), dgs30: () => nom('BC_30YEAR'),
    dfii10: () => curve(REAL, 'TC_10YEAR'),
    t10y2y: () => spread(nom('BC_10YEAR'), nom('BC_2YEAR')),
    t10y3m: () => spread(nom('BC_10YEAR'), nom('BC_3MONTH')),
    t10yie: () => spread(nom('BC_10YEAR'), curve(REAL, 'TC_10YEAR')),
  };

  const fiscal = async () => {
    const filter = encodeURIComponent('account_type:eq:Treasury General Account (TGA) Closing Balance');
    const j = await get('fiscal', 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/' +
      `accounting/dts/operating_cash_balance?filter=${filter}&sort=-record_date&page%5Bsize%5D=2000`);
    // open_today_bal holds the closing balance on this row (section 3.2.1).
    return tidy(j.data.map(x => obs(x.record_date, num(x.open_today_bal)))
      .filter(r => new Date(r.t).getUTCDay() === 3));
  };

  const nyfed = async key => {
    const range = `startDate=${ymd(now - 1500 * DAY)}&endDate=${ymd(now)}`;
    const base = 'https://markets.newyorkfed.org/api';
    if (key === 'effr') {
      const j = await get('nyfed', `${base}/rates/unsecured/effr/search.json?${range}`);
      return tidy(j.refRates.map(x => obs(x.effectiveDate, num(x.percentRate))));
    }
    const j = await get('nyfed', `${base}/rp/reverserepo/propositions/search.json?${range}`);
    const total = new Map(); // dollars assumed; confirm the unit (M1)
    for (const op of j.repo.operations)
      total.set(op.operationDate, (total.get(op.operationDate) ?? 0) + num(op.totalAmtAccepted) / 1e9);
    return tidy([...total].map(([d, v]) => obs(d, v)));
  };

  const llama = async () => {
    const j = await get('llama', 'https://stablecoins.llama.fi/stablecoincharts/all');
    return tidy(j.map(x => bar(today(x.date * 1000), num(x.totalCirculatingUSD?.peggedUSD)))
      .filter(r => r.t <= today(now)));
  };
  const fng = async () => {
    const j = await get('fng', 'https://api.alternative.me/fng/?limit=400');
    return tidy(j.data.map(x => bar(today(x.timestamp * 1000), num(x.value))));
  };

  // CHAINS[key][sourceId]() -> rows. Order comes from SOURCES_CONFIG only.
  const CHAINS = {
    btc_close: { cm: () => cm('PriceUSD'), coinbase, kraken },
    mvrv: { cm: () => cm('CapMVRVCur') },
    hashrate: { cm: () => cm('HashRate'), mempool, bchain: () => bchain('hashrate') },
    revenue: { cm: cmRevenue, bchain: () => bchain('revenue'), cmiss: () => cm('IssTotUSD') },
    stablecoins: { llama },
    fng: { fng },
    wdtgal: { fiscal },
    rrp: { nyfed: () => nyfed('rrp') },
    effr: { nyfed: () => nyfed('effr') },
  };
  for (const key of Object.keys(FRED_ID)) (CHAINS[key] ??= {}).fred = () => fred(key);
  for (const key of Object.keys(TSY)) CHAINS[key].treasury = TSY[key];
  for (const [key, page] of Object.entries(PAGE)) {
    const c = CHAINS[key] ??= {};
    if (page.yahoo) c.yahoo = () => yahoo(key);
    if (page.fred) c.fred = () => fred(key);
  }
  for (const key of ['vix', 'vix3m']) CHAINS[key].cboe = () => cboe(key);
  for (const key of ['eurusd', 'usdjpy', 'gbpusd']) CHAINS[key].frankfurter = () => frankfurter(key);

  // A-20: closed daily candles {d, t, v = close, o, h, l, c}; today's running candle is dropped.
  const candle = (sec, o, h, l, c) => ({ ...bar(sec * 1000, num(c)), o: num(o), h: num(h), l: num(l), c: num(c) });
  const closedCandles = rows => tidy(rows.filter(r => r.t <= today(now) && [r.o, r.h, r.l].every(Number.isFinite)));
  CHAINS.btc_ohlcv = {
    coinbase: async () => {
      const rows = [];
      for (let k = 0; k < 3 && rows.length < 60; k++) {
        const end = today(now) - k * 300 * DAY;
        const j = await get('coinbase', 'https://api.exchange.coinbase.com/products/BTC-USD/candles' +
          `?granularity=86400&start=${iso(end - 300 * DAY)}&end=${iso(end - DAY)}`);
        if (!j.length) break;
        // Coinbase order: [time, low, high, open, close, volume]
        rows.push(...j.map(c => candle(c[0], c[3], c[2], c[1], c[4])));
      }
      return closedCandles(rows);
    },
    kraken: async () => {
      const j = await get('kraken', 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440');
      if (j.error?.length) throw new Error('Kraken: API error');
      const k = Object.keys(j.result).find(x => x !== 'last');
      // Kraken order: [time, open, high, low, close, ...]
      return closedCandles(j.result[k].map(c => candle(c[0], c[1], c[2], c[3], c[4])));
    },
  };

  return { CHAINS, kraken, cm };
}
// ---------- derivatives, market, resolve ----------
const WITHHELD = 'withheld (licence)';
const M1_PERMITS = new Set(); // add source ids once M1 permits raw display, e.g. 'coingecko'
// Minimum rows for a FALLBACK to be accepted (R-05).
const MIN = { btc_close: 1420, revenue: 365, hashrate: 90, funding: 90, sp500: 200, nasdaq: 200,
  walcl: 169, wdtgal: 169, rrp: 169, dgs2: 21, dfii10: 21 };
// Publication lag stays in engine.js (R-03): probe it through a series with the same lag.
const PROXY = { none: ['funding', 0], day: ['hashrate', 1], bday: ['dgs2', 1],
  friday: ['netliq', 5e6], monday: ['dtwexbgs', 1] };
const HISTORY_KEYS = ['btc_close', 'mvrv', 'hashrate', 'revenue', 'walcl', 'wdtgal', 'rrp', 'stablecoins',
  'dgs2', 'dfii10', 'dxy', 'hy_oas', 'vix', 'vix3m', 'sp500', 'nasdaq', 'funding', 'oi', 'basis', 'fng'];

const point = (t, v, extra) => ({ d: ymd(t), t, v, extra });
const ms = x => x > 1e12 ? x : x * 1000;
const daily = points => [...new Map(points.map(p => [p.d, p])).values()];
const sum = a => a.reduce((x, y) => x + y, 0);
const must = (v, what) => { if (!Number.isFinite(v)) throw new Error(`${what}: no value`); return v; };

function extraAdapters(get, env, now, base) {
  const { CHAINS } = base;
  const add = (key, id, fn) => { (CHAINS[key] ??= {})[id] = fn; };
  let fundingFile, cz;

  // Coinalyze: 6 venues x 6 endpoints + market list = 37 quota units, 7 HTTP requests.
  const coinalyze = () => cz ??= (async () => {
    if (!env.COINALYZE_API_KEY) throw new Error('Coinalyze: no API key');
    const call = (path, params = {}) => get('coinalyze',
      `https://api.coinalyze.net/v1/${path}?${new URLSearchParams(params)}`,
      { headers: { api_key: env.COINALYZE_API_KEY } });
    const markets = await call('future-markets').catch(() => []);
    const listed = new Set(markets.map(m => m.symbol));
    const venues = VENUES.filter(s => listed.has(s));
    const symbols = (venues.length ? venues : VENUES).join(',');
    const sec = Math.floor(now / 1000);
    // 8 days of hourly history, so open interest has a 7-day change.
    const hist = { symbols, interval: '1hour', from: sec - 8 * 24 * 3600, to: sec };
    const [fr, pred, oi, oih, liq, ls] = (await Promise.allSettled([
      call('funding-rate', { symbols }),
      call('predicted-funding-rate', { symbols }),
      call('open-interest', { symbols, convert_to_usd: true }),
      call('open-interest-history', { ...hist, convert_to_usd: true }),
      call('liquidation-history', { ...hist, from: sec - 24 * 3600, convert_to_usd: true }),
      call('long-short-ratio-history', { ...hist, from: sec - 48 * 3600 }),
    ])).map(r => r.status === 'fulfilled' ? r.value : []);
    return { fr, pred, oi, oih, liq, ls };
  })();

  // Venues that have both funding and OI, so both use one set.
  const both = ({ fr, oi }) => {
    const o = new Map(oi.map(x => [x.symbol, x]));
    const set = fr.filter(f => o.get(f.symbol)?.value > 0 && Number.isFinite(f.value))
      .map(f => ({ s: f.symbol, f: f.value, oi: o.get(f.symbol).value,
        t: Math.min(ms(f.update), ms(o.get(f.symbol).update)) }));
    if (!set.length) throw new Error('Coinalyze: no venue with funding and open interest');
    return set;
  };
  const weighted = (rows, set) => {
    const w = new Map(set.map(x => [x.s, x.oi]));
    const use = rows.filter(r => w.has(r.symbol) && Number.isFinite(r.value));
    return use.length ? sum(use.map(r => r.value * w.get(r.symbol))) / sum(use.map(r => w.get(r.symbol))) : null;
  };

  add('funding', 'coinalyze', async () => {
    const d = await coinalyze(), set = both(d);
    // Backfilled OI-weighted daily history [{d, v}], %/8h. Without 90 days the signal is unread.
    fundingFile ??= readFile('data/funding_daily.json', 'utf8').then(JSON.parse).catch(() => []);
    const past = (await fundingFile).filter(r => r.d < ymd(now)).map(r => ({ d: r.d, t: Date.parse(r.d), v: r.v }));
    const v = sum(set.map(x => x.f * x.oi)) / sum(set.map(x => x.oi));
    return [...past, point(Math.min(...set.map(x => x.t)), v,
      { predicted: weighted(d.pred, set), venues: set.map(x => ({ venue: x.s, rate: x.f })) })];
  });
  add('oi', 'coinalyze', async () => {
    const d = await coinalyze(), set = both(d), want = new Set(set.map(x => x.s));
    const slots = new Map();
    for (const h of d.oih) if (want.has(h.symbol)) for (const p of h.history) {
      const t = (p.t + 3600) * 1000;
      if (t < now) slots.set(t, [...(slots.get(t) ?? []), p.c]);
    }
    const rows = [...slots].filter(([, a]) => a.length === want.size) // same venues at every point
      .sort((a, b) => a[0] - b[0]).map(([t, a]) => point(t, sum(a)));
    return [...rows, point(Math.min(...set.map(x => x.t)), sum(set.map(x => x.oi)))];
  });
  add('liquidations', 'coinalyze', async () => {
    const all = (await coinalyze()).liq.flatMap(x => x.history);
    if (!all.length) throw new Error('Coinalyze: no liquidation data');
    const long = sum(all.map(p => p.l)), short = sum(all.map(p => p.s));
    return [point(now, long + short, { long, short })];
  });
  add('long_short', 'coinalyze', async () => {
    const last = (await coinalyze()).ls.map(x => x.history.at(-1)).filter(Boolean);
    if (!last.length) throw new Error('Coinalyze: no long/short data');
    return [point(now, sum(last.map(p => p.r)) / last.length)];
  });

  // OKX (fraction per 8 h -> percent)
  const OKX = 'https://www.okx.com/api/v5/public';
  add('funding', 'okx', async () => {
    const rows = [];
    let after = '';
    for (let k = 0; k < 3; k++) {
      const j = await get('okx', `${OKX}/funding-rate-history?instId=BTC-USDT-SWAP&limit=100${after}`);
      if (!j.data?.length) break;
      rows.push(...j.data.map(x => point(Number(x.fundingTime), num(x.fundingRate) * 100)));
      after = `&after=${j.data.at(-1).fundingTime}`;
    }
    return daily(tidyPoints(rows));
  });
  add('oi', 'okx', async () => {
    const x = (await get('okx', `${OKX}/open-interest?instType=SWAP&instId=BTC-USDT-SWAP`)).data[0];
    const live = point(Number(x.ts), must(num(x.oiUsd), 'OKX'));
    // Same instrument: daily then hourly history, so 24 h and 7 d changes can be computed.
    const past = [];
    for (const period of ['1D', '1H']) {
      try {
        const j = await get('okx', 'https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history' +
          `?instId=BTC-USDT-SWAP&period=${period}&limit=100`);
        past.push(...j.data.map(r => point(Number(r[0]) + (period === '1D' ? DAY : HOUR), num(r[3])))
          .filter(p => p.t < live.t));
      } catch { /* history is optional; the live value stands */ }
    }
    return tidyPoints([...past, live]);
  });

  // Kraken Futures: hourly relative rate, timestamp = period start; sum 8 hours.
  const KF = 'https://futures.kraken.com/derivatives/api/v3';
  add('funding', 'kfut', async () => {
    const j = await get('kfut', `${KF}/historical-funding-rates?symbol=PF_XBTUSD`);
    const r = j.rates.slice(-24 * 120);
    return daily(r.slice(7).map((x, i) => point(Date.parse(x.timestamp) + HOUR,
      sum(r.slice(i, i + 8).map(y => y.relativeFundingRate)) * 100)));
  });
  add('oi', 'kfut', async () => {
    const x = (await get('kfut', `${KF}/tickers`)).tickers.find(t => t.symbol === 'PF_XBTUSD');
    return [point(now, must(x?.openInterest * x?.markPrice, 'Kraken Futures'))];
  });

  // Intraday price, closed 15-minute bars
  add('btc', 'binance', async () => {
    const j = await get('binance', 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=15m&limit=200');
    return tidyPoints(j.map(k => point(k[6] + 1, num(k[4]))).filter(p => p.t <= now));
  });
  add('btc', 'coinbase', async () => {
    const j = await get('coinbase', 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=900');
    return tidyPoints(j.map(c => point((c[0] + 900) * 1000, num(c[4]))).filter(p => p.t <= now));
  });
  add('btc', 'kraken', async () => {
    const j = await get('kraken', 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=15');
    const k = Object.keys(j.result).find(x => x !== 'last');
    return tidyPoints(j.result[k].map(c => point((c[0] + 900) * 1000, num(c[4]))).filter(p => p.t <= now));
  });

  // Deribit
  const DB = 'https://www.deribit.com/api/v2/public';
  add('basis', 'deribit', async () => {
    const list = (await get('deribit', `${DB}/get_instruments?currency=BTC&kind=future&expired=false`)).result;
    // Dated BTC-DDMMMYY futures expiring in Mar, Jun, Sep or Dec, at least 30 days out.
    const q = list.filter(i => /^BTC-\d{1,2}[A-Z]{3}\d{2}$/.test(i.instrument_name) &&
      [2, 5, 8, 11].includes(new Date(i.expiration_timestamp).getUTCMonth()) &&
      i.expiration_timestamp - now >= 30 * DAY)
      .sort((a, b) => a.expiration_timestamp - b.expiration_timestamp)[0];
    if (!q) throw new Error('Deribit: no quarterly with 30+ days');
    const x = (await get('deribit', `${DB}/ticker?instrument_name=${q.instrument_name}`)).result;
    const days = (q.expiration_timestamp - now) / DAY;
    const input = { future: num(x.mark_price), index: num(x.index_price), days };
    if (!(input.future > 0 && input.index > 0)) throw new Error('Deribit: missing mark or index price');
    return [point(x.timestamp, (input.future / input.index - 1) * 365 / days, input)];
  });
  add('dvol', 'deribit', async () => {
    const j = await get('deribit', `${DB}/get_volatility_index_data?currency=BTC&resolution=3600` +
      `&start_timestamp=${now - DAY}&end_timestamp=${now}`);
    const c = j.result.data.at(-1);
    return [point(Math.min(c[0] + HOUR, now), c[4])];
  });
  add('skew', 'deribit', async () => { throw new Error('skew: not built yet'); });

  // Market data: CoinGecko (2 calls), then CoinPaprika
  add('market', 'coingecko', async () => {
    if (!env.COINGECKO_API_KEY) throw new Error('CoinGecko: no API key');
    const opt = { headers: { 'x-cg-demo-api-key': env.COINGECKO_API_KEY } };
    const api = 'https://api.coingecko.com/api/v3';
    const top = await get('coingecko', `${api}/coins/markets?vs_currency=usd&order=market_cap_desc` +
      '&per_page=10&price_change_percentage=24h,7d', opt);
    const g = (await get('coingecko', `${api}/global`, opt)).data;
    const open = M1_PERMITS.has('coingecko'), show = v => open ? v : WITHHELD;
    return [point(now, must(g.total_market_cap?.usd, 'CoinGecko'), {
      derivedOnly: !open,
      btc_dominance: show(g.market_cap_percentage?.btc),
      top10: top.map(c => ({
        symbol: c.symbol, market_cap: show(c.market_cap), volume_24h: show(c.total_volume),
        volume_to_market_cap: c.total_volume / c.market_cap,
        change_24h_pct: c.price_change_percentage_24h_in_currency,
        change_7d_pct: c.price_change_percentage_7d_in_currency,
      })),
    })];
  });
  add('market', 'paprika', async () => {
    const api = 'https://api.coinpaprika.com/v1';
    const g = await get('paprika', `${api}/global`);
    const b = (await get('paprika', `${api}/tickers/btc-bitcoin`)).quotes.USD;
    return [point(now, must(g.market_cap_usd, 'CoinPaprika'), {
      btc_dominance: g.bitcoin_dominance_percentage, total_volume_24h: g.volume_24h_usd,
      btc_market_cap: b.market_cap, btc_volume_24h: b.volume_24h,
    })];
  });
}
function tidyPoints(rows) {
  const out = rows.filter(r => Number.isFinite(r.v) && Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
  if (!out.length) throw new Error('empty response');
  return out;
}

// ---------- resolve ----------
function published(lag, t, now) {
  const [id, v] = PROXY[lag];
  return t <= now && !validateValue(id, v, iso(t), iso(now)).reason?.includes('not yet');
}
function problemWith(spec, row, now) {
  if (CONFIG.series[spec.key]) return validateValue(spec.key, row.v, iso(row.t), iso(now)).reason;
  const [lo, hi] = spec.validRange;
  if (!Number.isFinite(row.v) || (lo !== null && row.v < lo) || (hi !== null && row.v > hi))
    return `${spec.key}: ${row.v} out of range`;
  return now - row.t > spec.staleHours * HOUR ? `${spec.key}: stale, last as of ${iso(row.t)}` : null;
}
async function resolve(spec, CHAINS, now) {
  const errors = [];
  let stale, short;
  for (const [i, id] of [spec.primary, ...spec.fallbacks].entries()) {
    try {
      const fn = CHAINS[spec.key]?.[id];
      if (!fn) throw new Error(id === 'pasted' ? 'pasted on the phone only' : `${SRC[id].name}: no adapter`);
      const rows = (await fn())
        .map(r => r.t > now && r.t - now <= LIVE_SKEW ? { ...r, t: now } : r)
        .filter(r => published(spec.lagRule, r.t, now));
      const last = rows.at(-1);
      if (!last) throw new Error(`${SRC[id].name}: nothing published yet`);
      const problem = problemWith(spec, last, now);
      if (problem) {
        if (problem.includes('stale')) stale ??= { id, rows, last };
        throw new Error(problem);
      }
      if (i && rows.length < (MIN[spec.key] ?? 1)) {
        short ??= { id, rows, last };
        throw new Error(`${SRC[id].name}: history shorter than window`);
      }
      return { id, rows, last, status: i ? 'fallback' : 'ok', errors };
    } catch (e) { errors.push(String(e.message)); }
  }
  // A current but short history beats none: each signal checks its own minimum length.
  if (short) return { ...short, status: 'fallback', errors };
  return { ...stale, status: stale ? 'stale' : 'unread', errors };
}

// Holiday Wednesdays: carry the last value (at most 6 days back) onto the WALCL date.
function alignWeekly(raw) {
  for (const id of ['wdtgal', 'rrp']) {
    if (!raw.walcl || !raw[id]) continue;
    const have = new Set(raw[id].map(r => r.d)), add = [];
    let k = 0;
    for (const w of raw.walcl) {
      const t = Date.parse(w.d);
      while (k < raw[id].length && Date.parse(raw[id][k].d) < t) k++;
      const prev = raw[id][k - 1];
      if (!have.has(w.d) && prev && t - Date.parse(prev.d) <= 6 * DAY) add.push({ d: w.d, t, v: prev.v });
    }
    if (add.length) raw[id] = [...raw[id], ...add].sort((a, b) => Date.parse(a.d) - Date.parse(b.d));
  }
}

// Open interest percentage changes from the hourly or daily points of one source.
function oiChanges(rows) {
  const last = rows.at(-1);
  const at = (back, tolerance) => {
    let best, gap = tolerance;
    for (const r of rows) {
      const g = Math.abs(r.t - (last.t - back));
      if (g <= gap) { best = r; gap = g; }
    }
    return best?.v > 0 ? (last.v / best.v - 1) * 100 : null;
  };
  return { change_24h_pct: at(DAY, HOUR), change_7d_pct: at(7 * DAY, 12 * HOUR) };
}

// ---------- derived values ----------
const rank = (v, a) => 100 * (a.filter(x => x < v).length + a.filter(x => x === v).length / 2) / a.length;
function derive(rows, unit) {
  const a = rows.slice(-252).map(r => r.v), v = a.at(-1);
  if (a.length < 21) return {};
  const mean = sum(a) / a.length, sd = Math.sqrt(sum(a.map(x => (x - mean) ** 2)) / a.length);
  const then = a.at(-21);
  return {
    change: unit.startsWith('%') ? v - then : then ? v / then - 1 : null,
    percentile: rank(v, a), zscore: sd ? (v - mean) / sd : 0,
    flag: v > then ? 'up' : v < then ? 'down' : 'flat',
  };
}
function historyOf(rows, restricted, now) {
  const days = daily(rows), from = now - 400 * DAY;
  return days.flatMap((r, i) => Date.parse(r.d) < from ? [] : [{
    d: r.d,
    // restricted: v is the trailing 252-observation percentile, not the level
    v: restricted ? rank(r.v, days.slice(Math.max(0, i - 251), i + 1).map(x => x.v)) : r.v,
  }]);
}

// ---------- cross-checks (differences only, never levels) ----------
async function crossCheck(base, get, series, raw, now) {
  const log = [];
  const compare = async (key, id, mine, theirs, limit) => {
    try {
      const other = await theirs(), diff = other / mine - 1;
      if (!Number.isFinite(diff)) return;
      log.push({ at: iso(now), series: key, source: SRC[id].name, diff_pct: diff * 100, ok: Math.abs(diff) <= limit });
    } catch (e) { log.push({ at: iso(now), series: key, source: SRC[id].name, ok: null, reason: e.message }); }
  };
  const close = raw.btc_close?.at(-1);
  if (close && series.btc_close?.source !== SRC.kraken.name) await compare('btc_close', 'kraken', close.v,
    async () => (await base.kraken()).find(r => r.d === close.d)?.v, 0.01);
  // BGeometrics: once a day, in the 01:00-01:14 UTC run.
  const d = new Date(now);
  if (raw.mvrv && d.getUTCHours() === 1 && d.getUTCMinutes() < 15) {
    await compare('mvrv', 'bgeo', raw.mvrv.at(-1).v,
      async () => num((await get('bgeo', 'https://bitcoin-data.com/v1/mvrv/last')).mvrv), 0.05);
  }
  // Funding: absolute difference in percentage points per 8 h.
  const f = raw.funding?.at(-1)?.v;
  if (Number.isFinite(f)) {
    const checks = {
      hyper: async () => {
        const rows = await get('hyper', 'https://api.hyperliquid.xyz/info', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'fundingHistory', coin: 'BTC', startTime: now - 9 * HOUR }),
        });
        return sum(rows.slice(-8).map(r => num(r.fundingRate))) * 100;
      },
      deribit: async () => (await get('deribit', 'https://www.deribit.com/api/v2/public/get_funding_rate_value' +
        `?instrument_name=BTC-PERPETUAL&start_timestamp=${now - 8 * HOUR}&end_timestamp=${now}`)).result * 100,
    };
    for (const [id, fn] of Object.entries(checks)) {
      try {
        const diff = await fn() - f;
        log.push({ at: iso(now), series: 'funding', source: SRC[id].name, diff_pp: diff, ok: Math.abs(diff) <= 0.02 });
      } catch (e) { log.push({ at: iso(now), series: 'funding', source: SRC[id].name, ok: null, reason: e.message }); }
    }
  }
  return log;
}

// ---------- main ----------
export async function fetchAllSources(env, nowIso) {
  const now = Date.parse(nowIso);
  const quality = {}, series = {}, history = {}, raw = {};
  const screensRaw = { crypto: {}, bonds: {}, fx: {}, stocks: {} };
  // Non-enumerable: screens.mjs can read these, but they are never serialised (3.5).
  const hidden = (key, value) => Object.defineProperty(screensRaw.crypto, key, { value });
  let crosscheck_log = [];
  try {
    const http = makeHttp(quality);
    // After a persistent 429, stop calling that provider so the run can finish.
    const chain = {}, tripped = new Set();
    const get = (id, url, opt) => {
      const p = (chain[id] ?? Promise.resolve()).then(async () => {
        if (tripped.has(id)) throw new Error(`${SRC[id].name}: skipped after HTTP 429`);
        try { return await http.get(id, url, opt); }
        catch (e) { if (e.message.includes('HTTP 429')) tripped.add(id); throw e; }
      });
      chain[id] = p.catch(() => {});
      return p;
    };
    const base = makeAdapters({ get }, env, now);
    extraAdapters(get, env, now, base);

    const used = {}; // primary provider -> fallback that replaced it
    await Promise.all(SOURCES_CONFIG.map(async spec => {
      const { key, unit, human_url } = spec;
      try {
        const r = await resolve(spec, base.CHAINS, now);
        const restricted = !!r.id && !M1_PERMITS.has(r.id) && (SRC[r.id].restricted || RESTRICTED_KEYS.has(key));
        let reason = r.errors.join('; ') || undefined;
        if (restricted || spec.licenceRestricted)
          reason = reason?.replace(/-?[\d.]+(e[+-]?\d+)? out of range/g, 'value out of range');
        series[key] = {
          value: r.last ? (restricted ? WITHHELD : r.last.v) : null,
          unit, source: r.id ? SRC[r.id].name : null,
          as_of: r.last ? iso(r.last.t) : null, fetched_at: new Date().toISOString(),
          status: r.status, ...(reason && { reason }), human_url,
          ...(restricted && { derivedOnly: true }), ...(r.rows && derive(daily(r.rows), unit)),
        };
        // A-20: record which source served each swapped or new series.
        if (r.id && A20_KEYS.has(key)) (http.stat(r.id).used_for ??= []).push(key);
        if (r.status === 'fallback') {
          const provider = r.id === 'cmiss' ? 'cm' : r.id;
          http.stat(provider).fallback_used = true;
          used[spec.primary] = SRC[r.id].name;
        }
        if (!r.rows) return;
        const predicted = r.last.extra?.predicted;
        if (key === 'funding' && Number.isFinite(predicted))
          series[key].predicted = restricted ? WITHHELD : predicted;
        if (key === 'market') screensRaw.crypto.market = { source: SRC[r.id].name, ...r.last.extra };
        if (key === 'oi') Object.assign(series[key], oiChanges(r.rows));
        if (key === 'basis') series[key].days = Math.floor(r.last.extra.days);
        if (HISTORY_KEYS.includes(key)) history[key] = historyOf(r.rows, restricted, now);
        // Raw stays attached even when stale: it is shown and matures returns, never scored.
        if (key === 'basis') raw.basis = r.last.extra;
        else if (key === 'btc_ohlcv') raw[key] = r.rows.map(({ d, o, h, l, c }) => ({ d, o, h, l, c }));
        else raw[key] = r.rows.map(({ d, t, v }) => ({ d, t, v }));
        if (r.status === 'stale') return;
        if (key === 'funding' && r.last.extra?.venues) hidden('venues', r.last.extra.venues);
        if (key === 'liquidations') hidden('liquidationSplit', r.last.extra);
      } catch (e) {
        series[key] = { value: null, unit, source: null, as_of: null, fetched_at: new Date().toISOString(),
          status: 'unread', reason: `${key}: internal error (${e.name})`, human_url };
      }
    }));

    alignWeekly(raw);
    // "none" or the fallback's name: the Data quality panel never needs to say "unread".
    for (const id of Object.keys(SRC)) {
      const q = quality[SRC[id].name];
      if (q) q.fallback = used[id] ?? 'none';
    }

    const groups = {
      crypto: ['funding', 'oi', 'liquidations', 'long_short', 'stablecoins', 'basis', 'dvol', 'skew'],
      bonds: ['dgs3mo', 'dgs2', 'dgs5', 'dgs10', 'dgs30', 'dfii10', 't10y2y', 't10y3m', 't10yie',
        'threefytp10', 'hy_oas', 'ig_oas', 'effr', 'move'],
      fx: ['dxy', 'dtwexbgs', 'eurusd', 'usdjpy', 'gbpusd'],
      stocks: ['sp500', 'nasdaq', 'ndx', 'vix', 'vix3m'],
    };
    for (const [screen, keys] of Object.entries(groups))
      for (const k of keys) screensRaw[screen][k] = series[k];

    crosscheck_log = await crossCheck(base, get, series, raw, now);
  } catch (e) {
    (quality.fetcher ??= { errors_24h: 1, notes: [] }).notes.push(`sources: ${e.name}`);
  }
  const result = { series, history, screensRaw, quality, crosscheck_log };
  return Object.defineProperty(result, 'raw', { value: raw }); // never serialised
}
