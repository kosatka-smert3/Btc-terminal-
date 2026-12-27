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
import { PARAMS, HORIZON_SET, configHash, evidenceBadge, forwardLogStats } from './backtest.mjs';
import { attachScreens } from './screens.mjs';

const DAY = 864e5, HOUR = 36e5;
const SCHEMA_VERSION = 4;
const WITHHELD = 'withheld (licence)';
const NO_READ = 'No read';
const HORIZONS = PARAMS.horizons;
const HISTORY_HEAD = ['date', 'composite', 'label', 'coverage', 'badge'];
const OLD_LOG_HEAD = ['date', 'composite', 'label', 'layer_a', 'layer_b', 'layer_c', 'coverage', 'badge',
  'btc_close', 'manual_inputs', 'ret_7d', 'ret_14d', 'ret_28d', 'outside_count'];
// New columns go at the end so existing values never move.
export const LOG_HEAD = [...OLD_LOG_HEAD, 'ret_1d', 'daily_composite', 'daily_label', 'weekly_composite',
  'weekly_label', '14d_composite', '14d_label', 'daily_outside_count', 'weekly_outside_count',
  '14d_outside_count'];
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

// ---------- validation gates (11.2 as amended by A-18, R-12) ----------
export async function readValidation(dir) {
  const off = why => ({ validation: null, note: `${why}: all signals provisional, verdict Unvalidated` });
  let v;
  try { v = JSON.parse(await readFile(join(dir, 'validation.json'), 'utf8')); }
  catch (e) { return off(e.code === 'ENOENT' ? 'No validation.json' : 'validation.json is unreadable'); }
  if (!HORIZON_SET.every(z => v?.[z.key]?.signals && v[z.key].composite_gate))
    return off('validation.json lacks one or more horizons');
  if (v.config_hash !== configHash()) return off('validation.json is for another config; rerun the backtest');
  return { validation: v, note: null };
}
// A manual value may vote even where the signal failed the gate (A-15).
export function applyGate(signals, gates) {
  if (!gates) return signals;
  return Object.fromEntries(Object.entries(signals).map(([id, s]) => {
    if (!VOTING.includes(id)) return [id, s];
    const gate = gates[id];
    if (gate?.votes === true || s.manual) return [id, { ...s, provisional: false }];
    return [id, { ...s, score: null, status: 'context', provisional: false,
      reason: `validation gate: ${gate?.reason ?? 'not evaluated'}` }];
  }));
}

// ---------- one horizon's verdict ----------
function verdictFor(scores, prev, hz, newLog) {
  const prevLabel = prev?.[hz.label] || null;
  const count = Number(prev?.[hz.outside] || 0);
  const call = (prevOutsideCount, snapshot) => computeVerdict({ scores, prevLabel, prevOutsideCount, snapshot });
  let v;
  if (newLog) v = call(count, true);
  else if (!prev || prevLabel === NO_READ) v = call(count, false);
  else {
    // Between snapshots. With a count of 0 engine.js cannot switch the label, but it does
    // apply "No read" and the loss of Strong at once. A horizon with no label yet gets one.
    v = { ...call(0, true), outsideCount: count, pendingLabel: call(count, false).pendingLabel };
  }
  // §5.1/§5.3: fewer than 2 read layers is No read at once.
  if (v.composite === null) v = { ...v, label: NO_READ, pendingLabel: null, outsideCount: 0,
    invalidation: 'No bias to invalidate' };
  return v;
}

