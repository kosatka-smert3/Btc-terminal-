// backfill-funding.mjs (Node 20 ESM, zero dependencies)
// Writes data/funding_daily.json: [{d, v, n}]. v = OI-weighted funding, % per 8 h,
// for the 8 h ending at the close of day d. n = venues used. Existing rows are kept.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { VENUES } from './sources.mjs';

const DAY = 864e5, HOUR = 36e5, FILE = 'data/funding_daily.json';
const KEY = process.env.COINALYZE_API_KEY;
const END = Math.floor(Date.now() / DAY) * DAY; // today 00:00 UTC: closed days only
const START = END - 400 * DAY;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ymd = t => new Date(t).toISOString().slice(0, 10);
const notes = [];

async function http(url, opt = {}) {
  const host = new URL(url).hostname; // errors never include the URL or key
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...opt, signal: AbortSignal.timeout(30000),
      headers: { 'User-Agent': 'btc-terminal/3.2 (personal, non-commercial)', ...opt.headers },
    });
    if (res.status === 429 && attempt === 0) {
      const h = Number(res.headers.get('retry-after'));
      await sleep(Math.min(h > 0 ? h : 60, 90) * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`${host}: HTTP ${res.status}`);
    return res.json();
  }
}
async function coinalyze(path, params = {}, units = 1) {
  const j = await http(`https://api.coinalyze.net/v1/${path}?${new URLSearchParams(params)}`,
    { headers: { api_key: KEY } });
  await sleep(1600 * units); // each symbol counts against 40 calls/min
  return j;
}

// ---------- exchange funding history: [{t, r}], r = fraction settled at t ----------
const rec = (t, r) => ({ t: Math.round(Number(t) / HOUR) * HOUR, r: Number(r) });
async function forward(page) { // page(from) returns oldest-first rows
  const out = [];
  let from = START;
  for (let k = 0; k < 60 && from < END; k++) {
    const rows = await page(from);
    if (!rows.length) break;
    out.push(...rows);
    from = rows.at(-1).t + HOUR / 2;
    await sleep(300);
  }
  return out;
}
async function backward(page) { // page(before) returns newest-first rows
  const out = [];
  let before = END + HOUR;
  for (let k = 0; k < 60 && before > START; k++) {
    let rows;
    try { rows = await page(before); }
    catch (e) { if (!out.length) throw e; notes.push(`partial history: ${e.message}`); break; }
    if (!rows.length) break;
    out.push(...rows);
    before = rows.at(-1).t - HOUR / 2;
    await sleep(300);
  }
  return out;
}

const ADAPTERS = {
  binance: { rows: m => forward(async from => {
    const api = m.quote_asset === 'USD' ? 'https://dapi.binance.com/dapi/v1' : 'https://fapi.binance.com/fapi/v1';
    const end = Math.min(from + 190 * DAY, END + HOUR);
    const j = await http(`${api}/fundingRate?symbol=${m.symbol_on_exchange}&startTime=${from}&endTime=${end}&limit=1000`);
    return j.map(x => rec(x.fundingTime, x.fundingRate));
  }) },
  bybit: { rows: m => backward(async before => {
    const cat = m.quote_asset === 'USD' ? 'inverse' : 'linear';
    const j = await http('https://api.bybit.com/v5/market/funding/history' +
      `?category=${cat}&symbol=${m.symbol_on_exchange}&endTime=${before}&limit=200`);
    return j.result.list.map(x => rec(x.fundingRateTimestamp, x.fundingRate));
  }) },
  okx: { rows: m => backward(async before => {
    const j = await http('https://www.okx.com/api/v5/public/funding-rate-history' +
      `?instId=${m.symbol_on_exchange}&limit=100&after=${before}`);
    return j.data.map(x => rec(x.fundingTime, x.fundingRate));
  }) },
  bitmex: { rows: m => backward(async before => {
    const j = await http('https://www.bitmex.com/api/v1/funding' +
      `?symbol=${m.symbol_on_exchange}&count=500&reverse=true&endTime=${new Date(before).toISOString()}`);
    return j.map(x => rec(Date.parse(x.timestamp), x.fundingRate));
  }) },
  deribit: { hourly: true, rows: async m => {
    const out = [];
    for (let from = START; from < END; from += 30 * DAY) {
      const j = await http('https://www.deribit.com/api/v2/public/get_funding_rate_history' +
        `?instrument_name=${m.symbol_on_exchange}&start_timestamp=${from}&end_timestamp=${Math.min(from + 30 * DAY, END)}`);
      out.push(...j.result.map(x => rec(x.timestamp, x.interest_1h)));
      await sleep(300);
    }
    return out;
  } },
  kraken: { hourly: true, rows: async m => {
    const j = await http('https://futures.kraken.com/derivatives/api/v3/historical-funding-rates' +
      `?symbol=${m.symbol_on_exchange}`);
    // timestamp = period start
    return j.rates.map(x => rec(Date.parse(x.timestamp) + HOUR, x.relativeFundingRate));
  } },
  hyperliquid: { hourly: true, rows: () => forward(async from => {
    const j = await http('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'fundingHistory', coin: 'BTC', startTime: from }),
    });
    return j.map(x => rec(x.time, x.fundingRate));
  }) },
};

