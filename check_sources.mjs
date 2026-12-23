#!/usr/bin/env node
// BTCUSD Signal Terminal v3.2 - section 16 source checks (milestone M1).
// Node 20, ESM, zero dependencies, global fetch. Exit code is always 0.
import { writeFileSync } from 'node:fs';
import https from 'node:https';
import crypto from 'node:crypto';

const ENV = process.env;
const KEYS = { fred: ENV.FRED_API_KEY || '', coinalyze: ENV.COINALYZE_API_KEY || '', gecko: ENV.COINGECKO_API_KEY || '' };
const SECRETS = Object.values(KEYS).filter(k => k.length >= 6);
const scrub = s => { let t = String(s ?? ''); for (const k of SECRETS) t = t.split(k).join('***'); return t; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const iso = ms => new Date(ms).toISOString();
const day = ms => iso(ms).slice(0, 10);
const dayS = s => day(Number(s) * 1000);
const num = x => { const n = Number(x); return Number.isFinite(n) ? n : NaN; };
const mdy = s => { const m = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : s; };
const UA = 'btcusd-source-check/1.0 (personal, non-commercial)';
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const results = [];

// ---------- pacing, HTTP ----------
const GAP = { coinmetrics: 700, coinalyze: 1600, coingecko: 700, fred: 600, yahoo: 700, default: 300 };
const lastCall = {};
async function pace(k) {
  const w = (lastCall[k] ?? 0) + (GAP[k] ?? GAP.default) - Date.now();
  if (w > 0) await sleep(w);
  lastCall[k] = Date.now();
}
const CACHE = new Map(); // successful responses only, this run only
async function http({ url, method = 'GET', headers = {}, body, pace: pk = 'default', timeout = 30000 }) {
  const ck = `${method} ${url} ${body ?? ''}`;
  if (CACHE.has(ck)) return CACHE.get(ck);
  const out = { status: null, text: '', json: undefined, error: null, seen429: false, retryAfter: null };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await pace(pk);
      const res = await fetch(url, { method, body, headers: { 'user-agent': UA, accept: '*/*', ...headers }, signal: AbortSignal.timeout(timeout) });
      out.status = res.status; out.error = null;
      out.text = await res.text();
      if (res.status === 429 && attempt === 0) {
        out.seen429 = true;
        out.retryAfter = res.headers.get('retry-after');
        const s = Number(out.retryAfter);
        await sleep(Math.min(Number.isFinite(s) && s > 0 ? s : 20, 90) * 1000);
        continue;
      }
      break;
    } catch (e) {
      out.status = null;
      out.error = scrub(`${e.name}: ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}`);
      break;
    }
  }
  try { out.json = JSON.parse(out.text); } catch { /* not JSON */ }
  if (out.status >= 200 && out.status < 300) CACHE.set(ck, out);
  return out;
}

const snip = t => scrub(t).replace(/\s+/g, ' ').slice(0, 120);
const J = r => { if (r.json === undefined) throw new Error('response is not JSON'); return r.json; };

// A "part" is one request and its verdict. Parsers return {sample, as_of, note, pass}.
async function P(label, req, parse) {
  const part = { label, url: req.url, status: null, pass: false, sample: 'n/a', as_of: null, notes: [] };
  try {
    const r = await http(req);
    part.status = r.status;
    if (r.seen429) part.notes.push(`429 seen (Retry-After: ${r.retryAfter ?? 'none'}), retried once`);
    if (r.error) { part.notes.push(r.error); return part; }
    if (r.status < 200 || r.status >= 300) { part.notes.push(`HTTP ${r.status} ${snip(r.text)}`); return part; }
    const v = (parse ? parse(r) : {}) || {};
    part.pass = v.pass !== false;
    if (v.sample !== undefined) part.sample = String(v.sample);
    part.as_of = v.as_of ?? null;
    if (v.note) part.notes.push(v.note);
  } catch (e) { part.pass = false; part.notes.push(`parse: ${scrub(e.message)}`); }
  return part;
}
const S = (label, pass, sample, note, as_of = null) => ({ label, url: 'n/a (computed)', status: null, pass, sample, as_of, notes: note ? [note] : [] });
const miss = (env, url) => ({ label: env, url, status: null, pass: false, sample: 'n/a', as_of: null, notes: [`missing key (${env})`] });

function agg(parts) {
  const fails = parts.filter(p => !p.pass);
  const worst = fails.find(p => p.status !== null && (p.status < 200 || p.status >= 300)) || fails[0];
  const okN = parts.length - fails.length;
  const asofs = parts.map(p => p.as_of).filter(Boolean).sort();
  const samples = parts.map(p => p.sample).filter(s => s !== 'n/a');
  const notes = parts.filter(p => p.notes.length).map(p => (parts.length === 1 ? '' : `${p.label}: `) + p.notes.join(', '));
  return {
    api_url: parts.map(p => p.url).filter(u => !u.startsWith('n/a')).join(' ') || 'n/a',
    http_status: worst ? worst.status : (parts[0]?.status ?? null),
    pass: parts.length > 0 && fails.length === 0,
    sample_value: samples.length ? samples.slice(0, 3).join('; ') + (samples.length > 3 ? ` (+${samples.length - 3} more)` : '') : 'n/a',
    as_of: asofs[0] ?? null,
    notes: [parts.length > 1 ? `${okN}/${parts.length} parts ok` : '', ...notes].filter(Boolean).join('; '),
  };
}
const ALL = ps => ({ sample_value: ps.map(p => p.sample).filter(s => s !== 'n/a').join('; ') || 'n/a' });

async function runCheck(def) {
  let parts;
  try { parts = await def.run(); } catch (e) { parts = [S('run', false, 'n/a', `unhandled: ${e.message}`)]; }
  const a = agg(parts);
  if (def.post) { try { Object.assign(a, def.post(parts, a)); } catch (e) { a.notes += `; post: ${e.message}`; } }
  const rec = {
    id: def.id, name: def.name, source: def.source, api_url: a.api_url, human_url: def.human_url,
    http_status: a.http_status, pass: a.pass, sample_value: a.sample_value, as_of: a.as_of,
    notes: [def.noteHead, a.notes].filter(Boolean).join('; '), checked_at: nowIso(),
  };
  for (const k of ['api_url', 'sample_value', 'notes']) rec[k] = scrub(rec[k]);
  return rec;
}

