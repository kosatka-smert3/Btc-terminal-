// fetcher.mjs (Node 20 ESM, zero dependencies)
// Needs one thing beyond the sources.mjs contract: a NON-ENUMERABLE result.raw,
// so restricted levels can be scored but never published (3.5).
//   raw[id] = [{d, t?, v}] oldest first, full history, one source per series (R-05),
//             closed and published periods only; d = UTC day the bar covers;
//             t = ISO or ms, required for intraday btc and oi.
//   raw.basis = {future, index, days}
// Without raw, the signals that need it are unread.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG, scoreSignal, computeVerdict } from './engine.js';
import { fetchAllSources } from './sources.mjs';
import { PARAMS, configHash, evidenceBadge } from './backtest.mjs';

const DAY = 864e5, HOUR = 36e5;
const SCHEMA_VERSION = 3;
const WITHHELD = 'withheld (licence)';
const HORIZONS = [7, 14, 28];
const HISTORY_HEAD = ['date', 'composite', 'label', 'coverage', 'badge'];
const LOG_HEAD = ['date', 'composite', 'label', 'layer_a', 'layer_b', 'layer_c', 'coverage', 'badge',
  'btc_close', 'manual_inputs', 'ret_7d', 'ret_14d', 'ret_28d',
  'outside_count']; // hysteresis state: latest.json does not survive a fresh checkout
const ATTRIBUTION = {
  'Coin Metrics': 'Coin Metrics Community data, CC BY-NC',
  CoinGecko: 'Data provided by CoinGecko',
  CoinPaprika: 'Data from CoinPaprika',
  Coinalyze: 'Source: Coinalyze',
};

const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const cell = x => x === null || x === undefined ? '' : String(x);

// ---------- signal inputs ----------
export function buildInputs(data, nowIso) {
  const { series = {}, raw = {} } = data;
  const usable = id => series[id] && !['unread', 'stale'].includes(series[id].status);
  const rows = id => (usable(id) && Array.isArray(raw[id])) ? raw[id] : [];
  const vals = id => rows(id).map(r => r.v);
  const asOf = id => series[id]?.as_of;
  const one = (id, extra) => ({ now: nowIso, asOf: asOf(id), ...extra });
  const many = (ids, extra) => ({ now: nowIso, asOf: Object.fromEntries(ids.map(i => [i, asOf(i)])), ...extra });

  const walcl = rows('walcl');
  const byDay = id => new Map(rows(id).map(r => [r.d, r.v]));
  const tga = byDay('wdtgal'), rrp = byDay('rrp');
  const weeks = walcl.map(r => ({ walcl: r.v, wdtgal: tga.get(r.d), rrp: rrp.get(r.d) }));

  // Value 24 h before the latest point, within 1 h; otherwise missing (D-04).
  const pair = id => {
    const a = rows(id), last = a.at(-1);
    if (!last) return [];
    const target = new Date(last.t).getTime() - DAY;
    let best, gap = HOUR;
    for (const r of a) {
      const g = Math.abs(new Date(r.t).getTime() - target);
      if (g <= gap) { best = r; gap = g; }
    }
    return [last.v, best?.v];
  };
  const [price, price24hAgo] = pair('btc');
  const [oi, oi24hAgo] = pair('oi');
  const last = id => usable(id) ? series[id].value : undefined;
  const scalar = id => vals(id).at(-1) ?? (series[id]?.derivedOnly ? undefined : last(id));

  const inputs = {
    mvrv: one('mvrv', { value: vals('mvrv').at(-1), history: vals('mvrv') }),
    mayer: one('btc_close', { closes: vals('btc_close') }),
    regime: one('btc_close', { closes: vals('btc_close') }),
    puell: one('revenue', { revenue: vals('revenue') }),
    netliq: { now: nowIso, asOf: walcl.at(-1) && `${walcl.at(-1).d}T00:00:00.000Z`, weeks },
    vix: many(['vix', 'vix3m'], { vix: scalar('vix'), vix3m: scalar('vix3m') }),
    equity_trend: many(['sp500', 'nasdaq'], { sp500: vals('sp500'), nasdaq: vals('nasdaq') }),
    funding: one('funding', { value: scalar('funding'), history: vals('funding') }),
    oi_price: {
      now: nowIso, asOf: { price: asOf('btc'), oi: asOf('oi'), funding: asOf('funding') },
      price, price24hAgo, oi, oi24hAgo, funding: scalar('funding'),
    },
    basis: one('basis', usable('basis') ? { ...raw.basis } : {}),
    fng: one('fng', { value: scalar('fng') }),
    hash_ribbon: one('hashrate', { hashrate: vals('hashrate') }),
  };
  for (const id of ['stablecoins', 'dgs2', 'dfii10', 'dxy', 'hy_oas'])
    inputs[id] = one(id, { series: vals(id) });
  return inputs;
}