// % per 8 h for day d, or null if the window is incomplete.
function per8h(rows, endOfDay, hourly) {
  const win = [...new Map(rows.filter(x => x.t > endOfDay - 8 * HOUR && x.t <= endOfDay && Number.isFinite(x.r))
    .map(x => [x.t, x.r])).values()];
  if (win.length < (hourly ? 8 : 1)) return null;
  return win.reduce((a, b) => a + b, 0) * 100;
}

async function main() {
  if (!KEY) throw new Error('COINALYZE_API_KEY is not set');
  const exchanges = new Map((await coinalyze('exchanges')).map(x => [x.code, x.name]));
  const markets = new Map((await coinalyze('future-markets')).map(m => [m.symbol, m]));
  const symbols = VENUES.filter(s => markets.has(s));
  for (const s of VENUES) if (!markets.has(s)) notes.push(`${s}: not in Coinalyze market list`);
  if (!symbols.length) throw new Error('no VENUES found in the market list');

  const oiHistory = await coinalyze('open-interest-history', {
    symbols: symbols.join(','), interval: 'daily', convert_to_usd: true,
    from: START / 1000, to: END / 1000 - 1,
  }, symbols.length);

  const venues = [];
  for (const symbol of symbols) {
    const m = markets.get(symbol);
    const name = String(exchanges.get(m.exchange) ?? m.exchange);
    const id = Object.keys(ADAPTERS).find(k => name.toLowerCase().replace(/[^a-z]/g, '').startsWith(k));
    if (!id) { notes.push(`${symbol}: no funding adapter for ${name}`); continue; }
    try {
      const funding = await ADAPTERS[id].rows(m);
      const oi = new Map((oiHistory.find(h => h.symbol === symbol)?.history ?? [])
        .map(p => [ymd(p.t * 1000), p.c]));
      if (!funding.length || !oi.size) throw new Error('no funding or open-interest history');
      venues.push({ symbol, funding, oi, hourly: !!ADAPTERS[id].hourly });
      console.log(`${symbol} (${name}): ${funding.length} funding rows, ${oi.size} OI days`);
    } catch (e) { notes.push(`${symbol} (${name}): ${e.message}`); }
  }
  if (!venues.length) throw new Error('no venue returned usable history');

  const fresh = [];
  const missing = new Map();
  for (let day = START; day < END; day += DAY) {
    const d = ymd(day), use = [], absent = [];
    for (const v of venues) {
      const f = per8h(v.funding, day + DAY, v.hourly), w = v.oi.get(d);
      if (f !== null && w > 0) use.push([f, w]); else absent.push(v.symbol);
    }
    if (!use.length) continue;
    for (const s of absent) missing.set(s, (missing.get(s) ?? 0) + 1);
    const total = use.reduce((a, [, w]) => a + w, 0);
    fresh.push({ d, v: Number((use.reduce((a, [f, w]) => a + f * w, 0) / total).toFixed(8)), n: use.length });
  }
  for (const [s, k] of missing) notes.push(`${s}: missing on ${k} days; weighted over the rest`);

  let old = [];
  try { old = JSON.parse(await readFile(FILE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw new Error(`${FILE} is unreadable; not overwriting`); }
  const all = [...new Map([...fresh, ...old].map(r => [r.d, r])).values()]
    .sort((a, b) => a.d.localeCompare(b.d));
  if (!all.length) throw new Error('no observations');
  await mkdir('data', { recursive: true });
  await writeFile(`${FILE}.tmp`, JSON.stringify(all) + '\n');
  await rename(`${FILE}.tmp`, FILE);

  console.log(`observations: ${all.length}, ${all[0].d} to ${all.at(-1).d}`);
  if (all.length < 90) notes.push('fewer than 90 observations: funding signal stays unread');
  for (const n of notes) console.log(`note: ${n}`);
}

main().catch(e => { console.error(`fatal: ${e.message}`); process.exit(1); });