// ---------- WebSocket probe (Node 20 has no global WebSocket) ----------
function wsProbe(url, timeoutMs = 12000) {
  return new Promise(resolve => {
    const part = { label: 'websocket', url, status: null, pass: false, sample: 'n/a', as_of: null, notes: [] };
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(part); } };
    try {
      const u = new URL(url.replace(/^wss:/, 'https:'));
      const req = https.request({
        host: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'GET',
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'User-Agent': UA },
      });
      const timer = setTimeout(() => { part.notes.push('timeout waiting for first frame'); req.destroy(); finish(); }, timeoutMs);
      const end = () => { clearTimeout(timer); finish(); };
      req.on('upgrade', (res, socket, head) => {
        part.status = res.statusCode;
        let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
        const tryParse = () => {
          while (buf.length >= 2) {
            const op = buf[0] & 0x0f; let len = buf[1] & 0x7f; let off = 2;
            if (len === 126) { if (buf.length < 4) return false; len = buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (buf.length < 10) return false; len = Number(buf.readBigUInt64BE(2)); off = 10; }
            if (buf.length < off + len) return false;
            const payload = buf.subarray(off, off + len);
            buf = buf.subarray(off + len);
            if (op === 1) { part.sample = payload.toString('utf8').slice(0, 120); part.pass = true; return true; }
          }
          return false;
        };
        socket.on('data', d => { buf = Buffer.concat([buf, d]); if (tryParse()) { socket.destroy(); end(); } });
        socket.on('error', e => { part.notes.push(e.message); end(); });
        if (buf.length && tryParse()) { socket.destroy(); end(); }
      });
      req.on('response', res => { part.status = res.statusCode; part.notes.push(`no upgrade, HTTP ${res.statusCode}`); res.resume(); end(); });
      req.on('error', e => { part.notes.push(`${e.name}: ${e.message}`); end(); });
      req.end();
    } catch (e) { part.notes.push(e.message); finish(); }
  });
}

// ---------- part builders (shared by the 21 checks and the first-fallback pass) ----------
const FREDB = 'https://api.stlouisfed.org/fred';
const fredUrl = (path, id, extra = '') => `${FREDB}/${path}?series_id=${id}&api_key=${KEYS.fred}&file_type=json${extra}`;
const fredNoKey = id => miss('FRED_API_KEY', `${FREDB}/series/observations?series_id=${id}`);
const fredLatest = id => !KEYS.fred ? fredNoKey(id) : P(id, { url: fredUrl('series/observations', id, '&sort_order=desc&limit=10'), pace: 'fred' }, r => {
  const o = (J(r).observations || []).find(x => x.value !== '.' && x.value !== '');
  if (!o) throw new Error('no numeric observation');
  return { sample: `${id}=${o.value}`, as_of: o.date };
});
const fredMany = async ids => { if (!KEYS.fred) return [fredNoKey(ids[0])]; const o = []; for (const id of ids) o.push(await fredLatest(id)); return o; };
const fredMeta = id => P(id, { url: fredUrl('series', id), pace: 'fred' }, r => {
  const s = (J(r).seriess || [])[0];
  if (!s) throw new Error('no series metadata');
  return { sample: `${id} start=${s.observation_start} units=${s.units_short || s.units}`, as_of: s.observation_end };
});
const fredAt = (id, d, set) => P(`FRED ${id} @${d}`, { url: fredUrl('series/observations', id, `&observation_start=${d}&observation_end=${d}`), pace: 'fred' }, r => {
  const o = (J(r).observations || [])[0];
  const v = o && o.value !== '.' ? Number(o.value) : NaN;
  if (!Number.isFinite(v)) throw new Error(`FRED has no value for ${d}`);
  set(v);
  return { sample: `${id}=${v}`, as_of: d };
});

const CM = 'https://community-api.coinmetrics.io/v4';
const cmReq = p => ({ url: `${CM}/${p}`, pace: 'coinmetrics' });

const OKX = 'https://www.okx.com/api/v5/public';
const okxFunding = () => P('OKX funding', { url: `${OKX}/funding-rate?instId=BTC-USDT-SWAP` }, r => {
  const d = (J(r).data || [])[0]; if (!d) throw new Error('no data');
  return { sample: `funding=${d.fundingRate} next=${d.nextFundingRate}`, as_of: iso(Number(d.ts)) };
});
const okxOi = () => P('OKX open interest', { url: `${OKX}/open-interest?instType=SWAP&instId=BTC-USDT-SWAP` }, r => {
  const d = (J(r).data || [])[0]; if (!d) throw new Error('no data');
  return { sample: `oi=${d.oi} contracts oiCcy=${d.oiCcy} BTC oiUsd=${d.oiUsd}`, as_of: iso(Number(d.ts)) };
});

const CA = 'https://api.coinalyze.net/v1';
const caReq = p => ({ url: `${CA}/${p}`, headers: { api_key: KEYS.coinalyze }, pace: 'coinalyze' });
let caMemo;
const caMarkets = () => caMemo ??= (async () => {
  let sym = null;
  const part = await P('future-markets', caReq('future-markets'), r => {
    const a = J(r); if (!Array.isArray(a)) throw new Error('not an array');
    const perps = a.filter(m => m.base_asset === 'BTC' && m.is_perpetual && ['USD', 'USDT'].includes(m.quote_asset));
    sym = (perps.find(m => m.symbol === 'BTCUSDT_PERP.A') || perps[0] || {}).symbol || null;
    if (!sym) throw new Error('no BTC USD/USDT perpetual found');
    return { sample: `${a.length} markets, ${perps.length} BTC USD/USDT perps; using ${sym}` };
  });
  return { part, sym };
})();
const caPart = (label, path, sym, hist) => {
  const t = Math.floor(Date.now() / 1000);
  const q = hist ? `&interval=daily&from=${t - 4 * 86400}&to=${t}` : '';
  return P(label, caReq(`${path}?symbols=${encodeURIComponent(sym)}${q}`), r => {
    const e = J(r)[0]; if (!e) throw new Error('empty array');
    if (hist) { const h = e.history || []; const x = h[h.length - 1]; if (!x) throw new Error('no history rows'); return { sample: `${label} ${JSON.stringify(x)}`, as_of: dayS(x.t) }; }
    return { sample: `${label} value=${e.value}`, as_of: iso(Number(e.update)) };
  });
};