const NEEDS = {
  mvrv: ['mvrv'], mayer: ['btc_close'], regime: ['btc_close'], puell: ['revenue'],
  netliq: ['walcl', 'wdtgal', 'rrp'], vix: ['vix', 'vix3m'], equity_trend: ['sp500', 'nasdaq'],
  funding: ['funding'], oi_price: ['btc', 'oi', 'funding'], basis: ['basis'], fng: ['fng'],
  stablecoins: ['stablecoins'], dgs2: ['dgs2'], dfii10: ['dfii10'], dxy: ['dxy'], hy_oas: ['hy_oas'],
};
const VOTING = Object.values(CONFIG.layers).flatMap(c => Object.values(c).flat());

export function scoreAll(data, nowIso) {
  const inputs = buildInputs(data, nowIso);
  const signals = {};
  for (const id of [...VOTING, ...CONFIG.context]) {
    const need = NEEDS[id] ?? [];
    const bad = need.find(s => !data.series[s] || ['unread', 'stale'].includes(data.series[s].status));
    let r = scoreSignal(id, inputs[id]);
    if (bad && !CONFIG.context.includes(id)) {
      r = { score: null, status: 'unread', manual: false,
        reason: data.series[bad]?.reason ?? `${bad}: ${data.series[bad]?.status ?? 'not provided'}` };
    }
    // A range reason quotes the level, which may be restricted.
    if (r.reason && need.some(s => data.series[s]?.derivedOnly))
      r.reason = r.reason.replace(/: -?[\d.e+-]+ out of range/i, ': value out of range');
    signals[id] = VOTING.includes(id) ? { ...r, provisional: CONFIG.provisional } : r;
  }
  return signals;
}

// ---------- validation gate (11.2, R-12) ----------
export async function readValidation(dir) {
  const off = why => ({ validation: null, note: `${why}: all signals provisional, verdict Unvalidated` });
  let v;
  try { v = JSON.parse(await readFile(join(dir, 'validation.json'), 'utf8')); }
  catch (e) { return off(e.code === 'ENOENT' ? 'No validation.json' : 'validation.json is unreadable'); }
  if (!v?.signals || !v.composite_gate) return off('validation.json is incomplete');
  // A result for a different config says nothing about this one.
  if (v.config_hash !== configHash()) return off('validation.json is for another config; rerun the backtest');
  return { validation: v, note: null };
}
export function applyGate(signals, validation) {
  if (!validation) return signals;
  return Object.fromEntries(Object.entries(signals).map(([id, s]) => {
    if (!VOTING.includes(id)) return [id, s];
    const gate = validation.signals[id];
    if (gate?.votes === true) return [id, { ...s, provisional: false }];
    return [id, { ...s, score: null, status: 'context', provisional: false,
      reason: `validation gate: ${gate?.reason ?? 'not evaluated'}` }];
  }));
}

// ---------- forward-log interval (11.3, 11.4) ----------
function ranks(a) {
  const order = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
  const out = new Array(a.length);
  for (let i = 0, j; i < order.length; i = j) {
    for (j = i; j < order.length && order[j][0] === order[i][0];) j++;
    for (let k = i; k < j; k++) out[order[k][1]] = (i + j - 1) / 2;
  }
  return out;
}
function pearson(pairs) {
  let x = 0, y = 0, xx = 0, yy = 0, xy = 0;
  for (const [a, b] of pairs) { x += a; y += b; xx += a * a; yy += b * b; xy += a * b; }
  const n = pairs.length, den = Math.sqrt((n * xx - x * x) * (n * yy - y * y));
  return den > 0 ? (n * xy - x * y) / den : NaN;
}
export function forwardStats(rows, days) {
  const done = rows.filter(r => r.composite !== '' && r.ret_28d !== '');
  const block = PARAMS.gate.horizon, n = done.length;
  if (days < PARAMS.badge.minLog || n < 2 * block) return { days, matured28: n, ci: null };
  const rx = ranks(done.map(r => Number(r.composite))), ry = ranks(done.map(r => Number(r.ret_28d)));
  const pairs = rx.map((v, i) => [v, ry[i]]);
  let seed = PARAMS.seed;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const out = [];
  for (let b = 0; b < PARAMS.resamples; b++) {
    const sample = [];
    while (sample.length < n) {
      const s = Math.floor(rand() * (n - block + 1));
      sample.push(...pairs.slice(s, s + Math.min(block, n - sample.length)));
    }
    const r = pearson(sample);
    if (Number.isFinite(r)) out.push(r);
  }
  if (out.length < PARAMS.resamples / 2) return { days, matured28: n, ci: null };
  out.sort((a, b) => a - b);
  const q = p => out[Math.min(out.length - 1, Math.floor(p * out.length))];
  return { days, matured28: n, ci: [q((1 - PARAMS.ci) / 2), q(1 - (1 - PARAMS.ci) / 2)] };
}

