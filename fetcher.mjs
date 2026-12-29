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
import {
  PARAMS, HORIZON_SET, configHash, evidenceBadge, forwardLogStats, forwardLogSummary,
} from './backtest.mjs';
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

// ---------- card values (R-04, 3.5) ----------
// What each signal card shows. Display only: scoring stays in engine.js.
// Levels of restricted series are withheld; ratios, changes and z-scores are published.
const UNIT = {
  mvrv: 'ratio', mayer: 'ratio', puell: 'ratio', netliq: 'z', stablecoins: '%', dgs2: 'bp', dfii10: 'bp',
  dxy: '%', hy_oas: 'bp', vix: 'index', equity_trend: 'score', regime: 'score', oi_price: 'score',
  funding: '% per 8h', basis: '%', fng: 'index', hash_ribbon: 'score', liquidations: 'USD',
  long_short: 'ratio', dvol: 'index', skew: 'vol points', etf_flows: 'USD', netflow: 'BTC',
};
const CARD_SERIES = {
  ...NEEDS, hash_ribbon: ['hashrate'], liquidations: ['liquidations'], long_short: ['long_short'],
  dvol: ['dvol'], skew: ['skew'], etf_flows: ['etf_flows'], netflow: ['netflow'],
};
const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
const back = (a, n) => a?.length > n ? [a.at(-1), a.at(-1 - n)] : [];
const METRIC = {
  mayer: i => i.closes?.length >= CONFIG.windows.sma
    ? i.closes.at(-1) / avg(i.closes.slice(-CONFIG.windows.sma)) : null,
  puell: i => i.revenue?.length >= CONFIG.windows.puell
    ? i.revenue.at(-1) / avg(i.revenue.slice(-CONFIG.windows.puell)) : null,
  netliq: i => {
    const { netliqChange: c, netliqZ: z } = CONFIG.windows;
    const w = i.weeks?.slice(-(c + z)) ?? [];
    if (w.length < c + z || !w.every(x => [x.walcl, x.wdtgal, x.rrp].every(Number.isFinite))) return null;
    const level = w.map(x => x.walcl - x.wdtgal - x.rrp * 1000);
    const d = level.slice(c).map((v, k) => v - level[k]), m = avg(d);
    const sd = Math.sqrt(avg(d.map(x => (x - m) ** 2)));
    return sd > 0 ? (d.at(-1) - m) / sd : 0;
  },
  stablecoins: i => { const [a, b] = back(i.series, CONFIG.windows.stable); return b ? (a / b - 1) * 100 : null; },
  dgs2: i => { const [a, b] = back(i.series, CONFIG.windows.change); return b === undefined ? null : (a - b) * 100; },
  dxy: i => { const [a, b] = back(i.series, CONFIG.windows.change); return b ? (a / b - 1) * 100 : null; },
  basis: i => i.future > 0 && i.index > 0 && i.days > 0 ? (i.future / i.index - 1) * 365 / i.days * 100 : null,
};
METRIC.dfii10 = METRIC.dgs2;
METRIC.hy_oas = METRIC.dgs2;
const LEVEL = { mvrv: 'mvrv', vix: 'vix', funding: 'funding', fng: 'fng', liquidations: 'liquidations',
  long_short: 'long_short', dvol: 'dvol', skew: 'skew' };

