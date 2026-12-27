// screens.mjs: Node 20 ESM, zero dependencies (spec v3.2 §3.5, §6-§10; A-10, A-15 to A-18)
//
// Inputs: data.series (metadata, derivedOnly flag), data.history, data.raw (levels, never serialised),
// data.screensRaw.crypto (market table; venues and liquidationSplit are non-enumerable).
// Licence hiding (3.5) follows series[id].derivedOnly only, never a source-name list.
import { CONFIG, scoreSignal } from './engine.js';

const DAY = 864e5, WITHHELD = 'withheld (licence)';
const fin = x => typeof x === 'number' && Number.isFinite(x);
const num = x => (x === null || x === undefined || x === '' || typeof x === 'boolean') ? NaN : Number(x);
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const pct = (a, b) => fin(a) && fin(b) && b !== 0 ? (a / b - 1) * 100 : null;
const tail = (p, n) => p.slice(-n).map(x => x.v);
const sma = (p, n, end = p.length) => end >= n ? mean(p.slice(end - n, end).map(x => x.v)) : null;
const rank = (vals, x) => vals.length ? 100 * vals.filter(v => v <= x).length / vals.length : null;
const chg = (p, n, fn) => p.length > n ? fn(p.at(-1).v, p.at(-1 - n).v) : null;
const bp = (a, b) => (a - b) * 100;

// ---------- US calendar ----------
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
const nth = (y, m, wd, n) => utc(y, m, 1 + (wd - utc(y, m, 1).getUTCDay() + 7) % 7 + 7 * (n - 1));
const observed = d => new Date(+d + (d.getUTCDay() === 6 ? -DAY : d.getUTCDay() === 0 ? DAY : 0));
function goodFriday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return new Date(+utc(y, Math.floor(n / 31) - 1, n % 31 + 1) - 2 * DAY);
}
function holidays(y) {
  const ny = utc(y, 0, 1);
  return new Set([
    ny.getUTCDay() === 6 ? null : observed(ny), nth(y, 0, 1, 3), nth(y, 1, 1, 3), goodFriday(y),
    new Date(+nth(y, 5, 1, 1) - 7 * DAY), observed(utc(y, 5, 19)), observed(utc(y, 6, 4)),
    nth(y, 8, 1, 1), nth(y, 10, 4, 4), observed(utc(y, 11, 25))
  ].filter(Boolean).map(d => iso(+d)));
}
const tradingDay = d => {
  const t = new Date(d + 'T00:00:00Z'), w = t.getUTCDay();
  return w !== 0 && w !== 6 && !holidays(t.getUTCFullYear()).has(d);
};
const nextBiz = d => { let t = Date.parse(d); do t += DAY; while (!tradingDay(iso(t))); return iso(t); };

// ---------- series parsing ----------
function point(r, key) {
  let when = key, v = r, close = false;
  if (Array.isArray(r)) {
    if (r.length !== 2) return null; // candle arrays are ambiguous
    [when, v] = r;
  } else if (r && typeof r === 'object') {
    close = r.as_of != null;
    when = r.as_of ?? r.date ?? r.d ?? r.time ?? r.t ?? r.timestamp ?? key;
    v = r.value ?? r.v ?? r.close ?? r.c ?? r.PriceUSD ?? r.CapMVRVCur ?? r.HashRate;
  }
  v = num(v);
  if (when == null || !fin(v)) return null;
  const s = String(when);
  const ms = /^\d{9,13}$/.test(s) ? Number(s) * (Number(s) < 1e12 ? 1000 : 1) : Date.parse(s);
  if (!fin(ms) || Math.abs(ms) > 8e14) return null;
  const stamped = s.includes('T');
  const d = iso(close && stamped && ms % DAY === 0 ? ms - 1 : ms);
  return { d, v, t: close && stamped ? ms : Date.parse(d) + DAY };
}
function toPoints(x) {
  if (!x || typeof x !== 'object') return [];
  if (!Array.isArray(x)) {
    const inner = x.points ?? x.history ?? x.values ?? x.observations ?? x.rows ?? x.data;
    if (inner) return toPoints(inner);
    if (x.value !== undefined) { const p = point(x); return p ? [p] : []; }
  }
  const rows = Array.isArray(x) ? x.map(r => point(r)) : Object.entries(x).map(([k, r]) => point(r, k));
  return [...new Map(rows.filter(Boolean).map(p => [p.d, p])).values()].sort((a, b) => a.d < b.d ? -1 : 1);
}

// ---------- links (A-16) ----------
const L = (text, url) => ({ text, url });
const fred = id => L(`FRED ${id}`, `https://fred.stlouisfed.org/series/${id}`);
const yahoo = s => L(`Yahoo Finance ${s}`, `https://finance.yahoo.com/quote/${encodeURIComponent(s)}`);
const CM = L('Coin Metrics', 'https://charts.coinmetrics.io/crypto-data/');
const CA = p => L('Coinalyze', `https://coinalyze.net/bitcoin/${p}/`);
const OKX = L('OKX', 'https://www.okx.com/trade-swap/btc-usdt-swap');
const DER = L('Deribit', 'https://www.deribit.com/statistics/BTC/volatility-index');
const LLAMA = L('DefiLlama', 'https://defillama.com/stablecoins');
const GECKO = L('CoinGecko', 'https://www.coingecko.com/');
const PAPRIKA = L('CoinPaprika', 'https://coinpaprika.com/');
const TSY = t => L('US Treasury', `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=${t}`);
const NYFED = L('New York Fed', 'https://www.newyorkfed.org/markets/reference-rates/effr');
const CBOE = L('Cboe', 'https://www.cboe.com/tradable_products/vix/');
const FRANK = L('Frankfurter', 'https://frankfurter.dev/');

export function attachScreens(latest, data, nowMs = Date.now()) {
  if (!latest || typeof latest !== 'object') return latest;
  try {
    build(latest, data || {}, fin(nowMs) ? nowMs : Date.now());
  } catch (e) {
    const error = `not built: ${e?.message || e}`;
    latest.screens ??= { crypto: { error }, bonds: { error }, fx: { error }, stocks: { error } };
    latest.zones ??= { error };
  }
  const t = fin(nowMs) ? nowMs : Date.now();
  try { latest.theory = theory(latest, data || {}, t); }
  catch (e) { latest.theory = { label: 'No read', composite: null, readWeight: 0, totalWeight: 1, contributions: [], missing: [{ id: 'all', reason: e.message }], tag: TAG, disclaimer: DISC }; }
  try { latest.dayPlan = dayPlan(latest, data || {}, t); }
  catch (e) { latest.dayPlan = unreadPlan(`not built: ${e.message}`); }
  try { latest.theory.sensitivity = sensitivity(latest.theory); } catch {}
  try { latest.alerts = alerts(latest, t); } catch {}
  return latest;
}