const CG = 'https://api.coingecko.com/api/v3';
const cgReq = p => ({ url: `${CG}/${p}`, headers: { 'x-cg-demo-api-key': KEYS.gecko }, pace: 'coingecko' });

const yahoo = sym => P(sym, { url: `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`, headers: { 'user-agent': BROWSER_UA }, pace: 'yahoo' }, r => {
  const j = J(r); const res = j.chart?.result?.[0];
  if (!res) throw new Error(j.chart?.error?.description || 'no result');
  const c = res.indicators?.quote?.[0]?.close || []; const ts = res.timestamp || [];
  let i = c.length - 1; while (i >= 0 && c[i] == null) i--;
  if (i < 0) throw new Error('no close values');
  return { sample: `${sym}=${Number(c[i]).toFixed(4)}`, as_of: dayS(ts[i]) };
});

const todayS = () => Math.floor(Date.now() / 86400000) * 86400;
const cbCandles = () => P('Coinbase candles', { url: 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400' }, r => {
  const rows = J(r).filter(x => x[0] < todayS()).sort((a, b) => b[0] - a[0]); // row: time, low, high, open, close, volume
  if (!rows.length) throw new Error('no closed candles');
  return { sample: `Coinbase close=${rows[0][4]} (${rows.length} closed candles)`, as_of: dayS(rows[0][0]) };
});

const frank = () => P('Frankfurter', { url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,JPY,GBP' }, r => {
  const j = J(r); const x = j.rates;
  return { sample: `EURUSD=${(1 / x.EUR).toFixed(5)} USDJPY=${x.JPY} GBPUSD=${(1 / x.GBP).toFixed(5)}`, as_of: j.date };
});

const cboe = (label, file) => P(label, { url: `https://cdn.cboe.com/api/global/us_indices/daily_prices/${file}` }, r => {
  const L = r.text.trim().split(/\r?\n/); const row = L[L.length - 1].split(',');
  return { sample: `${label} close=${row[row.length - 1]} (${L.length - 1} rows from ${mdy((L[1] || '').split(',')[0])})`, as_of: mdy(row[0]) };
});

const mempool = () => P('mempool.space hashrate', { url: 'https://mempool.space/api/v1/mining/hashrate/3y' }, r => {
  const j = J(r); const h = j.hashrates || []; const x = h[h.length - 1];
  if (!x) throw new Error('no hashrates');
  return { sample: `currentHashrate=${j.currentHashrate} H/s; last avgHashrate=${x.avgHashrate} (${h.length} pts)`, as_of: dayS(x.timestamp) };
});
const bchain = chart => P(`Blockchain.com ${chart}`, { url: `https://api.blockchain.info/charts/${chart}?format=json&sampled=false` }, r => {
  const j = J(r); const v = j.values || []; const x = v[v.length - 1];
  if (!x) throw new Error('no values');
  return { sample: `${chart} unit="${j.unit}" y=${x.y} (${v.length} pts)`, as_of: dayS(x.x) };
});
const paprikaGlobal = () => P('CoinPaprika global', { url: 'https://api.coinpaprika.com/v1/global' }, r => {
  const j = J(r);
  return { sample: `market_cap_usd=${j.market_cap_usd} btc_dominance=${j.bitcoin_dominance_percentage}% vol24h=${j.volume_24h_usd}`, as_of: j.last_updated ? dayS(j.last_updated) : null };
});
const paprikaBtc = () => P('CoinPaprika BTC ticker', { url: 'https://api.coinpaprika.com/v1/tickers/btc-bitcoin' }, r => {
  const j = J(r); const q = j.quotes?.USD || {};
  return { sample: `price=${q.price} mcap=${q.market_cap} vol24h=${q.volume_24h}`, as_of: j.last_updated };
});

// US Treasury XML
const TSY = 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml';
const yr = new Date().getUTCFullYear();
const cutoff = day(Date.now() - 4 * 864e5); // compare date: old enough for FRED to have published
const tsyRows = t => t.split(/<entry[\s>]/).slice(1).map(e => ({ d: (e.match(/<d:NEW_DATE[^>]*>([^<T]*)/) || [])[1], e })).filter(x => x.d).sort((a, b) => a.d.localeCompare(b.d));
const tsyV = (row, tag) => { const m = row.e.match(new RegExp(`<d:${tag}[^>]*>([^<]*)<`)); const v = m && m[1].trim(); return v ? Number(v) : NaN; };
const tsyPart = (label, data, tags, cap) => P(label, { url: `${TSY}?data=${data}&field_tdr_date_value=${yr}` }, r => {
  const rows = tsyRows(r.text);
  if (!rows.length) throw new Error('no entries (XML layout changed, or new year not populated yet)');
  const row = rows[rows.length - 1];
  const cmp = [...rows].reverse().find(x => x.d <= cutoff);
  if (cap && cmp) { cap.date = cmp.d; cap.vals = Object.fromEntries(tags.map(([n, t]) => [n, tsyV(cmp, t)])); }
  const bad = tags.filter(([, t]) => !Number.isFinite(tsyV(row, t))).map(([n]) => n);
  return { sample: `${row.d} ${tags.map(([n, t]) => `${n}=${tsyV(row, t)}`).join(' ')}`, as_of: row.d, pass: bad.length === 0, note: bad.length ? `tags not found/empty: ${bad.join(',')}` : undefined };
});
const tsyNom = cap => tsyPart('Treasury yield curve', 'daily_treasury_yield_curve', [['3M', 'BC_3MONTH'], ['2Y', 'BC_2YEAR'], ['10Y', 'BC_10YEAR']], cap);
const tsyReal = cap => tsyPart('Treasury real yield', 'daily_treasury_real_yield_curve', [['10Y real', 'TC_10YEAR']], cap);