export function horizonVerdicts({ signals, validation, note, logRows, newLog }) {
  const prev = logRows.at(-1);
  return Object.fromEntries(HORIZON_SET.map(z => {
    const gates = validation?.[z.key];
    const scores = applyGate(signals, gates?.signals);
    const v = verdictFor(scores, prev, z, newLog);
    let badge = v.badge;
    if (gates) badge = evidenceBadge(gates.composite_gate, forwardLogStats(logRows, z, newLog ? 1 : 0));
    return [z.key, {
      scores,
      verdict: { ...v, badge, horizon: z.h, manual_inputs: v.manualInputs,
        validation_note: note, ...(validation && { validated_at: validation.generated_at }) },
    }];
  }));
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
// `older` = an earlier header that is a prefix of `head`; its rows get empty cells once.
async function readCsv(path, head, older) {
  let text;
  try { text = await readFile(path, 'utf8'); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e; // never overwrite a log we could not read
    return [head.join(',')];
  }
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [head.join(',')];
  if (lines[0] === head.join(',')) return lines;
  if (older && lines[0] === older.join(',')) {
    const pad = ','.repeat(head.length - older.length);
    return [head.join(','), ...lines.slice(1).map(l => l + pad)];
  }
  throw new Error(`${path}: unexpected header`);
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
// `manual` = {signalId: score}. Phone entries never reach the scheduled job; this is for callers.
export async function run({
  env = process.env, now = null, dryRun = false, dir = 'data', fetchAll = fetchAllSources, manual = {},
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
  let log = matureReturns(await readCsv(paths.log, LOG_HEAD, OLD_LOG_HEAD), closes);

  const logRows = parse(log, LOG_HEAD);
  const prev = logRows.at(-1);
  const date = isoDay(nowMs);
  const due = nowMs - Date.parse(date) >= 30 * 6e4;
  const newLog = due && (!prev || prev.date < date);

  const signals = scoreAll(data, nowIso);
  for (const [id, score] of Object.entries(manual))
    if (VOTING.includes(id)) signals[id] = { score, status: 'ok', reason: null, manual: true };

  const { validation, note } = await readValidation(dir);
  const by = horizonVerdicts({ signals, validation, note, logRows, newLog });
  const { layers, ...monthly } = by.monthly.verdict;

  if (newLog) {
    const s = data.series.btc_close;
    const close = !s || ['unread', 'stale'].includes(s.status) ? ''
      : s.derivedOnly ? WITHHELD : closes.at(-1)?.v ?? '';
    const row = {
      date, layer_a: layers.A.score, layer_b: layers.B.score, layer_c: layers.C.score,
      coverage: monthly.coverage, badge: monthly.badge, btc_close: close,
      manual_inputs: [...new Set(HORIZON_SET.flatMap(z => by[z.key].verdict.manualInputs))].join(';'),
    };
    for (const z of HORIZON_SET) {
      const v = by[z.key].verdict;
      Object.assign(row, { [z.composite]: v.composite, [z.label]: v.label, [z.outside]: v.outsideCount });
    }
    log = [...log, LOG_HEAD.map(h => cell(row[h])).join(',')];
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

  const compositeHistory = z => rows.filter(r => r[z.label]).slice(-90).map(r => ({
    date: r.date, composite: r[z.composite] === '' ? null : Number(r[z.composite]), label: r[z.label],
  }));

  const latest = {
    schema_version: SCHEMA_VERSION,
    generated_at: now ? nowIso : new Date().toISOString(),
    series: scrub(data.series),
    history: Object.fromEntries(Object.entries(data.history ?? {}).map(([id, a]) =>
      [id, a.filter(r => Date.parse(r.d) >= nowMs - 400 * DAY)])),
    signals: by.monthly.scores,
    signals_by_horizon: Object.fromEntries(HORIZON_SET.map(z => [z.key, by[z.key].scores])),
    layers,
    verdict: monthly,
    ...Object.fromEntries(HORIZON_SET.filter(z => z.key !== 'monthly')
      .map(z => [z.verdict, by[z.key].verdict])),
    screens: Object.fromEntries(['crypto', 'bonds', 'fx', 'stocks']
      .map(k => [k, scrub(data.screensRaw?.[k] ?? {})])),
    quality,
    composite_history: compositeHistory(HORIZON_SET.at(-1)),
    composite_history_by_horizon: Object.fromEntries(HORIZON_SET.map(z => [z.key, compositeHistory(z)])),
    forward_log: {
      rows: rows.length, first_date: rows[0]?.date ?? null, last_date: rows.at(-1)?.date ?? null,
      matured: Object.fromEntries(HORIZONS.map(h => [`${h}d`, count(h)])),
    },
  };
  
   attachScreens(latest, data, Date.now());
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
      validation: latest.verdict.validation_note ?? 'applied',
      verdicts: Object.fromEntries(HORIZON_SET.map(z => {
        const v = latest[z.verdict];
        return [z.key, { label: v.label, composite: v.composite, coverage: v.coverage, badge: v.badge }];
      })),
    }, null, 2));
    process.exit(0);
  } catch (e) {
    console.error(`fetcher failed: ${e.message}`);
    process.exit(1);
  }
}