const labelOf = C => C == null ? 'No read' : C >= .45 ? 'Strong bullish' : C >= .15 ? 'Bullish' : C > -.15 ? 'Neutral' : C > -.45 ? 'Bearish' : 'Strong bearish';

// One signal at a time set to +2 or -2; unread signals get no scenario.
function sensitivity(t) {
  const list = t.contributions, W = list.reduce((a, c) => a + c.weight, 0);
  const scenarios = [];
  for (const id of ['funding', 'dxy', 'regime', 'fng']) {
    const hit = list.find(c => c.id === id);
    if (!hit) continue;
    for (const to of [2, -2]) {
      const C = t.composite == null ? null : Math.round(list.reduce((a, c) => a + c.weight * (c.id === id ? to : c.score) / 2, 0) / W * 1e6) / 1e6;
      scenarios.push({ id, from: hit.score, to, label: labelOf(C), composite: C });
    }
  }
  return { baseline: { label: t.label, composite: t.composite }, scenarios };
}

function alerts(latest, now) {
  const items = [], add = (id, message, value) => items.push({ id, message, value });
  const z = latest.zones || {};
  for (const [id, key, name] of [['zoneBottom', 'bottom', 'Bottom'], ['zoneTop', 'top', 'Top']]) {
    const c = z[key];
    if (c?.met >= 5) add(id, `${name} zone: many conditions met`, `${c.met}/${c.readable}`);
  }
  const value = id => z.top?.conditions?.find(c => c.id === id)?.value;
  const F = value('t_fng'), R = value('t_funding'); // funding is in % per 8h
  if (fin(F) && (F <= 20 || F >= 75)) add('fng', F <= 20 ? 'Fear and Greed very low' : 'Fear and Greed very high', F);
  if (fin(R) && (R <= -.03 || R >= .05)) add('funding', R < 0 ? 'Funding strongly negative (% per 8h)' : 'Funding strongly positive (% per 8h)', R);
  const p = latest.dayPlan;
  if (p && !p.unread && p.entry && fin(p.price) && fin(p.atr14) && Math.max(p.entry[0] - p.price, p.price - p.entry[1], 0) <= .25 * p.atr14)
    add('entry', 'Price is at or near the theoretical plan zone', p.price);
  for (const m of latest.theory?.missing || [])
    if (['dxy', 'netliq'].includes(m.id) && /stale|missing/i.test(m.reason)) add(`data_${m.id}`, `Data availability: ${m.id} is unread`, m.reason);
  const level = items.some(i => /^zone|^funding$/.test(i.id)) ? 'danger' : items.length ? 'warn' : 'info';
  return { level, items, generated_at: new Date(now).toISOString() };
}