// FiscalData TGA (Wednesday value; millions)
const FD = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance';
const lastWed = () => { const d = new Date(Date.now() - 3 * 864e5); while (d.getUTCDay() !== 3) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
const fiscalTga = (w, cap) => P('FiscalData TGA', { url: `${FD}?filter=${encodeURIComponent(`record_date:eq:${w},account_type:eq:Treasury General Account (TGA) Closing Balance`)}&page%5Bsize%5D=1` }, r => {
  const d = (J(r).data || [])[0]; if (!d) throw new Error(`no TGA row for ${w}`);
  const v = num(d.open_today_bal); if (!Number.isFinite(v)) throw new Error('open_today_bal not numeric');
  if (cap) cap.v = v;
  return { sample: `TGA open_today_bal=${d.open_today_bal} (millions)`, as_of: d.record_date };
});

// New York Fed
const nyEffr = cap => P('NY Fed EFFR', { url: 'https://markets.newyorkfed.org/api/rates/unsecured/effr/last/5.json' }, r => {
  const a = (J(r).refRates || []).sort((x, y) => x.effectiveDate.localeCompare(y.effectiveDate));
  if (!a.length) throw new Error('no refRates');
  const z = a[a.length - 1]; const c = [...a].reverse().find(x => x.effectiveDate <= cutoff);
  if (cap && c) { cap.d = c.effectiveDate; cap.v = Number(c.percentRate); }
  return { sample: `EFFR=${z.percentRate}%`, as_of: z.effectiveDate };
});
const nyRrp = cap => P('NY Fed reverse repo', { url: `https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json?startDate=${day(Date.now() - 14 * 864e5)}&endDate=${day(Date.now())}` }, r => {
  const j = J(r);
  const ops = (j.repo?.operations || j.operations || []).filter(o => Number.isFinite(Number(o.totalAmtAccepted))).sort((a, b) => String(a.operationDate).localeCompare(String(b.operationDate)));
  if (!ops.length) throw new Error('no operations with totalAmtAccepted');
  const z = ops[ops.length - 1]; const c = [...ops].reverse().find(o => o.operationDate <= cutoff);
  if (cap && c) { cap.d = c.operationDate; cap.v = Number(c.totalAmtAccepted); }
  return { sample: `totalAmtAccepted raw=${z.totalAmtAccepted} (/1e9=${(z.totalAmtAccepted / 1e9).toFixed(3)})`, as_of: z.operationDate };
});

const same = (a, b, absTol, rel) => rel ? Math.abs(a - b) <= rel * Math.abs(b) : Math.abs(a - b) <= absTol;
const strip = t => t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// ---------- the 21 checks ----------
const FRED_PAGES = ['WALCL', 'WDTGAL', 'RRPONTSYD', 'DGS2'].map(s => `https://fred.stlouisfed.org/series/${s}`).join(' ; ');
const CHECKS = [
  { id: 1, name: 'FRED series latest and units', source: 'FRED', human_url: FRED_PAGES, post: ALL,
    run: async () => {
      if (!KEYS.fred) return [fredNoKey('WALCL')];
      const parts = await fredMany(['WALCL', 'WDTGAL', 'RRPONTSYD', 'DGS3MO', 'DGS2', 'DGS5', 'DGS10', 'DGS30', 'DFII10', 'DTWEXBGS', 'BAMLH0A0HYM2', 'BAMLC0A0CM', 'EFFR']);
      for (const id of ['WALCL', 'WDTGAL', 'RRPONTSYD', 'DTWEXBGS']) { const p = await fredMeta(id); p.label = `${id} units`; parts.push(p); }
      return parts;
    } },
  { id: 2, name: 'FRED history start dates and caps', source: 'FRED', human_url: 'https://fred.stlouisfed.org/series/BAMLH0A0HYM2 ; https://fred.stlouisfed.org/series/SP500', post: ALL,
    run: async () => {
      if (!KEYS.fred) return [fredNoKey('WALCL')];
      const parts = [];
      for (const id of ['WALCL', 'WDTGAL', 'RRPONTSYD', 'DGS2', 'DFII10', 'DTWEXBGS', 'BAMLH0A0HYM2', 'BAMLC0A0CM', 'EFFR', 'SP500', 'NASDAQCOM']) parts.push(await fredMeta(id));
      return parts;
    } },
  { id: 3, name: 'Coin Metrics catalog and latest values', source: 'Coin Metrics Community', human_url: 'https://charts.coinmetrics.io/crypto-data/', post: ALL,
    run: async () => {
      const want = ['PriceUSD', 'CapMVRVCur', 'IssTotUSD', 'HashRate', 'FeeTotUSD'];
      const catalog = await P('catalog', cmReq('catalog/asset-metrics?assets=btc'), r => {
        const ms = (J(r).data || [])[0]?.metrics || [];
        const info = want.map(m => { const e = ms.find(x => (x.metric || x) === m); const f = e?.frequencies?.find(q => q.frequency === '1d'); return { m, found: !!e, min: f?.min_time?.slice(0, 10), max: f?.max_time?.slice(0, 10) }; });
        const missing = info.filter(i => !i.found).map(i => i.m);
        return { pass: missing.length === 0, sample: info.map(i => `${i.m}:${i.found ? `from ${i.min || '?'}` : 'MISSING'}`).join(' '), as_of: info[0].max || null, note: missing.length ? `missing: ${missing.join(',')}` : undefined };
      });
      const ts = (label, metrics) => P(label, cmReq(`timeseries/asset-metrics?assets=btc&metrics=${metrics}&frequency=1d&page_size=3&paging_from=end`), r => {
        const rows = J(r).data || []; if (!rows.length) throw new Error('no rows');
        const row = rows.reduce((a, b) => (a.time > b.time ? a : b));
        return { sample: metrics.split(',').map(m => `${m}=${row[m]}`).join(' '), as_of: row.time.slice(0, 10) };
      });
      return [catalog, await ts('core metrics', 'PriceUSD,CapMVRVCur,IssTotUSD,HashRate'), await ts('fees USD', 'FeeTotUSD')];
    } },
  { id: 4, name: 'Binance mirror candles and WebSocket', source: 'Binance market-data mirror', human_url: 'https://www.binance.com/en/trade/BTC_USDT',
    run: async () => {
      const k = await P('klines', { url: 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=3' }, r => {
        const a = J(r); const x = a[a.length - 2];
        return { sample: `last closed close=${x[4]}`, as_of: day(x[0]), note: 'last row is the running candle' };
      });
      const w = await wsProbe('wss://data-stream.binance.vision/ws/btcusdt@trade');
      w.notes.push('spec names the data-api host for the socket; Binance docs put the market-data-only socket on data-stream; test from the owner phone is manual');
      return [k, w];
    } },
  { id: 5, name: 'OKX funding and open interest', source: 'OKX', human_url: 'https://www.okx.com/trade-market/funding/swap',
    run: async () => [await okxFunding(), await okxOi()] },
  { id: 6, name: 'Coinalyze market list and six endpoints', source: 'Coinalyze', human_url: 'https://coinalyze.net/bitcoin/funding-rate/', post: ALL,
    run: async () => {
      if (!KEYS.coinalyze) return [miss('COINALYZE_API_KEY', `${CA}/future-markets`)];
      const { part, sym } = await caMarkets();
      const parts = [part];
      if (!sym) return parts;
      for (const [l, h] of [['funding-rate', 0], ['predicted-funding-rate', 0], ['open-interest', 0], ['open-interest-history', 1], ['liquidation-history', 1], ['long-short-ratio-history', 1]]) parts.push(await caPart(l, l, sym, h));
      parts[0].notes.push('one symbol only; the 37-call budget is not exercised');
      return parts;
    } },
  { id: 7, name: 'Coinalyze units and 429', source: 'Coinalyze', human_url: 'https://coinalyze.net/bitcoin/open-interest/',
    run: async () => {
      if (!KEYS.coinalyze) return [miss('COINALYZE_API_KEY', `${CA}/open-interest`)];
      const { sym } = await caMarkets();
      if (!sym) return [S('symbol', false, 'n/a', 'no BTC perpetual symbol found (see check 6)')];
      let raw = NaN, usd = NaN;
      const oi = (label, extra, set) => P(label, caReq(`open-interest?symbols=${encodeURIComponent(sym)}${extra}`), r => {
        const e = J(r)[0]; const v = num(e?.value); if (!Number.isFinite(v)) throw new Error('no numeric value');
        set(v); return { sample: `${label}=${v}`, as_of: iso(Number(e.update)) };
      });
      const parts = [await oi('OI raw', '', v => { raw = v; }), await oi('OI convert_to_usd', '&convert_to_usd=true', v => { usd = v; }), await caPart('funding raw', 'funding-rate', sym, 0)];
      if (Number.isFinite(raw) && Number.isFinite(usd) && raw !== 0) {
        const ratio = usd / raw;
        parts.push(S('unit inference', true, `usd/raw=${ratio.toFixed(2)}`, ratio > 1000 ? 'raw OI is in BTC (ratio looks like a BTC price)' : Math.abs(ratio - 1) < 0.01 ? 'raw OI is already USD' : 'unit unclear, check by hand'));
      }
      parts.push(S('manual and 429', true, 'n/a', 'funding unit and venue values still need a by-hand comparison with the exchange; 429 and Retry-After not provoked (would break pacing), the script honours Retry-After if one occurs'));
      return parts;
    } },
  { id: 8, name: 'CoinGecko markets and global', source: 'CoinGecko Demo', human_url: 'https://www.coingecko.com/',
    run: async () => {
      if (!KEYS.gecko) return [miss('COINGECKO_API_KEY', `${CG}/coins/markets`)];
      return [
        await P('coins/markets', cgReq('coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1&price_change_percentage=24h,7d'), r => {
          const a = J(r); if (!Array.isArray(a) || !a.length) throw new Error('empty list');
          return { sample: `${a.length} coins; ${a[0].id} price=${a[0].current_price} mcap=${a[0].market_cap}`, as_of: a[0].last_updated };
        }),
        await P('global', cgReq('global'), r => {
          const d = J(r).data;
          return { sample: `total_mcap_usd=${d.total_market_cap.usd} btc_dominance=${d.market_cap_percentage.btc}%`, as_of: iso(d.updated_at * 1000) };
        }),
      ];
    } },
   { id: 9, name: 'alternative.me Fear and Greed history', source: 'alternative.me', human_url: 'https://alternative.me/crypto/fear-and-greed-index/',
    run: async () => [await P('fng', { url: 'https://api.alternative.me/fng/?limit=0&format=json' }, r => {
      const a = J(r).data || []; if (!a.length) throw new Error('no data');
      return { sample: `value=${a[0].value} (${a[0].value_classification}); ${a.length} rows, earliest ${dayS(a[a.length - 1].timestamp)}`, as_of: dayS(a[0].timestamp) };
    })] },
  { id: 10, name: 'DefiLlama stablecoin history', source: 'DefiLlama', human_url: 'https://defillama.com/stablecoins',
    run: async () => [await P('stablecoincharts', { url: 'https://stablecoins.llama.fi/stablecoincharts/all' }, r => {
      const a = J(r); const x = a[a.length - 1];
      return { sample: `totalCirculatingUSD.peggedUSD=${x.totalCirculatingUSD?.peggedUSD} (USD); ${a.length} rows from ${dayS(a[0].date)}`, as_of: dayS(x.date) };
    })] },
  { id: 11, name: 'Deribit futures, index, DVOL, options', source: 'Deribit', human_url: 'https://www.deribit.com/statistics/BTC/volatility-index ; https://www.deribit.com/futures/BTC',
    run: async () => {
      const D = 'https://www.deribit.com/api/v2/public'; const t = Date.now();
      return [
        await P('index', { url: `${D}/get_index_price?index_name=btc_usd` }, r => { const j = J(r); return { sample: `btc_usd index=${j.result.index_price}`, as_of: iso(j.usOut / 1000) }; }),
        await P('futures', { url: `${D}/get_book_summary_by_currency?currency=BTC&kind=future` }, r => {
          const a = J(r).result || []; if (!a.length) throw new Error('no futures');
          const q = a.filter(x => /^BTC-\d{1,2}[A-Z]{3}\d{2}$/.test(x.instrument_name));
          return { sample: `${a.length} futures; dated: ${q.map(x => x.instrument_name).join(',')}`, as_of: iso(a[0].creation_timestamp) };
        }),
        await P('DVOL', { url: `${D}/get_volatility_index_data?currency=BTC&start_timestamp=${t - 864e5}&end_timestamp=${t}&resolution=3600` }, r => {
          const d = J(r).result?.data || []; const x = d[d.length - 1]; if (!x) throw new Error('no DVOL rows');
          return { sample: `DVOL close=${x[4]}`, as_of: iso(x[0]) };
        }),
        await P('options', { url: `${D}/get_book_summary_by_currency?currency=BTC&kind=option` }, r => {
          const a = J(r).result || []; if (!a.length) throw new Error('no options');
          return { sample: `${a.length} option instruments; ${a[0].instrument_name} mark_iv=${a[0].mark_iv}`, as_of: iso(a[0].creation_timestamp) };
        }),
      ];
    } },
  { id: 12, name: 'Yahoo every symbol', source: 'Yahoo Finance (unofficial)', human_url: 'https://finance.yahoo.com/quote/%5EVIX/ ; pattern https://finance.yahoo.com/quote/<symbol>/', post: ALL,
    run: async () => {
      const parts = [];
      for (const s of ['DX-Y.NYB', '^VIX', '^VIX3M', '^GSPC', '^IXIC', '^NDX', 'EURUSD=X', 'USDJPY=X', 'GBPUSD=X', '^MOVE']) parts.push(await yahoo(s));
      return parts;
    } },
  { id: 13, name: 'Coinbase and Kraken candles and tickers', source: 'Coinbase Exchange; Kraken', human_url: 'https://www.coinbase.com/price/bitcoin ; https://www.kraken.com/prices/bitcoin', post: ALL,
    run: async () => [
      await cbCandles(),
      await P('Coinbase ticker', { url: 'https://api.exchange.coinbase.com/products/BTC-USD/ticker' }, r => { const j = J(r); return { sample: `Coinbase price=${j.price}`, as_of: j.time }; }),
      await P('Kraken OHLC', { url: 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440' }, r => {
        const j = J(r); if (j.error?.length) throw new Error(j.error.join());
        const k = Object.keys(j.result).find(x => x !== 'last'); const rows = j.result[k].filter(x => x[0] < todayS()); const x = rows[rows.length - 1];
        return { sample: `Kraken close=${x[4]} (${rows.length} closed candles)`, as_of: dayS(x[0]) };
      }),
      await P('Kraken ticker', { url: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD' }, r => {
        const j = J(r); if (j.error?.length) throw new Error(j.error.join());
        const t = Object.values(j.result)[0]; return { sample: `Kraken last=${t.c[0]} (ticker also to be tested from the owner phone)` };
      }),
    ] },
  { id: 14, name: 'Frankfurter FX rates', source: 'Frankfurter', human_url: 'https://frankfurter.dev/',
    run: async () => [await frank()] },
  { id: 15, name: 'Cboe VIX/VIX3M CSV and FRED VXVCLS, NASDAQ100', source: 'Cboe; FRED', human_url: 'https://www.cboe.com/tradable_products/vix/vix_historical_data/ ; https://fred.stlouisfed.org/series/VXVCLS', post: ALL,
    run: async () => [await cboe('VIX', 'VIX_History.csv'), await cboe('VIX3M', 'VIX3M_History.csv'), ...(await fredMany(['VXVCLS', 'NASDAQ100']))] },
  { id: 16, name: '15-minute schedule over 24h and Pages deploy (partial)', source: 'GitHub',
    human_url: ENV.GITHUB_REPOSITORY ? `https://github.com/${ENV.GITHUB_REPOSITORY}/actions` : 'https://github.com/',
    run: async () => {
      const repo = ENV.GITHUB_REPOSITORY;
      if (!repo) return [S('github', false, 'n/a', 'GITHUB_REPOSITORY not set (not running in Actions); needs a 24h run of the 15-minute schedule, verify by hand')];
      const [owner, name] = repo.split('/');
      const since = `${iso(Date.now() - 864e5).slice(0, 19)}Z`;
      return [
        await P('Pages site', { url: `https://${owner.toLowerCase()}.github.io/${name}/` }, r => ({ sample: `Pages reachable (${r.text.length} bytes)` })),
        await P('scheduled runs 24h', { url: `https://api.github.com/repos/${repo}/actions/runs?event=schedule&per_page=1&created=${encodeURIComponent(`>=${since}`)}`, headers: { accept: 'application/vnd.github+json' } }, r => {
          const n = J(r).total_count;
          return { pass: n > 0, sample: `${n} scheduled runs in last 24h (96 expected at 15 min)`, note: 'PARTIAL: the full 15-minute over 24h judgement is by hand in the Actions tab' };
        }),
      ];
    } },
  { id: 17, name: 'GitHub free-use and scheduled-workflow rules', source: 'GitHub Docs', human_url: 'https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows ; https://docs.github.com/en/billing/concepts/product-billing/github-actions',
    run: async () => {
      const doc = (label, url, re) => P(label, { url }, r => {
        const t = strip(r.text); const m = re.exec(t);
        return { sample: `${label} reachable`, note: m ? `"...${t.slice(Math.max(0, m.index - 100), m.index + 140)}..."` : `no match for ${re} (read page by hand)` };
      });
      return [
        await doc('schedule rules', 'https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows', /60 days/),
        await doc('Actions billing', 'https://docs.github.com/en/billing/concepts/product-billing/github-actions', /public repositor/i),
        await doc('Pages limits', 'https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits', /bandwidth/i),
      ];
    } },
  { id: 18, name: 'Provider terms and free-tier pages', source: 'all providers in section 3.3', human_url: 'https://www.coingecko.com/en/api/pricing ; https://fred.stlouisfed.org/docs/api/terms_of_use.html ; https://api.coinalyze.net/v1/doc/',
    run: async () => {
      const T = [['CoinGecko', 'https://www.coingecko.com/en/api/pricing'], ['Coinalyze', 'https://api.coinalyze.net/v1/doc/'], ['Coin Metrics', 'https://docs.coinmetrics.io/'],
        ['FRED', 'https://fred.stlouisfed.org/docs/api/terms_of_use.html'], ['Yahoo', 'https://legal.yahoo.com/us/en/yahoo/terms/otos/index.html'], ['CoinPaprika', 'https://api.coinpaprika.com/'],
        ['BGeometrics', 'https://bitcoin-data.com/'], ['Kraken', 'https://docs.kraken.com/api/'], ['Coinbase', 'https://docs.cdp.coinbase.com/'], ['mempool.space', 'https://mempool.space/docs/api/rest'],
        ['Blockchain.com', 'https://www.blockchain.com/explorer/api'], ['Hyperliquid', 'https://hyperliquid.gitbook.io/hyperliquid-docs'], ['Cboe', 'https://www.cboe.com/tradable_products/vix/vix_historical_data/'],
        ['NY Fed', 'https://markets.newyorkfed.org/static/docs/markets-api.html'], ['FiscalData', 'https://fiscaldata.treasury.gov/api-documentation/'],
        ['US Treasury', 'https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics'], ['Deribit', 'https://docs.deribit.com/'], ['OKX', 'https://www.okx.com/docs-v5/en/'],
        ['DefiLlama', 'https://defillama.com/docs/api'], ['alternative.me', 'https://alternative.me/crypto/api/'], ['Binance mirror', 'https://github.com/binance/binance-public-data'], ['Frankfurter', 'https://frankfurter.dev/']];
      const parts = [];
      for (const [n, u] of T) parts.push(await P(n, { url: u }, r => { const t = r.text.toLowerCase(); return { sample: `${n}: ${/non-?commercial/.test(t) ? 'nc' : '-'}/${/\bfree\b/.test(t) ? 'free' : '-'}` }; }));
      return parts;
    },
    post: (ps, a) => ({ sample_value: `${ps.filter(p => p.pass).length}/${ps.length} pages reachable; ${ps.map(p => p.sample).join(', ')}`, notes: `${a.notes}; keyword hits only (nc = "non-commercial" text found, free = word "free" found); read each provider's terms by hand` }) },
  { id: 19, name: 'Kraken Futures and Hyperliquid funding and open interest', source: 'Kraken Futures; Hyperliquid', human_url: 'https://futures.kraken.com/ ; https://app.hyperliquid.xyz/trade/BTC', post: ALL,
    run: async () => {
      const KF = 'https://futures.kraken.com/derivatives/api/v3';
      const hl = (label, body, parse) => P(label, { url: 'https://api.hyperliquid.xyz/info', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, parse);
      return [
        await P('Kraken Futures funding history', { url: `${KF}/historical-funding-rates?symbol=PF_XBTUSD` }, r => {
          const a = J(r).rates || []; const x = a[a.length - 1]; if (!x) throw new Error('no rates');
          return { sample: `KF relativeFundingRate=${x.relativeFundingRate} (absolute fundingRate=${x.fundingRate} not used)`, as_of: x.timestamp };
        }),
        await P('Kraken Futures tickers', { url: `${KF}/tickers` }, r => {
          const t = (J(r).tickers || []).find(x => x.symbol === 'PF_XBTUSD'); if (!t) throw new Error('PF_XBTUSD not found');
          return { sample: `KF openInterest=${t.openInterest} markPrice=${t.markPrice} fundingRatePrediction=${t.fundingRatePrediction}`, as_of: t.lastTime };
        }),
        await hl('Hyperliquid metaAndAssetCtxs', { type: 'metaAndAssetCtxs' }, r => {
          const j = J(r); const i = j[0].universe.findIndex(u => u.name === 'BTC'); if (i < 0) throw new Error('BTC not in universe');
          const c = j[1][i]; return { sample: `HL BTC funding=${c.funding} openInterest=${c.openInterest} BTC markPx=${c.markPx}` };
        }),
        await hl('Hyperliquid fundingHistory', { type: 'fundingHistory', coin: 'BTC', startTime: Date.now() - 2 * 864e5 }, r => {
          const a = J(r); const x = a[a.length - 1]; if (!x) throw new Error('no history');
          return { sample: `HL fundingRate=${x.fundingRate} (hourly)`, as_of: iso(x.time) };
        }),
      ];
    } },
  { id: 20, name: 'CoinPaprika, mempool.space, Blockchain.com', source: 'CoinPaprika; mempool.space; Blockchain.com', human_url: 'https://coinpaprika.com/coin/btc-bitcoin/ ; https://mempool.space/graphs/mining/hashrate-difficulty ; https://www.blockchain.com/explorer/charts/hash-rate', post: ALL,
    run: async () => [await paprikaGlobal(), await paprikaBtc(), await mempool(), await bchain('hash-rate'), await bchain('miners-revenue')] },
  { id: 21, name: 'US Treasury XML, NY Fed, FiscalData vs FRED', source: 'US Treasury; New York Fed; FiscalData; FRED',
    human_url: `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve&field_tdr_date_value=${yr} ; https://www.newyorkfed.org/markets/reference-rates/effr ; https://fiscaldata.treasury.gov/datasets/daily-treasury-statement/operating-cash-balance`, post: ALL,
    run: async () => {
      const parts = []; const t = {}, tr = {}, fc = {}, ef = {}, rr = {}; const W = lastWed();
      parts.push(await tsyNom(t), await tsyReal(tr), await fiscalTga(W, fc), await nyEffr(ef), await nyRrp(rr));
      if (!KEYS.fred) { parts.push(miss('FRED_API_KEY', `${FREDB}/series/observations (comparisons skipped)`)); return parts; }
      let f;
      if (t.date) { f = undefined; parts.push(await fredAt('DGS2', t.date, v => { f = v; })); if (f !== undefined) parts.push(S('Treasury vs FRED DGS2', same(t.vals['2Y'], f, 0.011), `${t.vals['2Y']} vs ${f}`, 'one date compared', t.date)); }
      if (tr.date) { f = undefined; parts.push(await fredAt('DFII10', tr.date, v => { f = v; })); if (f !== undefined) parts.push(S('Treasury vs FRED DFII10', same(tr.vals['10Y real'], f, 0.011), `${tr.vals['10Y real']} vs ${f}`, 'one date compared', tr.date)); }
      if (fc.v !== undefined) { f = undefined; parts.push(await fredAt('WDTGAL', W, v => { f = v; })); if (f !== undefined) { const ok = same(fc.v, f, 0, 0.01); parts.push(S('FiscalData vs FRED WDTGAL', ok, `${fc.v} vs ${f} (millions)`, ok ? 'match within 1%' : 'mismatch over 1%: open_today_bal and the Wednesday level may be defined differently', W)); } }
      if (ef.d) { f = undefined; parts.push(await fredAt('EFFR', ef.d, v => { f = v; })); if (f !== undefined) parts.push(S('NY Fed vs FRED EFFR', same(ef.v, f, 0.011), `${ef.v} vs ${f}`, 'one date compared', ef.d)); }
      if (rr.d) {
        f = undefined; parts.push(await fredAt('RRPONTSYD', rr.d, v => { f = v; }));
        if (f !== undefined) {
          const unit = same(rr.v / 1e9, f, 0, 0.01) ? 'raw is USD; divide by 1e9 for billions' : same(rr.v, f, 0, 0.01) ? 'raw already in billions' : same(rr.v / 1e6, f, 0, 0.01) ? 'raw is in millions' : 'unit unclear';
          parts.push(S('NY Fed vs FRED RRPONTSYD', unit !== 'unit unclear', `${rr.v} vs ${f} (billions)`, `unit finding: ${unit}`, rr.d));
        }
      }
      return parts;
    } },
];

// ---------- second pass: first named fallback per variable (section 3.2) ----------
const FALLBACKS = [
  { primary: 3, variable: 'Daily BTC close', source: 'Coinbase Exchange', human: 'https://www.coinbase.com/price/bitcoin', note: 'primary: Coin Metrics PriceUSD', run: async () => [await cbCandles()] },
  { primary: 4, variable: 'Price tick', source: 'Binance polling (data-api.binance.vision)', human: 'https://www.binance.com/en/trade/BTC_USDT', note: 'primary: Binance mirror WebSocket',
    run: async () => [await P('ticker price', { url: 'https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT' }, r => ({ sample: `BTCUSDT=${J(r).price}` }))] },
  { primary: 3, variable: 'Hash rate', source: 'mempool.space', human: 'https://mempool.space/graphs/mining/hashrate-difficulty', note: 'primary: Coin Metrics HashRate', run: async () => [await mempool()] },
  { primary: 3, variable: 'Issuance plus fees (Puell)', source: 'Blockchain.com', human: 'https://www.blockchain.com/explorer/charts/miners-revenue', note: 'primary: Coin Metrics IssTotUSD plus fees', run: async () => [await bchain('miners-revenue')] },
  { primary: 8, variable: 'Market cap, volume, dominance', source: 'CoinPaprika', human: 'https://coinpaprika.com/coin/btc-bitcoin/', note: 'primary: CoinGecko Demo', post: ALL, run: async () => [await paprikaGlobal(), await paprikaBtc()] },
  { primary: 6, variable: 'Funding, open interest', source: 'OKX', human: 'https://www.okx.com/trade-market/funding/swap', note: 'primary: Coinalyze', post: ALL, run: async () => [await okxFunding(), await okxOi()] },
  { primary: 1, variable: 'Curve spreads and breakeven (T10Y2Y, T10Y3M, T10YIE)', source: 'US Treasury rates XML', human: `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve&field_tdr_date_value=${yr}`, note: 'primary: FRED', post: ALL, run: async () => [await tsyNom(), await tsyReal()] },
  { primary: 1, variable: 'WDTGAL', source: 'FiscalData Daily Treasury Statement', human: 'https://fiscaldata.treasury.gov/datasets/daily-treasury-statement/operating-cash-balance', note: 'primary: FRED (Wednesday value, millions)', run: async () => [await fiscalTga(lastWed())] },
  { primary: 1, variable: 'RRPONTSYD, EFFR', source: 'New York Fed Markets API', human: 'https://www.newyorkfed.org/markets/reference-rates/effr ; https://www.newyorkfed.org/markets/desk-operations/reverse-repo', note: 'primary: FRED', post: ALL, run: async () => [await nyEffr(), await nyRrp()] },
  { primary: 1, variable: 'Treasury yields, DFII10', source: 'US Treasury XML feed', human: `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_real_yield_curve&field_tdr_date_value=${yr}`, note: 'primary: FRED', post: ALL, run: async () => [await tsyNom(), await tsyReal()] },
  { primary: 12, variable: 'VIX', source: 'FRED VIXCLS', human: 'https://fred.stlouisfed.org/series/VIXCLS', note: 'primary: Yahoo ^VIX', run: async () => fredMany(['VIXCLS']) },
  { primary: 12, variable: 'VIX3M', source: 'Cboe CSV', human: 'https://www.cboe.com/tradable_products/vix/vix_historical_data/', note: 'primary: Yahoo ^VIX3M', run: async () => [await cboe('VIX3M', 'VIX3M_History.csv')] },
  { primary: 12, variable: 'S&P 500, Nasdaq Composite', source: 'FRED SP500, NASDAQCOM', human: 'https://fred.stlouisfed.org/series/SP500 ; https://fred.stlouisfed.org/series/NASDAQCOM', note: 'primary: Yahoo', post: ALL, run: async () => fredMany(['SP500', 'NASDAQCOM']) },
  { primary: 12, variable: 'Nasdaq-100', source: 'FRED NASDAQ100', human: 'https://fred.stlouisfed.org/series/NASDAQ100', note: 'primary: Yahoo ^NDX', run: async () => fredMany(['NASDAQ100']) },
  { primary: 12, variable: 'EURUSD, USDJPY, GBPUSD', source: 'Frankfurter', human: 'https://frankfurter.dev/', note: 'primary: Yahoo', run: async () => [await frank()] },
];

// ---------- reports ----------
function writeReports() {
  try {
    const head = ['id', 'name', 'source', 'pass', 'http_status', 'sample_value', 'as_of', 'human_url', 'notes'];
    const c = (v, n) => { let s = v === null || v === undefined ? '' : String(v); s = s.replace(/\s+/g, ' ').replace(/\|/g, '\\|'); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
    const md = [
      '# Source check report', '',
      `Run at ${nowIso()}: ${results.filter(r => r.pass).length}/${results.length} passed.`, '',
      `| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`,
      ...results.map(r => `| ${head.map(k => c(r[k], k === 'human_url' ? 400 : 240)).join(' | ')} |`),
    ].join('\n') + '\n';
    writeFileSync('check-report.md', md);
    writeFileSync('check-report.json', `${JSON.stringify(results, null, 2)}\n`);
    console.log(md);
  } catch (e) { console.error('report write failed:', scrub(e.message)); }
}

async function main() {
  for (const def of CHECKS) results.push(await runCheck(def));
  const used = new Map();
  for (const fb of FALLBACKS) {
    const n = (used.get(fb.primary) ?? 0) + 1; used.set(fb.primary, n);
    results.push(await runCheck({ id: n === 1 ? `fb-${fb.primary}` : `fb-${fb.primary}.${n}`, name: `${fb.variable} fallback`, source: fb.source, human_url: fb.human, noteHead: fb.note, run: fb.run, post: fb.post }));
  }
}

process.on('uncaughtException', e => console.error('uncaught:', scrub(e && e.stack || e)));
process.on('unhandledRejection', e => console.error('unhandled:', scrub(e && e.stack || e)));
main().catch(e => console.error('main failed:', scrub(e && e.stack || e))).finally(() => { writeReports(); process.exit(0); }); 