function cardFields(id, inputs, series) {
  const ids = CARD_SERIES[id] ?? [];
  const all = ids.map(k => series[k]);
  const main = series[id === 'oi_price' ? 'oi' : ids[0]];
  const bad = all.find(x => !x || ['unread', 'stale'].includes(x.status));
  let value = null;
  if (!bad && METRIC[id]) value = METRIC[id](inputs[id] ?? {});
  if (!bad && LEVEL[id]) value = series[LEVEL[id]]?.derivedOnly ? WITHHELD : series[LEVEL[id]]?.value ?? null;
  if (Number.isFinite(value)) value = Math.round(value * 1e4) / 1e4;
  return {
    value, unit: UNIT[id] ?? '',
    source: [...new Set(all.map(x => x?.source).filter(Boolean))].join(' + ') || null,
    as_of: all.map(x => x?.as_of).filter(Boolean).sort()[0] ?? null,
    fetched_at: main?.fetched_at ?? null,
    data_status: !all.length || all.some(x => !x) ? 'unread'
      : ['unread', 'stale', 'fallback'].find(k => all.some(x => x.status === k)) ?? 'ok',
  };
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
const shortGate = reason => {
  const r = String(reason ?? 'not evaluated').replace(/ \(input rows:.*$/, '');
  const days = r.match(/history (\d+) days, needs (\d+)/);
  return days ? `history ${days[1]} of ${days[2]} days` : r.split('; ')[0];
};
// A manual value may vote even where the signal failed the gate (A-15).
// A gated signal is "context": it carries no weight and is never listed as unread.
export function applyGate(signals, gates) {
  if (!gates) return signals;
  return Object.fromEntries(Object.entries(signals).map(([id, s]) => {
    if (!VOTING.includes(id)) return [id, s];
    const gate = gates[id];
    if (gate?.votes === true || s.manual) return [id, { ...s, provisional: false }];
    return [id, { ...s, score: null, status: 'context', provisional: false,
      reason: `validation gate: ${shortGate(gate?.reason)}`, gate_reason: gate?.reason ?? 'not evaluated',
      ...(s.status === 'unread' && { data_reason: s.reason }) }];
  }));
}

// engine.js lists every non-voting signal as unread; split the gated ones out.
function presentVerdict(v, scores) {
  const gated = id => scores[id]?.status === 'context';
  const layers = Object.fromEntries(Object.entries(v.layers).map(([name, l]) => {
    const clusters = Object.fromEntries(Object.entries(l.clusters).map(([c, x]) =>
      [c, CONFIG.layers[name][c].every(gated) ? { ...x, status: 'context' } : x]));
    const pct = `${Math.round(l.coverage * 100)}%`;
    const summary = l.score === null
      ? `Not read: coverage ${pct}, needs ${Math.round(CONFIG.thresholds.layerCoverage * 100)}%`
      : `Score ${l.score > 0 ? '+' : ''}${l.score.toFixed(2)} on a -2 to +2 scale, coverage ${pct}`;
    return [name, { ...l, clusters, summary }];
  }));
  const context = v.unread.filter(u => gated(u.id));
  return {
    ...v, layers, unread: v.unread.filter(u => !gated(u.id)), context_only: context,
    context_summary: context.length
      ? `${context.length} of ${VOTING.length} signals are context only (failed this horizon's validation gate)` : null,
  };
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
      verdict: { ...presentVerdict(v, scores), badge, horizon: z.h, manual_inputs: v.manualInputs,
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

// ---------- 7-day source health ----------
export const HEALTH_HEAD = ['date', 'source', 'last_success', 'age_hours', 'errors_24h', 'fallback_used', 'notes'];
// Commas, quotes and line breaks would break the CSV.
const plain = s => String(s ?? '').replace(/[,"\r\n]+/g, ';').slice(0, 200);
const hoursSince = (at, nowMs) => at ? Math.max(0, Math.round((nowMs - Date.parse(at)) / HOUR * 100) / 100) : '';
const newest = list => list.filter(x => Number.isFinite(Date.parse(x))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? '';

// quality describes ONE run, so last success and errors are merged with the stored rows.
// errors_24h in the file is the highest single-run count seen that day.
export function sourceHealth(lines, quality, nowMs, due) {
  const today = isoDay(nowMs);
  const rows = parse(lines, HEALTH_HEAD);
  const view = [...rows];
  let stored = [...rows], changed = false;
  for (const [name, q] of Object.entries(quality ?? {})) {
    const source = plain(name);
    const old = rows.find(r => r.date === today && r.source === source);
    const last = newest([q?.last_success, ...rows.filter(r => r.source === source).map(r => r.last_success)]);
    const errors = Number(q?.errors_24h ?? q?.errors) || 0;
    const fallback = typeof q?.fallback === 'string' && !['none', 'unread', ''].includes(q.fallback) ? plain(q.fallback) : 'none';
    const note = plain([].concat(q?.notes ?? []).join(' | '));
    const row = {
      date: today, source, last_success: last, age_hours: cell(hoursSince(last, nowMs)),
      errors_24h: String(Math.max(errors, Number(old?.errors_24h) || 0)),
      fallback_used: fallback !== 'none' ? fallback : old?.fallback_used || 'none',
      notes: errors > 0 || !old ? note : old.notes,
    };
    const at = view.indexOf(old);
    if (at >= 0) view[at] = row; else view.push(row);
    // Rewrite only on a real change (or a success 6 h newer), so the 15-minute runs do not each commit.
    const material = !old || errors > (Number(old.errors_24h) || 0) || row.fallback_used !== old.fallback_used ||
      (last && (!old.last_success || Date.parse(last) - Date.parse(old.last_success) >= 6 * HOUR));
    if (due && material) {
      stored = [...stored.filter(r => !(r.date === today && r.source === source)), row];
      changed = true;
    }
  }
  if (due) stored = stored.filter(r => r.date >= isoDay(nowMs - 59 * DAY));

  const from = isoDay(nowMs - 6 * DAY), summary = {};
  for (const source of new Set(view.map(r => r.source))) {
    const all = view.filter(r => r.source === source).sort((a, b) => a.date < b.date ? -1 : 1);
    const week = all.filter(r => r.date >= from && r.date <= today);
    if (!week.length) continue;
    const lastSuccess = newest(all.map(r => r.last_success));
    const age = hoursSince(lastSuccess, nowMs);
    const current = Object.entries(quality ?? {}).find(([n]) => plain(n) === source)?.[1];
    const failing = Number(current ? current.errors_24h ?? current.errors : week.at(-1).errors_24h) > 0;
    const errorDays = week.filter(r => Number(r.errors_24h) > 0).length;
    const fallbackDays = week.filter(r => r.fallback_used !== 'none').length;
    // A fallback that simply was not needed lately has errors on no run, so it is not "down".
    const down = failing && !(age !== '' && age <= 24);
    const degraded = down || errorDays >= 2 || fallbackDays >= 3;
    summary[source] = {
      days_present_7d: week.length, days_with_errors_7d: errorDays, fallback_days_7d: fallbackDays,
      last_success: lastSuccess || null, last_age_hours: age === '' ? null : age,
      degraded, status: down ? 'down' : degraded ? 'degraded' : 'healthy', notes: week.at(-1).notes,
    };
  }
  const out = [HEALTH_HEAD.join(','), ...stored.sort((a, b) => a.date === b.date ? a.source.localeCompare(b.source) : a.date < b.date ? -1 : 1)
    .map(r => HEALTH_HEAD.map(h => cell(r[h])).join(','))];
  return { lines: out, summary, changed };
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
  const inputs = buildInputs(data, nowIso);
  for (const id of Object.keys(signals))
    signals[id] = { ...signals[id], ...cardFields(id, inputs, data.series) };
  for (const [id, score] of Object.entries(manual))
    if (VOTING.includes(id)) signals[id] = { ...signals[id], score, status: 'ok', reason: null, manual: true };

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
  const quality = structuredClone(data.quality ?? {});
  for (const q of Object.values(quality)) q.fallback ??= 'none';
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
    layers_by_horizon: Object.fromEntries(HORIZON_SET.map(z => [z.key, by[z.key].verdict.layers])),
    verdict: monthly,
    ...Object.fromEntries(HORIZON_SET.filter(z => z.key !== 'monthly')
      .map(z => [z.verdict, by[z.key].verdict])),
    screens: Object.fromEntries(['crypto', 'bonds', 'fx', 'stocks']
      .map(k => [k, scrub(data.screensRaw?.[k] ?? {})])),
    quality,
    composite_history: compositeHistory(HORIZON_SET.at(-1)),
    composite_history_by_horizon: Object.fromEntries(HORIZON_SET.map(z => [z.key, compositeHistory(z)])),
    forward_log: forwardLogSummary(rows),
  };

  // A failure here never blocks the validated files, and an unreadable health file is never overwritten.
  const healthPath = join(dir, 'source_health.csv');
  let healthLines = null;
  try {
    const health = sourceHealth(await readCsv(healthPath, HEALTH_HEAD), quality, nowMs, due);
    latest.quality_7d = health.summary;
    if (health.changed) healthLines = health.lines;
  } catch (e) {
    console.error(`source health skipped: ${e.message}`);
    try { latest.quality_7d = sourceHealth([HEALTH_HEAD.join(',')], quality, nowMs, false).summary; } catch {}
  }

  data.theoryScores = signals; // ungated, theory only
  // screens.mjs must never stop latest.json from being written.
  try { attachScreens(latest, data, nowMs); }
  catch (e) { console.error(`screens skipped: ${e.message}`); delete latest.theory; delete latest.dayPlan; delete latest.alerts; delete latest.brief; }

  // Separate theory log. A failure here never blocks the validated files.
  const theoryPath = join(dir, 'theory_forward_log.csv');
  const THEORY_HEAD = ['date', 'theory_label', 'theory_composite', 'read_weight', 'direction', 'grade', 'state',
    'entry_low', 'entry_high', 'sl', 'tp1', 'tp2', 'tp3'];
  const OLD_COLUMNS = THEORY_HEAD.join(',');
  const SENS = [['funding', 2, 'p2'], ['funding', -2, 'm2'], ['regime', 2, 'p2'], ['regime', -2, 'm2']];
  THEORY_HEAD.push('theory_neutral_flag', ...SENS.map(([id, , k]) => `sensitivity_${id}_${k}_label`));
  // A-20: both sides of the price map, then ATR. Appended so earlier values never move.
  const SIDE_COLS = [['entry_low', 'entryLow'], ['entry_high', 'entryHigh'], ['sl', 'sl'], ['tp1', 'tp1'], ['tp2', 'tp2'], ['tp3', 'tp3']];
  for (const side of ['short', 'long']) THEORY_HEAD.push(...SIDE_COLS.map(([c]) => `${side}_${c}`));
  THEORY_HEAD.push('atr14');
  let theoryLog = null;
  try {
    // One-time migration: old rows get empty cells; their values are untouched.
    const old = await readFile(theoryPath, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    const oldLines = old.split(/\r?\n/).filter(Boolean);
    const oldHead = oldLines[0]?.split(',') ?? [];
    // Any earlier header that is a prefix of the current one gets padded once.
    const older = oldHead.length >= OLD_COLUMNS.split(',').length && oldHead.length < THEORY_HEAD.length &&
      oldHead.every((h, i) => h === THEORY_HEAD[i]);
    theoryLog = older
      ? [THEORY_HEAD.join(','), ...oldLines.slice(1).map(l => l + ','.repeat(THEORY_HEAD.length - oldHead.length))]
      : await readCsv(theoryPath, THEORY_HEAD);
    if (due && !parse(theoryLog, THEORY_HEAD).some(r => r.date === date)) {
      const t = latest.theory ?? {}, p = latest.dayPlan ?? {};
      // The first level columns keep their meaning: the active side only, empty when Neutral.
      const a = p.direction === 'short' || p.direction === 'long' ? p[p.direction] : null;
      theoryLog.push([date, t.label, t.composite, t.readWeight, p.direction, p.grade, p.state,
        ...SIDE_COLS.map(([, k]) => a?.[k]),
        t.label == null || t.label === 'No read' ? '' : Number(t.label === 'Neutral'),
        ...SENS.map(([id, to]) => t.sensitivity?.scenarios.find(s => s.id === id && s.to === to)?.label),
        ...['short', 'long'].flatMap(side => SIDE_COLS.map(([, k]) => p[side]?.[k])), p.atr14].map(cell).join(','));
    }
    latest.theory_log = { path: 'data/theory_forward_log.csv', rows: theoryLog.length - 1 };
  } catch (e) { console.error(`theory log skipped: ${e.message}`); theoryLog = null; }
  if (!dryRun) {
    await mkdir(dir, { recursive: true });
    if (due) await appendFunding(join(dir, 'funding_daily.json'), data, date);
    await atomicWrite(paths.history, history.join('\n') + '\n');
    await atomicWrite(paths.log, log.join('\n') + '\n');
    await atomicWrite(paths.latest, JSON.stringify(latest));
    if (healthLines) await atomicWrite(healthPath, healthLines.join('\n') + '\n').catch(e => console.error(e.message));
    if (theoryLog) await atomicWrite(theoryPath, theoryLog.join('\n') + '\n').catch(e => console.error(e.message));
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