function build(latest, data, now) {
  const today = iso(now);
  const boxes = [data.series, data.history, data.screensRaw, data.raw].map(b => b || {});
  const sr = data.screensRaw || {};
  const missing = new Set();

  function get(id, o) {
    const names = [...new Set([id, id.toLowerCase(), ...(o.alias || [])])];
    const hidden = names.some(n => data.series?.[n]?.derivedOnly === true);
    let pts = [], meta = {};
    for (const box of boxes) for (const n of names) {
      const x = box[n];
      if (x == null || (hidden && box === boxes[1])) continue;
      if (typeof x === 'object' && (x.source || x.status)) meta = { ...x, ...meta };
      const p = toPoints(x), a = p.at(-1), b = pts.at(-1);
      if (a && (!b || a.d > b.d || (a.d === b.d && p.length > pts.length))) pts = p;
    }
    pts = pts.filter(p => o.lag === 'obs' ? p.t - (p.t > now ? DAY : 0) <= now
      : o.lag === 'biz' ? nextBiz(p.d) <= today : p.d < today && p.t <= now);
    const last = pts.at(-1), source = meta.source || null;
    let reason = null, status = meta.status === 'fallback' ? 'fallback' : 'ok';
    if (meta.status === 'unread') reason = meta.reason || 'source reported unread';
    else if (!last) reason = 'not supplied by sources.mjs, or not yet usable';
    else if (o.range && (last.v < o.range[0] || last.v > o.range[1])) reason = 'out of valid range';
    else if (meta.status === 'stale' || (!['ok', 'fallback'].includes(meta.status) && now - Math.min(last.t, now) > (o.stale ?? 5) * DAY)) { reason = 'stale'; status = 'stale'; }
    if (!last) missing.add(id);
    if (reason && status !== 'stale') status = 'unread';
    const hide = hidden;
    return { id, pts: reason ? [] : pts, last, source, fetched_at: meta.fetched_at ?? null, reason, status, hide, o };
  }

  function card(s, extra = {}) {
    const { o, last, reason, hide } = s;
    return {
      id: s.id, label: o.label || s.id, unit: o.unit || '',
      value: reason || hide ? null : last.v,
      last_value: reason && last && !hide ? last.v : null,
      display: hide && last ? WITHHELD : null,
      as_of: last?.d ?? null, fetched_at: s.fetched_at, source: s.source, status: s.status, reason,
      why: o.why || '', links: o.links || [],
      manual: { type: 'number', min: o.range?.[0] ?? null, max: o.range?.[1] ?? null, stale_days: o.stale ?? 5 },
      ...(hide && derived([s.id, s.id.toLowerCase(), ...(o.alias || [])].map(k => data.series?.[k]).find(Boolean))),
      ...extra
    };
  }
  const plain = (id, label, value, unit, o = {}) => ({
    id, label, unit, value: value ?? null, as_of: o.as_of ?? null, fetched_at: o.fetched_at ?? null, source: o.source ?? null,
    status: value == null ? 'unread' : o.status || 'ok',
    reason: value == null ? o.reason || 'not supplied by sources.mjs' : null,
    why: o.why || '', links: o.links || [], manual: o.manual || { type: 'number', stale_days: o.stale ?? 1 }
  });
  const derived = r => r ? { change: r.change ?? null, percentile: r.percentile ?? null, zscore: r.zscore ?? null, flag: r.flag ?? null } : {};
  // A restricted value is withheld, not unread.
  const withheld = (c, r) => ({ ...c, value: null, display: WITHHELD, status: r?.status || 'ok', reason: null, ...derived(r) });
  const context = c => ({ ...c, context_only: true });

  // ---------- core series ----------
  const price = get('btc_close', { alias: ['btcClose', 'price', 'PriceUSD', 'btc_price'], label: 'BTC daily close', unit: 'USD', range: [1e3, 1e6], stale: 1.5, links: [CM, L('Coinbase', 'https://www.coinbase.com/price/bitcoin'), L('Kraken', 'https://www.kraken.com/prices/bitcoin')], why: 'Base for trend and zone checks.' });
  function corr(p, diff) {
    const btc = new Map(price.pts.map(x => [x.d, x.v]));
    const c = p.filter(x => btc.has(x.d)).slice(-61);
    if (c.length < 61) return null;
    const a = [], b = [];
    for (let i = 1; i < c.length; i++) {
      a.push(Math.log(btc.get(c[i].d) / btc.get(c[i - 1].d)));
      b.push(diff ? c[i].v - c[i - 1].v : c[i].v / c[i - 1].v - 1);
    }
    const ma = mean(a), mb = mean(b), den = sd(a) * sd(b);
    return den ? mean(a.map((x, i) => (x - ma) * (b[i] - mb))) / den : null;
  }
  const oi = get('open_interest', { alias: ['oi', 'openInterest', 'oi_usd'], label: 'Open interest', unit: 'USD', stale: 1, lag: 'obs', links: [CA('open-interest'), OKX], why: 'Shows whether leverage is building or leaving.' });
  const fundRec = boxes.map(b => b.funding_oiw ?? b.fundingOIW ?? b.funding).find(x => x && !x.venues) || {};
  const fund = get('funding_oiw', { alias: ['fundingOIW', 'funding'], label: 'Funding, OI-weighted', unit: '% per 8h', range: [-1, 1], stale: 1, lag: 'obs', links: [CA('funding-rate'), OKX, L('Hyperliquid (cross-check)', 'https://app.hyperliquid.xyz/trade/BTC')], why: 'Crowded positioning raises squeeze risk.' });
  // Funding must declare its unit; fractions are converted to percent (R-08).
  const toPctUnit = (v, unit) => !fin(v) || !unit ? null : /%|percent|pct/i.test(unit) ? v : /fraction|decimal|ratio/i.test(unit) ? v * 100 : null;
  const fundScale = toPctUnit(1, fundRec.unit);
  if (!fundScale && !fund.reason) { fund.reason = 'funding unit not declared'; fund.status = 'unread'; }
  const fundPts = fund.reason ? [] : fund.pts.map(p => ({ ...p, v: p.v * fundScale }));
  let oiw = fundPts.at(-1)?.v ?? null;
  let oiwAsOf = fundPts.at(-1)?.d ?? null;

  const out = { crypto: {}, bonds: {}, fx: {}, stocks: {} };
  const section = (name, fn) => { try { fn(out[name]); } catch (e) { out[name].error = `not built: ${e.message}`; } };

  // ---------- §6 Crypto ----------
  section('crypto', c => {
    const sx = data.series || {}, sc = sr.crypto || {}, mk = sc.market || {};
    const n = v => fin(num(v)) ? num(v) : null;
    const mHide = !!(sx.market?.derivedOnly || mk.derivedOnly);
    const mSource = mk.source ?? sx.market?.source ?? null;
    c.top10 = (mk.top10 || []).slice(0, 10).map(x => ({
      name: String(x.symbol ?? '?').toUpperCase(), symbol: String(x.symbol ?? '').toUpperCase(),
      market_cap: mHide ? null : n(x.market_cap), volume_24h: mHide ? null : n(x.volume_24h),
      vol_mcap: n(x.volume_to_market_cap), change_24h: n(x.change_24h_pct), change_7d: n(x.change_7d_pct),
      display: mHide ? WITHHELD : null, unit: 'USD, %', as_of: sx.market?.as_of ?? null,
      source: mSource, fetched_at: sx.market?.fetched_at ?? null
    }));
    c.top10_status = c.top10.length ? 'ok' : 'unread';
    c.top10_reason = c.top10.length ? null : sx.market?.reason || 'market source gave no top-10 table';
    c.attribution = 'Market data: CoinGecko (fallback CoinPaprika)';
    c.links = [GECKO, PAPRIKA, L('Coinglass funding', 'https://www.coinglass.com/FundingRate'), L('Coinglass liquidations', 'https://www.coinglass.com/LiquidationData')];
    const gm = { links: [GECKO, PAPRIKA], as_of: sx.market?.as_of, source: mSource, fetched_at: sx.market?.fetched_at };
    const dom = plain('btc_dominance', 'BTC dominance', n(mk.btc_dominance), '%', gm);
    const cap = plain('total_mcap', 'Total market cap', mHide ? null : n(sx.market?.value), 'USD', gm);
    c.global = mHide ? [withheld(cap, sx.market), withheld(dom)] : [cap, dom];

    const venues = (sc.venues || []).map(v => {
      const rate = n(v.rate);
      return {
        venue: String(v.venue ?? '?'), rate: fund.hide ? null : rate, predicted: null,
        annualised: fund.hide || rate == null ? null : rate * 3 * 365, unit: '% per 8h', oi_usd: null,
        as_of: sx.funding?.as_of ?? null, source: fund.source, fetched_at: fund.fetched_at,
        status: rate == null ? 'unread' : fund.status, display: fund.hide ? WITHHELD : null
      };
    });
    c.venues = venues;
    const f90 = tail(fundPts, 90);
    c.funding = plain('funding_oiw', 'Funding, OI-weighted', fund.hide ? null : oiw, '% per 8h', {
      as_of: oiwAsOf, fetched_at: fund.fetched_at, source: fund.source, links: fund.o.links, why: fund.o.why,
      reason: fund.hide ? WITHHELD : fund.reason, manual: { type: 'number', min: -1, max: 1, stale_days: 1 }
    });
    if (fund.hide && !fund.reason) c.funding = withheld(c.funding, sx.funding);
    c.funding.predicted = fund.hide ? (sx.funding?.predicted == null ? null : WITHHELD) : sx.funding?.predicted ?? null;
    c.funding.annualised = c.funding.value == null ? null : c.funding.value * 3 * 365;
    c.funding.z90 = f90.length === 90 && sd(f90) ? (f90.at(-1) - mean(f90)) / sd(f90) : null;

    // Changes come from OI levels of one source (sources.mjs), never from percentile history.
    const oiChg = [sx.oi?.change_24h_pct, sx.oi?.change_7d_pct].map(v => oi.reason || !fin(v) ? null : v);
    c.open_interest = card(oi, { change_24h: oiChg[0], change_7d: oiChg[1] });

    const simple = (key, label, unit, r, links, why, scale = 1, sub) => {
      const t = Date.parse(r?.as_of), v = sub === undefined ? num(r?.value) : num(sub);
      const fresh = fin(t) && now - t <= DAY && r.status !== 'unread' && r.status !== 'stale';
      const hide = !!r?.derivedOnly;
      const x = plain(key, label, fresh && !hide && fin(v) ? v * scale : null, unit, { as_of: r?.as_of, fetched_at: r?.fetched_at, source: r?.source, status: r?.status, links, why, reason: r?.reason || 'stale or undated' });
      return fresh && hide ? withheld(x, r) : x;
    };
    const split = sc.liquidationSplit || {};
    c.liquidations_long = context(simple('liq_long', 'Liquidations 24h, longs', 'USD', sx.liquidations, [CA('liquidations')], 'Forced long closures.', 1, split.long));
    c.liquidations_short = context(simple('liq_short', 'Liquidations 24h, shorts', 'USD', sx.liquidations, [CA('liquidations')], 'Forced short closures.', 1, split.short));
    c.long_short = context(simple('long_short', 'Long/short ratio', 'ratio', sx.long_short, [CA('long-short-ratio')], 'Positioning skew; accounts or positions basis unverified.'));
    c.basis = simple('basis', 'Quarterly basis, annualised', '%', sx.basis, [DER], 'Cost of leveraged long exposure.', 100);
    c.dvol = context(simple('dvol', 'DVOL', 'index', sx.dvol, [DER], 'Expected BTC volatility.'));
    c.skew = context(simple('skew', '25-delta skew', 'vol points', sx.skew, [DER], 'Relative demand for downside protection.'));

    const st = get('stablecoins', { alias: ['stablecoin_supply', 'stables'], label: 'Stablecoin supply', unit: 'USD', range: [1, Infinity], stale: 3, links: [LLAMA], why: 'Crypto-native liquidity.' });
    c.stablecoins = card(st, { change_7d: chg(st.pts, 7, pct), change_30d: chg(st.pts, 30, pct) });

    const paste = (id, label, unit, days) => context(plain(id, label, null, unit, { reason: 'pasted on phone only', links: [L('Farside ETF flows', 'https://farside.co.uk/btc/'), L('Coinglass balances', 'https://www.coinglass.com/Balance')], stale: days }));
    c.pasted = [paste('etf_1d', 'ETF flows, 1-day', 'USD m', 3), paste('etf_5d', 'ETF flows, 5-day', 'USD m', 3), paste('etf_20d', 'ETF flows, 20-day', 'USD m', 3), paste('netflow', 'Exchange netflow', 'BTC', 7)];

    c.price_oi = [['24h', 1], ['7d', 7]].map(([window, n]) => {
      const p = chg(price.pts, n, pct), o = oiChg[n === 1 ? 0 : 1];
      let reading = 'unread';
      if (p != null && o != null) {
        if (Math.abs(p) < 1 || Math.abs(o) < 2) reading = 'no clear move';
        else if (p > 0) reading = o > 0 ? 'New longs' + (oiw >= 0.03 ? '; crowded' : '') : 'Short covering';
        else reading = o > 0 ? 'New shorts' + (oiw != null && oiw < 0 ? '; squeeze risk' : '') : 'Longs closing; flush';
      }
      return { window, price_change: p, oi_change: o, unit: '%', reading, price_as_of: price.last?.d ?? null, oi_as_of: oi.last?.d ?? null, price_source: price.source, oi_source: oi.source, tag: 'placeholder' };
    });
  });

  // ---------- §7 Bonds ----------
  const rate = (id, range, links, extra = {}) => get(id, { label: id, unit: '%', lag: 'biz', stale: 5, range, links, ...extra });
  section('bonds', b => {
    const y = t => TSY(`daily_treasury_${t}`);
    const Y = [-1, 12], curve = { why: 'Curve slope; inversion is not a timing tool.' };
    const list = [
      ...['DGS3MO', 'DGS2', 'DGS5', 'DGS10', 'DGS30'].map(id => rate(id, Y, [fred(id), y('yield_curve')], { why: 'Treasury yield: price of money.' })),
      rate('T10Y2Y', Y, [fred('T10Y2Y'), y('yield_curve')], curve),
      rate('T10Y3M', Y, [fred('T10Y3M'), y('yield_curve')], curve),
      rate('DFII10', [-3, 12], [fred('DFII10'), y('real_yield_curve')], { why: 'Real yield; rises tend to pressure risk assets.' }),
      rate('T10YIE', Y, [fred('T10YIE'), y('yield_curve')], { why: 'Market inflation expectation.' }),
      rate('THREEFYTP10', Y, [fred('THREEFYTP10')], { why: 'Estimated term premium.', stale: 10 }),
      rate('BAMLH0A0HYM2', [1, 25], [fred('BAMLH0A0HYM2')], { why: 'High-yield credit stress.', alias: ['hy_oas'] }),
      rate('BAMLC0A0CM', [0, 25], [fred('BAMLC0A0CM')], { why: 'Investment-grade credit stress.', alias: ['ig_oas'] }),
      rate('EFFR', Y, [fred('EFFR'), NYFED], { why: 'Effective policy rate.' }),
      get('MOVE', { alias: ['^MOVE', 'move'], label: 'MOVE', unit: 'index', stale: 5, range: [0.01, 1e3], restricted: true, links: [yahoo('^MOVE')], why: 'Bond-market volatility.' })
    ];
    const by = Object.fromEntries(list.map(s => [s.id, s]));
    b.cards = list.filter(s => s.id !== 'THREEFYTP10' || s.last).map(s => {
      const f = s.id === 'MOVE' ? (a, z) => a - z : bp, p = s.pts;
      const d20 = p.slice(20).map((x, i) => f(x.v, p[i].v)).slice(-756);
      return card(s, {
        change_unit: s.id === 'MOVE' ? 'points' : 'bp',
        chg_1: chg(p, 1, f), chg_5: chg(p, 5, f), chg_20: chg(p, 20, f),
        pct_252: p.length ? rank(tail(p, 252), p.at(-1).v) : null,
        z_3y: d20.length >= 20 && sd(d20) ? (d20.at(-1) - mean(d20)) / sd(d20) : null,
        short_history: p.length < 776, observations: p.length
      });
    });
    const join = (a, z) => { const m = new Map(z.pts.map(x => [x.d, x.v])); return a.pts.filter(x => m.has(x.d)).map(x => ({ d: x.d, a: x.v, b: m.get(x.d) })); };

    const e = join(by.DGS2, by.EFFR).at(-1);
    const gap = e ? bp(e.a, e.b) : null;
    const gapHide = by.DGS2.hide || by.EFFR.hide;
    b.cards.push(plain('DGS2_EFFR', '2-year minus EFFR', gap, 'bp', { as_of: e?.d, source: by.DGS2.source, fetched_at: by.DGS2.fetched_at, links: [fred('DGS2'), fred('EFFR'), NYFED], why: 'Rough view of expected policy.', reason: 'DGS2 or EFFR unread', stale: 5 }));
    if (gapHide && gap != null) b.cards[b.cards.length - 1] = withheld(b.cards.at(-1));
    b.cut_pricing = { value_bp: gapHide ? null : gap, display: gapHide ? WITHHELD : null, unit: 'bp', reading: gap == null ? 'unread' : gap <= -50 ? 'cuts priced' : gap >= 25 ? 'hikes priced' : 'on hold', as_of: e?.d ?? null, source: by.DGS2.source, fetched_at: by.DGS2.fetched_at, note: 'Rough proxy: 2-year minus EFFR.', tag: 'placeholder' };

    const c = join(by.DGS10, by.DGS2);
    let tag = null;
    if (c.length > 20) {
      const d10 = bp(c.at(-1).a, c.at(-21).a), d2 = bp(c.at(-1).b, c.at(-21).b);
      const ds = d10 - d2, m = d10 + d2;
      tag = Math.abs(ds) <= 10 + 1e-9 ? 'Parallel' : ds > 0 ? 'Steepener' : 'Flattener';
      if (tag !== 'Parallel') tag = m < -1e-9 ? `Bull ${tag}` : m > 1e-9 ? `Bear ${tag}` : tag;
    }
    b.curve = { tag, as_of: c.at(-1)?.d ?? null, source: by.DGS10.source, fetched_at: by.DGS10.fetched_at, note: 'Curve inversion is not a timing tool.' };
    b.corr_btc_2y_60d = corr(by.DGS2.pts, true);
  });

  // ---------- §8 FX ----------
  const position = (p, ns) => {
    const m = ns.map(n => sma(p, n)), x = p.at(-1)?.v;
    return m.some(v => v == null) ? null : m.every(v => x > v) ? 'all above' : m.every(v => x < v) ? 'all below' : 'mixed';
  };
  const changes = p => ({ change_unit: '%', chg_1: chg(p, 1, pct), chg_5: chg(p, 5, pct), chg_20: chg(p, 20, pct), pct_252: p.length >= 252 ? rank(tail(p, 252), p.at(-1).v) : null });
  section('fx', f => {
    const pairs = [['EURUSD', [0.5, 2]], ['USDJPY', [70, 250]], ['GBPUSD', [0.8, 2.5]]]
      .map(([id, range]) => get(id, { alias: [`${id}=X`, id.toLowerCase()], label: id, unit: 'rate', range, stale: 5, restricted: true, links: [yahoo(`${id}=X`), FRANK], why: id === 'USDJPY' ? 'Rising means a stronger dollar.' : 'Rising means a weaker dollar.' }));
    f.cards = pairs.map(s => {
      const p = s.pts, r = tail(p, 21).map((v, i, a) => i ? Math.log(v / a[i - 1]) : null).slice(1);
      return card(s, { ...changes(p), sma_position: position(p, [20, 50, 200]), vol_20d_ann: r.length === 20 ? sd(r) * Math.sqrt(252) * 100 : null, corr_btc_60d: corr(p) });
    });
    const [eur, jpy, gbp] = pairs.map(s => { const m = sma(s.pts, 50); return m == null ? null : { above: s.pts.at(-1).v > m, below: s.pts.at(-1).v < m }; });
    f.usd_breadth = eur && jpy && gbp ? Number(eur.below) + Number(gbp.below) + Number(jpy.above) : null;
    const j = chg(pairs[1].pts, 5, pct);
    f.carry_stress = j == null ? null : j <= -3;
    f.tag = 'placeholder';
  });

  // ---------- §9 Stocks ----------
  section('stocks', k => {
    const eq = (id, label, alias, sym, fid, more = {}) => get(id, { alias, label, unit: 'index', stale: 5, range: more.range || [0.01, 1e6], restricted: 'always', links: [yahoo(sym), more.alt || fred(fid)], why: more.why || 'Equity risk appetite.' });
    const vol = { why: 'Expected US equity volatility.', range: [5, 100] };
    const list = [
      eq('VIX', 'VIX', ['^VIX', 'vix', 'VIXCLS'], '^VIX', 'VIXCLS', vol),
      eq('VIX3M', 'VIX3M', ['^VIX3M', 'vix3m', 'VXVCLS'], '^VIX3M', 'VXVCLS', { ...vol, alt: CBOE }),
      eq('SP500', 'S&P 500', ['^GSPC', 'sp500', 'spx'], '^GSPC', 'SP500'),
      eq('NASDAQCOM', 'Nasdaq Composite', ['^IXIC', 'nasdaq', 'ixic'], '^IXIC', 'NASDAQCOM'),
      eq('NASDAQ100', 'Nasdaq-100', ['^NDX', 'ndx'], '^NDX', 'NASDAQ100')
    ];
    const [vix, v3, spx, ixic, ndx] = list;
    const dd = p => p.length >= 252 ? (p.at(-1).v / Math.max(...tail(p, 252)) - 1) * 100 : null;
    k.cards = list.map(s => card(s, { ...changes(s.pts), sma_position: position(s.pts, [50, 200]), drawdown_52w: dd(s.pts), corr_btc_60d: corr(s.pts) }));
    const v = vix.pts.at(-1)?.v, m3 = v3.pts.find(x => x.d === vix.pts.at(-1)?.d)?.v;
    const j5 = chg(vix.pts, 5, pct), s200 = sma(spx.pts, 200), draw = dd(ixic.pts);
    const sm = new Map(spx.pts.map(x => [x.d, x.v]));
    const rel = ndx.pts.filter(x => sm.has(x.d)).map(x => ({ v: x.v / sm.get(x.d) }));
    k.flags = {
      vix_elevated: v == null ? null : v > 25, vix_stress: v == null ? null : v > 30,
      vix_jump_5d: j5 == null ? null : j5 >= 25, backwardation: v == null || m3 == null ? null : v / m3 > 1,
      spx_below_200d: s200 == null ? null : spx.pts.at(-1).v < s200,
      nasdaq_drawdown: draw == null ? null : draw <= -20 ? '20% or more' : draw <= -10 ? '10% or more' : 'under 10%',
      ndx_spx_chg_20: chg(rel, 20, pct)
    };
    k.flags_as_of = { vix: vix.last?.d ?? null, spx: spx.last?.d ?? null, nasdaq: ixic.last?.d ?? null };
    k.tag = 'placeholder';
    const nyDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
    k.market_closed = !tradingDay(nyDate);
    k.market_date = nyDate;
  });

  latest.screens = { ...out, diagnostics: { missing: [...missing], available: { series: Object.keys(data.series || {}), history: Object.keys(data.history || {}), screensRaw: Object.keys(sr) } } };

  // ---------- §10 Zones ----------
  try {
    const anchor = CONFIG?.mvrv ?? CONFIG?.mvrvAnchors ?? {};
    const capAt = anchor.cap ?? 2.5, lowAt = anchor.low ?? 1;
    const mvrv = get('mvrv', { alias: ['MVRV', 'CapMVRVCur'], range: [0.2, 10], stale: 3, links: [CM, L('BGeometrics (cross-check)', 'https://charts.bgeometrics.com/')] });
    const hash = get('hashrate', { alias: ['hash_rate', 'hashRate', 'HashRate'], range: [1e-9, Infinity], stale: 3, links: [CM, L('mempool.space', 'https://mempool.space/graphs/mining/hashrate-difficulty')] });
    const rev = get('issuance_fees_usd', { alias: ['revenue', 'issuance_plus_fees', 'miner_revenue', 'minerRevenue', 'IssTotUSD_plus_fees'], range: [1, Infinity], stale: 3, links: [CM, L('Blockchain.com', 'https://www.blockchain.com/explorer/charts/miners-revenue')] });
    const fng = get('fear_greed', { alias: ['fng', 'fearGreed'], range: [0, 100], stale: 3, links: [L('alternative.me', 'https://alternative.me/crypto/fear-and-greed-index/')] });

    const P = price.pts, px = P.at(-1)?.v ?? null;
    const w200 = sma(P, 1400), d200 = sma(P, 200), mayer = d200 ? px / d200 : null;
    const mayers = [];
    for (let i = 200, sum = P.slice(0, 200).reduce((s, x) => s + x.v, 0); i <= P.length; i++) {
      mayers.push(P[i - 1].v / (sum / 200));
      if (i < P.length) sum += P[i].v - P[i - 200].v;
    }
    const m = mvrv.pts.at(-1)?.v ?? null;
    const mPct = mvrv.pts.length >= 730 ? rank(mvrv.pts.map(x => x.v), m) : null;
    const puell = rev.pts.length >= 365 ? rev.pts.at(-1).v / sma(rev.pts, 365) : null;
    let cross = null;
    const H = hash.pts;
    if (H.length >= 90) {
      cross = false;
      for (let i = H.length - 29; i <= H.length; i++) if (sma(H, 30, i) > sma(H, 60, i) && sma(H, 30, i - 1) <= sma(H, 60, i - 1)) cross = true;
    }
    const F = fng.pts.at(-1)?.v ?? null;
    const same = P.find(x => x.d === mvrv.pts.at(-1)?.d)?.v;
    const realised = same && m ? same / m : null;
    const up = chg(P, 1, pct), oiUp = chg(oi.pts, 1, pct);
    const fast = sma(P, 111), slow = sma(P, 350);

    // derivedValue: a ratio or % that is publishable even when the input level is restricted.
    const cond = (id, label, value, unit, threshold, met, s, note, derivedValue) => {
      const hide = !!s?.hide && !derivedValue;
      const ok = met != null && value != null && !s?.reason;
      const short = s && !s.reason ? `insufficient history (${s.pts.length} daily points)` : null;
      return {
        id, label, value: ok && !hide ? value : null, unit, display: ok && hide ? WITHHELD : null, threshold,
        met: ok ? met : null, status: !ok ? 'unread' : s?.status === 'fallback' ? 'fallback' : 'ok',
        reason: ok ? null : s?.reason || short || note || 'input missing',
        as_of: s?.last?.d ?? null, fetched_at: s?.fetched_at ?? null, source: s?.source ?? null,
        links: s?.o.links ?? [L('Farside ETF flows', 'https://farside.co.uk/btc/')], note: note ?? null,
        manual: { type: 'tristate', options: ['met', 'not met', 'unread'], stale_days: s?.o.stale ?? 3 },
        near_extremes: 'not computed', tag: 'placeholder'
      };
    };
    const test = (v, fn) => v == null ? null : fn(v);
    const bottom = [
      cond('b_200w', 'Price below 200-week SMA', w200 ? pct(px, w200) : null, '% from SMA', 'below 0', w200 ? px < w200 : null, price, undefined, true),
      cond('b_mvrv', 'MVRV below 1', m, 'ratio', `< ${lowAt}`, test(m, v => v < lowAt), mvrv),
      cond('b_mayer', 'Mayer below 1', mayer, 'ratio', '< 1', test(mayer, v => v < 1), price, undefined, true),
      cond('b_puell', 'Puell below 0.8', puell, 'ratio', '< 0.8', test(puell, v => v < 0.8), rev, undefined, true),
      cond('b_hash', 'Hash recovery cross within 30 days', H.length >= 90 ? pct(sma(H, 30), sma(H, 60)) : null, '% 30d vs 60d', '30d SMA crosses above 60d', cross, hash, undefined, true),
      cond('b_funding', 'Funding -0.03% or less', oiw, '% per 8h', '<= -0.03', test(oiw, v => v <= -0.03), fund),
      cond('b_fng', 'Fear and Greed 20 or less', F, 'index', '<= 20', test(F, v => v <= 20), fng)
    ];
    const top = [
      cond('t_mvrv', 'MVRV high', m, 'ratio', `>= ${capAt} or percentile >= 90`, m == null ? null : m >= capAt ? true : mPct == null ? null : mPct >= 90, mvrv),
      cond('t_mayer', 'Mayer above 2.4', mayer, 'ratio', '> 2.4', test(mayer, v => v > 2.4), price, undefined, true),
      cond('t_puell', 'Puell above 2.2', puell, 'ratio', '> 2.2', test(puell, v => v > 2.2), rev, undefined, true),
      cond('t_funding', 'Funding high with price and OI up', oiw, '% per 8h', '>= 0.05, price and OI up', oiw == null || up == null || oiUp == null ? null : oiw >= 0.05 && up > 0 && oiUp > 0, fund),
      cond('t_fng', 'Fear and Greed 75 or more', F, 'index', '>= 75', test(F, v => v >= 75), fng),
      cond('t_etf', 'ETF 5-day sum turns negative (manual)', null, 'USD m', 'positive to negative', null, null, 'Set on the phone from pasted rows.'),
      cond('t_pi', '111-day SMA above 2 x 350-day SMA', slow ? pct(fast, 2 * slow) : null, '% gap', 'above 0', slow ? fast > 2 * slow : null, price, 'Caveat: only about 3 past data points.', true)
    ];
    const count = a => {
      const met = a.filter(x => x.met === true).length, readable = a.filter(x => x.met !== null).length;
      return { met, readable, total: a.length, summary: `${met} of ${readable} readable conditions met`, conditions: a };
    };
    const hidden = price.hide || mvrv.hide;
    const band = (label, base, lo, hi, hide) => ({ label, unit: 'USD', low: base == null || hide ? null : base * lo, high: base == null || hide ? null : base * hi, display: hide ? WITHHELD : null, cycles: 3, as_of: price.last?.d ?? null, source: price.source, fetched_at: price.fetched_at, tag: 'placeholder' });
    latest.zones = {
      note: 'Based on about 3 cycles. Ranges, not targets. Zones never vote.',
      bottom: count(bottom), top: count(top),
      levels: {
        realised_price: hidden ? null : realised, distance_realised_pct: realised ? pct(px, realised) : null,
        sma_200w: price.hide ? null : w200, distance_200w_pct: w200 ? pct(px, w200) : null,
        mayer, mayer_percentile: mayers.length >= 730 ? rank(mayers, mayer) : null,
        mvrv_percentile: mPct,
        days_below_realised_pct: mvrv.pts.length >= 730 ? 100 * mvrv.pts.filter(x => x.v < 1).length / mvrv.pts.length : null,
        history_from: mvrv.pts[0]?.d ?? null, as_of: price.last?.d ?? null, source: price.source, fetched_at: price.fetched_at,
        display: hidden ? WITHHELD : null
      },
      ranges: [
        band('Floor band: 0.85 to 1.10 x realised price', realised, 0.85, 1.10, hidden),
        band('Upper band: 2.5 to 4.5 x realised price', realised, 2.5, 4.5, hidden),
        band('2-year MA band: 1 to 5 x the average', sma(P, 730), 1, 5, price.hide)
      ]
    };
  } catch (e) {
    latest.zones = { error: `not built: ${e.message}` };
  }
}