// ---------- licence-safe output ----------
export function scrub(x) {
  if (Array.isArray(x)) return x.map(scrub);
  if (!x || typeof x !== 'object') return x;
  const out = {};
  for (const [k, v] of Object.entries(x)) if (k !== 'raw') out[k] = scrub(v);
  if (x.derivedOnly) {
    if ('value' in out) out.value = WITHHELD;
    if (out.reason) out.reason = out.reason.replace(/-?[\d.e+-]+ out of range/i, 'value out of range');
  }
  return out;
}

// ---------- CSV (no field contains a comma) ----------
async function readCsv(path, head) {
  let text;
  try { text = await readFile(path, 'utf8'); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e; // never overwrite a log we could not read
    return [head.join(',')];
  }
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [head.join(',')];
  if (lines[0] !== head.join(',')) throw new Error(`${path}: unexpected header`);
  return lines;
}
const parse = (lines, head) => lines.slice(1).map(l => {
  const c = l.split(',');
  return Object.fromEntries(head.map((h, i) => [h, c[i] ?? '']));
});
async function atomicWrite(path, text) {
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

// Entry = close of the snapshot day (11.1: trade at t+1); exit = h days later. Log return.
export function matureReturns(lines, closes) {
  const byDay = new Map(closes.map(r => [r.d, r.v]));
  return lines.map((line, n) => {
    if (!n) return line;
    const c = line.split(',');
    const start = byDay.get(c[0]);
    let changed = false;
    for (const h of HORIZONS) {
      const i = LOG_HEAD.indexOf(`ret_${h}d`);
      if (c[i]) continue;
      const end = byDay.get(isoDay(Date.parse(c[0]) + h * DAY));
      if (start > 0 && end > 0) { c[i] = Math.log(end / start).toFixed(6); changed = true; }
    }
    return changed ? c.join(',') : line;
  });
}

// ---------- funding history ----------
// The first run after 00:30 UTC records the 8 h that ended at midnight,
// so it is filed under yesterday (same convention as the backfill).
async function appendFunding(path, data, today) {
  const s = data.series.funding, v = data.raw?.funding?.at(-1)?.v;
  if (s?.source !== 'Coinalyze' || s.status !== 'ok' || !Number.isFinite(v)) return;
  let rows = [];
  try { rows = JSON.parse(await readFile(path, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') return console.error('funding_daily.json unreadable; not appended');
  }
  const d = isoDay(Date.parse(today) - DAY);
  if (rows.some(r => r.d === d)) return;
  await atomicWrite(path, JSON.stringify([...rows, { d, v }]) + '\n');
}

// ---------- run ----------
export async function run({
  env = process.env, now = null, dryRun = false, dir = 'data', fetchAll = fetchAllSources,
} = {}) {
  const nowMs = now ? Date.parse(now) : Date.now();
  if (!Number.isFinite(nowMs)) throw new Error('invalid --now');
  const nowIso = new Date(nowMs).toISOString();
  const keys = Object.fromEntries(['FRED_API_KEY', 'COINALYZE_API_KEY', 'COINGECKO_API_KEY']
    .map(k => [k, env[k] ?? '']));

  let data;
  try { data = await fetchAll(keys, nowIso); }
  catch (e) { // A-17. Keys are stripped from the recorded message (R-02).
    let msg = String(e?.message ?? e);
    for (const k of Object.values(keys)) if (k) msg = msg.replaceAll(k, '***');
    data = { quality: { fetcher: { notes: [msg], errors_24h: 1 } } };
  }
  data.series ??= {};

  const paths = {
    history: join(dir, 'history.csv'), log: join(dir, 'forward_log.csv'), latest: join(dir, 'latest.json'),
  };
  let history = await readCsv(paths.history, HISTORY_HEAD);
  const closes = Array.isArray(data.raw?.btc_close) ? data.raw.btc_close : [];
  let log = matureReturns(await readCsv(paths.log, LOG_HEAD), closes);

  const prev = parse(log, LOG_HEAD).at(-1);
  const date = isoDay(nowMs);
  const due = nowMs - Date.parse(date) >= 30 * 6e4;
  const newLog = due && (!prev || prev.date < date);

  const { validation, note } = await readValidation(dir);
  const signals = applyGate(scoreAll(data, nowIso), validation);
  const verdict = computeVerdict({
    scores: signals,
    prevLabel: prev?.label || null,
    prevOutsideCount: Number(prev?.outside_count || 0),
    snapshot: newLog,
  });
  const { layers, ...head } = verdict;
  head.manual_inputs = []; // A-15: manual values live only on the phone
  // §5.1/§5.3: fewer than 2 read layers is No read at once, even between snapshots.
  if (head.composite === null) Object.assign(head, {
    label: 'No read', pendingLabel: null, outsideCount: 0,
    invalidation: 'No bias to invalidate',
  });
  if (validation) {
    const existing = parse(log, LOG_HEAD);
    const stats = forwardStats(existing, existing.length + (newLog ? 1 : 0));
    head.badge = evidenceBadge(validation.composite_gate, stats);
    head.validated_at = validation.generated_at;
  } else head.validation_note = note;

  if (newLog) {
    const s = data.series.btc_close;
    const close = !s || ['unread', 'stale'].includes(s.status) ? ''
      : s.derivedOnly ? WITHHELD : closes.at(-1)?.v ?? '';
    log = [...log, [date, verdict.composite, verdict.label,
      layers.A.score, layers.B.score, layers.C.score, verdict.coverage, head.badge,
      close, head.manual_inputs.join(';'), '', '', '', verdict.outsideCount].map(cell).join(',')];
  }
  if (due && !parse(history, HISTORY_HEAD).some(r => r.date === date)) {
    // Repair from the log row if an earlier run wrote only one of the two files.
    const row = parse(log, LOG_HEAD).find(r => r.date === date);
    if (row) history = [...history, HISTORY_HEAD.map(h => row[h]).join(',')];
  }

  const rows = parse(log, LOG_HEAD);
  const count = h => rows.filter(r => r[`ret_${h}d`]).length;
  const quality = structuredClone(data.quality ?? {});
  for (const [name, text] of Object.entries(ATTRIBUTION))
    for (const key of Object.keys(quality))
      if (key.startsWith(name)) quality[key].attribution = text;

  const latest = {
    schema_version: SCHEMA_VERSION,
    generated_at: now ? nowIso : new Date().toISOString(),
    series: scrub(data.series),
    history: Object.fromEntries(Object.entries(data.history ?? {}).map(([id, a]) =>
      [id, a.filter(r => Date.parse(r.d) >= nowMs - 400 * DAY)])),
    signals,
    layers,
    verdict: head,
    screens: Object.fromEntries(['crypto', 'bonds', 'fx', 'stocks']
      .map(k => [k, scrub(data.screensRaw?.[k] ?? {})])),
    quality,
    composite_history: rows.slice(-90).map(r => ({
      date: r.date, composite: r.composite === '' ? null : Number(r.composite), label: r.label,
    })),
    forward_log: {
      rows: rows.length, first_date: rows[0]?.date ?? null, last_date: rows.at(-1)?.date ?? null,
      matured: Object.fromEntries(HORIZONS.map(h => [`${h}d`, count(h)])),
    },
  };

  if (!dryRun) {
    await mkdir(dir, { recursive: true });
    if (due) await appendFunding(join(dir, 'funding_daily.json'), data, date);
    await atomicWrite(paths.history, history.join('\n') + '\n');
    await atomicWrite(paths.log, log.join('\n') + '\n');
    await atomicWrite(paths.latest, JSON.stringify(latest));
  }
  return { latest, appended: newLog, history, log };
}

// ---------- CLI ----------
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const now = args.find(a => a.startsWith('--now='))?.slice(6) ?? null;
  try {
    const { latest, appended } = await run({ now, dryRun });
    console.log(JSON.stringify({
      generated_at: latest.generated_at, dry_run: dryRun, snapshot: appended,
      label: latest.verdict.label, composite: latest.verdict.composite,
      coverage: latest.verdict.coverage, badge: latest.verdict.badge,
      validation: latest.verdict.validation_note ?? 'applied',
      unread: latest.verdict.unread.map(u => u.id),
    }, null, 2));
    process.exit(0);
  } catch (e) {
    console.error(`fetcher failed: ${e.message}`);
    process.exit(1);
  }
}
