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
      for (const id of ['WALCL', 'WDTGAL', 'RRPONTSYD', 'DTWEXBGS']) { const p = await fredMeta(id); p.label = `${id} units`; part