// ---------- theoretical layer: never read by, or written into, the validated verdicts ----------
const TAG = 'THEORETICAL — UNPROVEN';
const DISC = 'Theoretical weighting, unproven. Validated gate is still No read. Not a trade signal or financial advice.';
export const WEIGHTS = { regime: .22, funding: .14, fng: .09, dxy: .09, dgs2: .07, dfii10: .04, hy_oas: .04, vix: .04, equity_trend: .06, netliq: .06, stablecoins: .02, mvrv: .02, mayer: .02, puell: .02, oi_price: .04, basis: .03 };
const BANDS = ['>= +0.45 Strong bullish', '+0.15 to < +0.45 Bullish', '> -0.15 to < +0.15 Neutral', '> -0.45 to -0.15 Bearish', '<= -0.45 Strong bearish'];

function theory(latest, data, now) {
  // theoryScores = ungated engine scores from fetcher.mjs.
  const src = data.theoryScores ?? latest.signals_by_horizon?.daily ?? latest.signals ?? {};
  const read = [], missing = [];
  for (const [id, weight] of Object.entries(WEIGHTS)) {
    let s = src[id];
    if (!s && data.theoryInputs?.[id]) s = scoreSignal(id, data.theoryInputs[id]);
    if (s && fin(s.score) && !['unread', 'context', 'stale'].includes(s.status)) read.push({ id, score: s.score, weight, status: s.status, note: s.manual ? 'manual' : '' });
    else missing.push({ id, reason: s?.data_reason || s?.reason || 'not provided' });
  }
  const readWeight = read.reduce((a, c) => a + c.weight, 0);
  // Scores run -2..+2; halve to match the -1..+1 composite of §5.2.
  for (const c of read) c.contribution = c.weight * c.score / 2 / readWeight;
  const C = readWeight >= .5 - 1e-9 ? Math.round(read.reduce((a, c) => a + c.contribution, 0) * 1e6) / 1e6 : null;
  const label = C == null ? 'No read' : C >= .45 ? 'Strong bullish' : C >= .15 ? 'Bullish' : C > -.15 ? 'Neutral' : C > -.45 ? 'Bearish' : 'Strong bearish';
  return {
    label, composite: C, readWeight, totalWeight: 1, bands: BANDS, contributions: read, missing, tag: TAG, disclaimer: DISC,
    flip: {
      shortTerm: 'A 1h close beyond the plan stop, a reclaim of the entry zone against the bias, or a funding spike.',
      mediumTerm: 'Price crossing and holding the other side of the 200-day and 200-week SMA, or a regime flip.'
    },
    generated_at: latest.generated_at ?? new Date(now).toISOString()
  };
}

const SESSIONS = { prep: '06:30–07:00', london: '07:00–10:00', newYork: '13:30–16:00', manage: '16:00–20:00', flatBy: '20:00' };
const unreadPlan = reason => ({ tag: TAG, direction: 'none', state: 'DO NOT ENTER', grade: 'C', unread: true, reason, checklist: [], blocks: [{ code: 'unread', reason }], targets: [], sessions: SESSIONS });

function dayPlan(latest, data, now) {
  const raw = data.raw || {}, S = data.series || {};
  const ok = id => S[id] && !['unread', 'stale'].includes(S[id].status);
  const bars = id => (ok(id) && Array.isArray(raw[id]) ? raw[id] : [])
    .map(r => ({ v: num(r.v), t: new Date(r.t ?? r.d).getTime() })).filter(r => r.v > 0 && r.t <= now).sort((a, b) => a.t - b.t);
  const daily = bars('btc_close'), intra = bars('btc');
  if (daily.length < 15) return unreadPlan('fewer than 15 daily closes for ATR14');
  const last15 = daily.slice(-15);
  if (last15[14].t - last15[0].t > 16 * DAY) return unreadPlan('gaps in daily closes');
  // Sources supply closes only, so this is a close-to-close range: narrower than a true ATR.
  const atr = mean(last15.slice(1).map((r, i) => Math.abs(r.v - last15[i].v)));
  const tick = intra.at(-1), price = (tick ?? daily.at(-1)).v, priceAt = (tick ?? daily.at(-1)).t;
  if (!(atr > 0)) return unreadPlan('ATR14 is zero');
  const day = intra.filter(r => r.t > now - DAY).map(r => r.v);
  const d24 = day.length >= 80 ? day : [...daily.slice(-2).map(r => r.v), ...day, price];
  const d7 = [...daily.slice(-7).map(r => r.v), ...d24];
  const h24 = Math.max(...d24), l24 = Math.min(...d24), h7 = Math.max(...d7), l7 = Math.min(...d7);
  const from = day.length >= 80 ? '15m closes' : 'daily closes';
  const label = latest.theory.label;
  const dir = label.includes('Bearish') || label.includes('bearish') ? -1 : label.includes('Bullish') || label.includes('bullish') ? 1 : 0;
  const base = { tag: TAG, direction: dir < 0 ? 'short' : dir > 0 ? 'long' : 'none', price, price_at: new Date(priceAt).toISOString(), atr14: atr, atr_note: 'ATR14 from daily closes only (no highs/lows): likely narrower than true ATR, so stops may be too tight.', levels: { h24, l24, h7, l7, from }, sessions: SESSIONS, generated_at: latest.generated_at };

  const score = id => latest.theory.contributions.find(c => c.id === id)?.score;
  const funding = ok('funding') ? num(raw.funding?.at(-1)?.v) : NaN;
  const oi = ok('oi') && fin(S.oi.change_24h_pct) ? S.oi.change_24h_pct : null;
  const prior = intra.filter(r => r.t <= now - DAY).at(-1)?.v;
  const dp = prior ? pct(price, prior) : null;
  const squeeze = fin(funding) && (dir < 0 ? funding <= -.03 : dir > 0 && funding >= .05);

  let entry = null, sl = null, targets = [], edge = null;
  if (dir) {
    const edgeLevel = dir < 0 ? h24 : l24;
    entry = dir < 0 ? [edgeLevel - .15 * atr, edgeLevel + .1 * atr] : [edgeLevel - .1 * atr, edgeLevel + .15 * atr];
    const ref = price >= entry[0] && price <= entry[1] ? price : (entry[0] + entry[1]) / 2;
    sl = dir < 0 ? Math.max(entry[1] + .5 * atr, h24 + .5 * atr, ref + atr) : Math.min(entry[0] - .5 * atr, l24 - .5 * atr, ref - atr);
    const beyond = (a, b) => dir < 0 ? a < b : a > b;
    const round = (x, step) => dir < 0 ? (Math.ceil(x / step) - 1) * step : (Math.floor(x / step) + 1) * step;
    let prev = dir < 0 ? entry[0] : entry[1];
    for (const [name, level, why, step] of [['TP1', dir < 0 ? l24 : h24, `24h ${dir < 0 ? 'low' : 'high'}`, 500], ['TP2', dir < 0 ? l7 : h7, `7d ${dir < 0 ? 'low' : 'high'}`, 500], ['TP3', NaN, '', 1000]]) {
      const use = beyond(level, prev);
      prev = use ? level : round(prev, step);
      targets.push({ name, price: prev, reason: use ? why : `round ${step} level`, rr: Math.abs(prev - ref) / Math.abs(ref - sl) });
    }
    edge = Math.max(entry[0] - price, price - entry[1], 0);
    base.entryReason = `around the 24h ${dir < 0 ? 'high' : 'low'} (${from})`;
    base.slReason = `0.5 ATR beyond the zone and 24h extreme, at least 1 ATR from entry`;
  }

  const utcNow = new Date(now), mins = utcNow.getUTCHours() * 60 + utcNow.getUTCMinutes();
  const session = (mins >= 420 && mins < 600) || (mins >= 810 && mins < 960);
  const weekend = [0, 6].includes(utcNow.getUTCDay());
  const macro = [score('vix'), score('dxy')].filter(fin);
  const check = (key, text, v) => ({ key, label: text, ok: v });
  const checklist = [
    check('trend', 'Regime agrees with direction', dir && fin(score('regime')) ? score('regime') * dir > 0 : null),
    check('edge', 'Price at the entry edge (within 0.25 ATR)', edge == null ? null : edge <= .25 * atr),
    check('session', 'London or New York entry window', session),
    check('funding', 'Funding compatible', dir && fin(funding) ? !squeeze : null),
    check('oi', 'Open interest not strongly opposite', !dir || oi == null || dp == null ? null : !(oi > 5 && dp * dir < -1)),
    check('macro', 'VIX and dollar not opposing', dir && macro.length ? macro.reduce((a, x) => a + x, 0) * dir >= 0 : null),
    check('data', 'Price, ATR and bias complete', !!dir)
  ];
  const blocks = [], block = (code, reason) => blocks.push({ code, reason });
  if (!dir) block('theory', `Theory label is ${label}`);
  const opposite = dir < 0 ? l24 : h24;
  if (dir && edge > .5 * atr && Math.abs(price - opposite) > .5 * atr) block('midrange', 'Price is mid-range');
  if (squeeze) block('funding', dir < 0 ? 'Funding <= -0.03%: short squeeze risk' : 'Funding >= +0.05%: longs crowded');
  if (!session) block('session', 'Outside entry windows (no new entries)');
  if (!tick || now - priceAt > 36e5) block('stale', 'No price from the last hour');
  if (dir && (price - sl) * dir <= 0) block('invalid', 'Price is beyond the stop');

  const yes = checklist.filter(c => c.ok === true).length, readable = checklist.filter(c => c.ok !== null).length;
  const is = k => checklist.find(c => c.key === k).ok === true;
  const grade = !blocks.length && is('trend') && is('edge') ? (yes >= 5 && is('session') ? 'A' : 'B') : 'C';
  const state = blocks.length ? 'DO NOT ENTER' : edge === 0 && grade !== 'C' && !weekend ? 'ENTER' : 'WAIT';
  return { ...base, entry, sl, targets, invalidation: dir ? `1h close ${dir < 0 ? 'above' : 'below'} the stop invalidates.` : null, checklist, met: yes, readable, blocks, caution: weekend ? 'Weekend: thin liquidity. Reduce size; waiting is preferred.' : null, grade, state };
}
